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
//     Checkpoints are kept compressed without loss (deflate-raw, as neomosh D36 pause points: about a
//     third of their size with a camera picture), so the budget holds about three times as many.
//   { cmd: 'drop', sid }
// Splice (v1.7: Mosh in Time Map and Slit Scan, neofx src/gpu/moshfx.js): the state of a clip is one
// decoder picture; each frame is made from the one before, the page giving what only the GPU has.
//   { cmd: 'sSeek', req, sid, pid, w, h, key, t }   the state at the nearest checkpoint at or before t
//     (or the frame it is at, when that is nearer) -> { cmd: 'at', req, cur } (cur −1: no state yet)
//   { cmd: 'sStep', req, sid, key, t, budget, op, delays, plain, refresh, want }
//     op 'init': frame 0 = plain (RGBA at w x h).
//     op 'tm':  each macroblock i takes the P-frame of t − delays[i] (Time Map); a block whose time is
//               before frame 1 is the plain effect; then Refresh moves the picture toward plain.
//     op 'all': the P-frame of t on every block (the Mosh trail, first half: the page then moves the trail
//               on, on the GPU, and sends the result with sSet). The state does not advance.
//     -> { cmd: 'frame', req, t, rgba } (rgba only with want, or op 'all')
//   { cmd: 'sSet', req, sid, key, t, budget, rgba, want }  the state of frame t is rgba -> { cmd: 'frame' }

import { Encoder } from './encoder.js';
import { Decoder } from './decoder.js';
import { setKernelsModule } from './wasm.js';
import { rgbaToYuv420 } from './color.js';
import { parsePacket, compose } from './splice.js';

let enc = null;
const proxies = new Map();   // pid -> packets (by proxy index)
const states = new Map();    // sid -> { dec, w, h, key, cur, cps: Map k -> checkpoint, bytes }
const EVERY = 30;

