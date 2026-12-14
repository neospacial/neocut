// neocut mosh worker (§17.4, §17.10). The codec files of this folder are the neomosh H.264 codec (as
// neofx carries it); the build bundles them with this file into one worker script.
//
// Encoder (the mosh proxy):
//   { cmd: 'kernels', module }                      the compiled WebAssembly kernels (or null)
//   { cmd: 'encStart', w, h, settings }             a new encode: frame 0 is the IDR, then P-frames
//   { cmd: 'encFrame', index, rgba }                -> { cmd: 'packet', index, pkt }
// Decoder (Datamosh: P-frames applied to any reference picture):
//   { cmd: 'packets', pid, from, pkts }             packets of proxy pid (index from)
//   { cmd: 'dropProxy', pid }
//   { cmd: 'render', req, sid, pid, w, h, refKey, ref, off, k, budget }
//     -> { cmd: 'frame', req, k, rgba } | { cmd: 'need', req, what: 'ref' | 'packets', have }
//     The picture of frame k of a clip: its reference (frame 0), then P-frames off + 1 .. off + k of the
//     proxy. A checkpoint (the decoder picture) every 30 frames, in `budget` bytes; past it, every other
//     checkpoint goes (they stay spread out). A seek decodes from the nearest checkpoint before it.
//   { cmd: 'drop', sid }

import { Encoder } from './encoder.js';
import { Decoder } from './decoder.js';
import { setKernelsModule } from './wasm.js';
import { rgbaToYuv420 } from './color.js';

let enc = null;
const proxies = new Map();   // pid -> packets (by proxy index)
const states = new Map();    // sid -> { dec, w, h, key, cur, cps: Map k -> picture, bytes }
const EVERY = 30;

function stateFor(m) {
  const key = `${m.refKey}|${m.pid}|${m.off}|${m.w}x${m.h}`;
  let s = states.get(m.sid);
  if (s && s.key === key) return s;
  if (!m.ref) return null;
  const dec = s && s.w === m.w && s.h === m.h ? s.dec : new Decoder(m.w, m.h);
  const Y = new Uint8Array(dec.codedW * dec.codedH), U = new Uint8Array(Y.length >> 2), V = new Uint8Array(Y.length >> 2);
  rgbaToYuv420(new Uint8Array(m.ref), m.w, m.h, dec.codedW, dec.codedH, Y, U, V);
  dec.setRef(Y, U, V);
  s = { dec, w: m.w, h: m.h, key, cur: 0, cps: new Map([[0, { Y, U, V }]]), bytes: Y.length * 1.5 };
  states.set(m.sid, s);
  return s;
}

function checkpoint(s, budget) {
  const p = s.dec.snapshot();
  s.cps.set(s.cur, p);
  s.bytes += p.Y.length * 1.5;
  while (s.bytes > budget && s.cps.size > 2) {
    // Every other checkpoint goes (frame 0 stays): the rest stay spread out.
    const ks = [...s.cps.keys()].sort((a, b) => a - b);
    for (let i = 1; i < ks.length; i += 2) { const q = s.cps.get(ks[i]); s.bytes -= q.Y.length * 1.5; s.cps.delete(ks[i]); }
  }
}

function render(m) {
  const s = stateFor(m);
  if (!s) { self.postMessage({ cmd: 'need', req: m.req, what: 'ref' }); return; }
  const pk = proxies.get(m.pid) || [];
  const k = m.k;
  if (k < s.cur || k - s.cur > EVERY) {
    // The nearest checkpoint at or before k (when it is ahead of the picture now, or k is behind it).
    let best = -1;
    for (const c of s.cps.keys()) if (c <= k && c > best) best = c;
    if (best >= 0 && (k < s.cur || best > s.cur)) { const p = s.cps.get(best); s.dec.setRef(p.Y, p.U, p.V); s.cur = best; }
  }
  while (s.cur < k) {
    const pkt = pk[m.off + s.cur + 1];
    if (!pkt) { self.postMessage({ cmd: 'need', req: m.req, what: 'packets', have: s.cur }); return; }
    s.dec.decodePacket(pkt);
    s.cur++;
    if (s.cur % EVERY === 0 && !s.cps.has(s.cur)) checkpoint(s, m.budget);
  }
  const rgba = s.dec.toRgba().slice();
  self.postMessage({ cmd: 'frame', req: m.req, k, rgba }, [rgba.buffer]);
}

self.onmessage = e => {
  const m = e.data;
  try {
    if (m.cmd === 'kernels') setKernelsModule(m.module);
    else if (m.cmd === 'encStart') enc = new Encoder(m.w, m.h, m.settings);
    else if (m.cmd === 'encFrame') {
      const [Y, U, V] = enc.inputFromRgba(new Uint8Array(m.rgba));
      const p = enc.encode(Y, U, V);
      const pkt = { type: p.type, qp: p.qp, bits: p.bits, bitLen: p.bitLen, hdrBits: p.hdrBits };
      self.postMessage({ cmd: 'packet', index: m.index, pkt }, [pkt.bits.buffer]);
    } else if (m.cmd === 'packets') {
      let a = proxies.get(m.pid);
      if (!a) proxies.set(m.pid, a = []);
      m.pkts.forEach((p, i) => { a[m.from + i] = p; });
    } else if (m.cmd === 'dropProxy') proxies.delete(m.pid);
    else if (m.cmd === 'render') render(m);
    else if (m.cmd === 'drop') states.delete(m.sid);
  } catch (err) {
    self.postMessage({ cmd: 'error', req: m.req, index: m.index, message: String(err && err.message ? err.message : err) });
  }
};