// A checkpoint: { Z } (the planes compressed, deflate-raw) or { Y, U, V } (no CompressionStream, or it failed).
async function pack(p) {
  if (typeof CompressionStream === 'function') {
    try {
      const out = new Blob([p.Y, p.U, p.V]).stream().pipeThrough(new CompressionStream('deflate-raw'));
      return { Z: new Uint8Array(await new Response(out).arrayBuffer()) };
    } catch (e) { /* kept as it is */ }
  }
  return p;
}
const sizeOf = c => c.Z ? c.Z.byteLength : c.Y.byteLength + c.U.byteLength + c.V.byteLength;
async function restore(s, c) {
  if (!c.Z) { s.dec.setRef(c.Y, c.U, c.V); return; }
  const all = new Uint8Array(await new Response(new Blob([c.Z]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer());
  const n = s.dec.Y.length, cn = s.dec.U.length;
  if (all.length !== n + 2 * cn) throw new Error('Checkpoint picture of the wrong size');
  s.dec.setRef(all.subarray(0, n), all.subarray(n, n + cn), all.subarray(n + cn));
}

async function stateFor(m) {
  const key = `${m.refKey}|${m.pid}|${m.off}|${m.w}x${m.h}`;
  let s = states.get(m.sid);
  if (s && s.key === key) return s;
  if (!m.ref) return null;
  const dec = s && s.w === m.w && s.h === m.h ? s.dec : new Decoder(m.w, m.h);
  const Y = new Uint8Array(dec.codedW * dec.codedH), U = new Uint8Array(Y.length >> 2), V = new Uint8Array(Y.length >> 2);
  rgbaToYuv420(new Uint8Array(m.ref), m.w, m.h, dec.codedW, dec.codedH, Y, U, V);
  dec.setRef(Y, U, V);
  const c0 = await pack({ Y, U, V });
  s = { dec, w: m.w, h: m.h, key, cur: 0, cps: new Map([[0, c0]]), bytes: sizeOf(c0) };
  states.set(m.sid, s);
  return s;
}

async function checkpoint(s, budget) {
  const c = await pack(s.dec.snapshot());
  s.cps.set(s.cur, c);
  s.bytes += sizeOf(c);
  while (s.bytes > budget && s.cps.size > 2) {
    // Every other checkpoint goes (frame 0 stays): the rest stay spread out.
    const ks = [...s.cps.keys()].sort((a, b) => a - b);
    for (let i = 1; i < ks.length; i += 2) { s.bytes -= sizeOf(s.cps.get(ks[i])); s.cps.delete(ks[i]); }
  }
}

async function render(m) {
  const s = await stateFor(m);
  if (!s) { self.postMessage({ cmd: 'need', req: m.req, what: 'ref' }); return; }
  const pk = proxies.get(m.pid) || [];
  const k = m.k;
  if (k < s.cur || k - s.cur > EVERY) {
    // The nearest checkpoint at or before k (when it is ahead of the picture now, or k is behind it).
    let best = -1;
    for (const c of s.cps.keys()) if (c <= k && c > best) best = c;
    if (best >= 0 && (k < s.cur || best > s.cur)) { await restore(s, s.cps.get(best)); s.cur = best; }
  }
  while (s.cur < k) {
    const pkt = pk[m.off + s.cur + 1];
    if (!pkt) { self.postMessage({ cmd: 'need', req: m.req, what: 'packets', have: s.cur }); return; }
    s.dec.decodePacket(pkt);
    s.cur++;
    if (s.cur % EVERY === 0 && !s.cps.has(s.cur)) await checkpoint(s, m.budget);
  }
  const rgba = s.dec.toRgba().slice();
  self.postMessage({ cmd: 'frame', req: m.req, k, rgba }, [rgba.buffer]);
}

// ---------- splice sessions ----------
const splices = new Map();   // sid -> { dec, pid, w, h, key, cur, cps, bytes, planes }
const parsed = new Map();    // pid -> Map frame -> record (least recently used first)
let parsedBytes = 0;
const PARSED_BYTES = 128 << 20;
// The step being made may go past PARSED_BYTES (its own records are not dropped while it uses them), up to
// PARSED_HARD: past that, records go least recently used first (slow, as each is parsed again).
const PARSED_HARD = 384 << 20;
let using = null;              // { pid, frames: Set } of the step being made
function recs(pid, sIdx, mbW, mbH) {
  let m = parsed.get(pid);
  if (!m) parsed.set(pid, m = new Map());
  let r = m.get(sIdx);
  if (r) { m.delete(sIdx); m.set(sIdx, r); return r; }
  const pkt = (proxies.get(pid) || [])[sIdx];
  if (!pkt || pkt.type !== 'p') return null;
  r = parsePacket(pkt, mbW, mbH);
  m.set(sIdx, r); parsedBytes += r.bytes;
  if (parsedBytes > PARSED_BYTES) evictParsed(pid, sIdx);
  return r;
}
// Make room. Least recently used would drop the records that the next frame needs (a step reads all the
// frames of its delays, so the one read first is the oldest use, and is read again next step): with
// more delays than fit, every record would be parsed again each frame. So: records of other proxies
// first, then this proxy's records that the step does not use, the oldest frame first (going forward,
// it is needed last, or never).
function evictParsed(pid, sIdx) {
  for (const [q, mm] of parsed) {
    if (q === pid) continue;
    for (const [k, v] of mm) { if (parsedBytes <= PARSED_BYTES) return; mm.delete(k); parsedBytes -= v.bytes; }
  }
  const mm = parsed.get(pid), keep = using && using.pid === pid ? using.frames : null;
  const ks = [...mm.keys()].filter(k => k !== sIdx && !(keep && keep.has(k))).sort((a, b) => a - b);
  for (const k of ks) { if (parsedBytes <= PARSED_BYTES) return; parsedBytes -= mm.get(k).bytes; mm.delete(k); }
  // The step alone is too big: it may go to PARSED_HARD, then least recently used.
  for (const [k, v] of mm) { if (parsedBytes <= PARSED_HARD) return; if (k === sIdx) continue; mm.delete(k); parsedBytes -= v.bytes; }
}
function dropParsed(pid) { const m = parsed.get(pid); if (m) { for (const v of m.values()) parsedBytes -= v.bytes; parsed.delete(pid); } }
function splice(m) {
  let s = splices.get(m.sid);
  if (s && s.key === m.key) return s;
  if (!m.w) return null;
  const dec = s && s.w === m.w && s.h === m.h ? s.dec : new Decoder(m.w, m.h);
  const n = dec.codedW * dec.codedH;
  s = { dec, pid: m.pid, w: m.w, h: m.h, key: m.key, cur: -1, cps: new Map(), bytes: 0,
    planes: { Y: new Uint8Array(n), U: new Uint8Array(n >> 2), V: new Uint8Array(n >> 2) } };
  splices.set(m.sid, s);
  return s;
}
// RGBA (w x h, the first row at the top) -> the planes of session s (coded size).
function toPlanes(s, rgba) {
  const P = s.planes, d = s.dec;
  rgbaToYuv420(new Uint8Array(rgba), s.w, s.h, d.codedW, d.codedH, P.Y, P.U, P.V);
  return P;
}
async function advanced(s, t, budget) {
  s.cur = t;
  if (t % EVERY === 0 && !s.cps.has(t)) await checkpoint(s, budget);
}
function reply(m, s, rgba) {
  const out = rgba ? s.dec.toRgba().slice() : null;
  self.postMessage({ cmd: 'frame', req: m.req, t: m.t, rgba: out }, out ? [out.buffer] : []);
}
async function sSeek(m) {
  const s = splice(m);
  let best = -1;
  for (const c of s.cps.keys()) if (c <= m.t && c > best) best = c;
  // From a checkpoint when the picture now is after t, or the checkpoint is nearer than it.
  if (best >= 0 && (s.cur > m.t || s.cur < 0 || best > s.cur)) { await restore(s, s.cps.get(best)); s.cur = best; }
  else if (s.cur > m.t) s.cur = -1;
  self.postMessage({ cmd: 'at', req: m.req, cur: s.cur });
}
async function sStep(m) {
  const s = splice(m);
  if (!s) throw new Error('splice: no session');
  const D = s.dec, mbW = D.mbW, mbH = D.mbH, t = m.t;
  if (m.op === 'init') {
    const P = toPlanes(s, m.plain);
    D.setRef(P.Y, P.U, P.V);
    await advanced(s, 0, m.budget);
    reply(m, s, m.want);
    return;
  }
  if (s.cur !== t - 1) throw new Error(`splice: frame ${t} after ${s.cur}`);
  if (m.op === 'all') {
    const r = t >= 1 ? recs(s.pid, t, mbW, mbH) : null;
    if (r) compose(D, D, () => r);
    reply(m, s, true);
    return;
  }
  // Time Map.
  const delays = m.delays ? new Int32Array(m.delays) : s.delays;
  s.delays = delays;
  const P = m.plain ? toPlanes(s, m.plain) : null;
  if (P) {
    // Blocks whose time is before frame 1 are the plain effect (they are not online in the proxy yet).
    const W = D.codedW, cW = W >> 1;
    for (let i = 0; i < delays.length; i++) {
      if (t - delays[i] >= 1) continue;
      const mx = i % mbW, my = (i / mbW) | 0;
      for (let y = 0; y < 16; y++) { const o = (my * 16 + y) * W + mx * 16; D.Y.set(P.Y.subarray(o, o + 16), o); }
      for (let y = 0; y < 8; y++) {
        const o = (my * 8 + y) * cW + mx * 8;
        D.U.set(P.U.subarray(o, o + 8), o); D.V.set(P.V.subarray(o, o + 8), o);
      }
    }
  }
  const frames = new Set();
  for (let i = 0; i < delays.length; i++) if (t - delays[i] >= 1) frames.add(t - delays[i]);
  using = { pid: s.pid, frames };
  try { compose(D, D, i => { const sIdx = t - delays[i]; return sIdx >= 1 ? recs(s.pid, sIdx, mbW, mbH) : null; }); }
  finally { using = null; }
  if (P && m.refresh > 0) {
    // Refresh: the picture moves a share r toward the plain effect.
    const k = Math.round(Math.min(1, m.refresh) * 256);
    for (const c of ['Y', 'U', 'V']) {
      const a = D[c], b = P[c];
      for (let i = 0; i < a.length; i++) a[i] += ((b[i] - a[i]) * k + 128) >> 8;
    }
  }
  await advanced(s, t, m.budget);
  reply(m, s, m.want);
}
async function sSet(m) {
  const s = splice(m);
  if (!s) throw new Error('splice: no session');
  const P = toPlanes(s, m.rgba);
  s.dec.setRef(P.Y, P.U, P.V);
  await advanced(s, m.t, m.budget);
  reply(m, s, m.want);
}

// Messages are handled one after another (checkpoints are packed and unpacked asynchronously).
let chain = Promise.resolve();
self.onmessage = e => { const m = e.data; chain = chain.then(() => handle(m)); };
async function handle(m) {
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
    } else if (m.cmd === 'dropProxy') { proxies.delete(m.pid); dropParsed(m.pid); }
    else if (m.cmd === 'render') await render(m);
    else if (m.cmd === 'sSeek') await sSeek(m);
    else if (m.cmd === 'sStep') await sStep(m);
    else if (m.cmd === 'sSet') await sSet(m);
    else if (m.cmd === 'drop') { states.delete(m.sid); splices.delete(m.sid); }
  } catch (err) {
    self.postMessage({ cmd: 'error', req: m.req, index: m.index, message: String(err && err.message ? err.message : err) });
  }
}
// Tests: the checkpoints of clip sid: { frames, bytes, raw } (raw: their size uncompressed).
self.addEventListener('message', e => {
  const m = e.data;
  if (m.cmd !== 'cpInfo') return;
  chain = chain.then(() => {
    const s = states.get(m.sid) || splices.get(m.sid);
    self.postMessage({ cmd: 'cpInfo', req: m.req, frames: s ? [...s.cps.keys()].sort((a, b) => a - b) : [], bytes: s ? s.bytes : 0, raw: s ? s.cps.size * s.dec.Y.length * 1.5 : 0 });
  });
});
