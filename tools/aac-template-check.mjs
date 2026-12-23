// Check for templates/aac-codec-v1.0.0.html (Playwright): encode/decode round trips (exact length, no shift,
// quality), M4A write/read, WAV read/write, resampling and mixing, streaming = one-shot, errors, and the demo.
// Usage: node tools/aac-template-check.mjs [path]
import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright');
import { resolve } from 'node:path';

const file = resolve(process.argv[2] || 'templates/aac-codec-v1.0.0.html');
const browser = await chromium.launch();
const page = await browser.newPage();
const errors = [];
page.on('pageerror', e => errors.push(e.message));
page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
await page.goto('file://' + file);
let failed = 0;
const fail = m => { failed++; console.log('FAIL', m); };

const r = await page.evaluate(async () => {
  const A = AacCodec, out = {};
  // Test signal: a tone plus a chirp (broadband, so the best lag is sharp) and two clicks.
  const sig = (rate, ch, n) => {
    const planes = [];
    for (let c = 0; c < ch; c++) {
      const p = new Float32Array(n);
      for (let i = 0; i < n; i++) { const t = i / rate; p[i] = 0.25 * Math.sin(2 * Math.PI * (330 + 110 * c) * t) + 0.2 * Math.sin(2 * Math.PI * (200 * t + 2000 * t * t)); }
      for (const k of [Math.floor(n * 0.3), Math.floor(n * 0.7)]) if (k < n) p[k] += 0.4;
      planes.push(p);
    }
    return { sampleRate: rate, planes };
  };
  // Best lag of b against a (-60..60) and the SNR in dB at that lag.
  const align = (a, b) => {
    const n = Math.min(a.length, b.length), s0 = Math.floor(n * 0.1), s1 = Math.floor(n * 0.9);
    let best = 0, bv = -Infinity;
    for (let L = -60; L <= 60; L++) { let v = 0; for (let i = s0; i < s1; i++) v += a[i] * (b[i + L] || 0); if (v > bv) { bv = v; best = L; } }
    let e = 0, s = 0; for (let i = s0; i < s1; i++) { s += a[i] * a[i]; const d = a[i] - (b[i + best] || 0); e += d * d; }
    return { lag: best, snr: Math.round(10 * Math.log10(s / Math.max(e, 1e-12)) * 10) / 10 };
  };
  out.support = await A.support();
  // 1. Stereo 48 kHz, 2 s, built-in: exact length after decode, no shift, M4A read back = encoded.
  const p48 = sig(48000, 2, 96000 + 333);
  const e48 = await A.encode(p48, { encoder: 'builtin' });
  out.e48 = { encoder: e48.encoder, frames: e48.frames.length, priming: e48.priming, length: e48.length, rate: e48.sampleRate, ch: e48.channelCount, type: e48.blob.type, kbps: Math.round(e48.blob.size * 8 / (e48.length / 48000) / 1000) };
  const back = A.readM4a(await e48.blob.arrayBuffer());
  out.readBack = back && back.priming === e48.priming && back.length === e48.length && back.sampleRate === 48000 && back.channelCount === 2 && back.asc.join() === e48.asc.join()
    && back.frames.length === e48.frames.length && back.frames.every((f, i) => f.length === e48.frames[i].length && f.every((x, j) => x === e48.frames[i][j]));
  const d48 = await A.decode(e48), d48b = await A.decode(e48.blob);
  out.d48 = { len: d48.planes[0].length, rate: d48.sampleRate, ch: d48.planes.length, L: align(p48.planes[0], d48.planes[0]), R: align(p48.planes[1], d48.planes[1]), sameAsBlob: d48b.planes[0].length === d48.planes[0].length };
  // 2. Mono 44.1 kHz at 96 kb/s.
  const p44 = sig(44100, 1, 50000);
  const e44 = await A.encode(p44, { encoder: 'builtin', bitrate: 96000 });
  const d44 = await A.decode(e44.blob);
  out.d44 = { rate: e44.sampleRate, ch: e44.channelCount, len: d44.planes[0].length, want: 50000, al: align(p44.planes[0], d44.planes[0]) };
  // 3. WAV: 16-bit within one step, float exact; encode a WAV blob keeps 44.1 kHz.
  const w16 = A.readWav(await A.writeWav(p44).arrayBuffer()), wf = A.readWav(await A.writeWav(p48, { float: true }).arrayBuffer());
  let m16 = 0; p44.planes[0].forEach((v, i) => { m16 = Math.max(m16, Math.abs(v - w16.planes[0][i])); });
  out.wav = { m16: m16 <= 1 / 32768 + 1e-9, float: wf.planes.every((p, c) => p.every((v, i) => v === p48.planes[c][i])), rate: w16.sampleRate };
  const ew = await A.encode(A.writeWav(p44), { encoder: 'builtin' });
  out.wavEncode = { rate: ew.sampleRate, len: ew.length };
  // 4. 22.05 kHz, 3 channels -> 48 kHz stereo.
  const p22 = sig(22050, 3, 22050);
  const e22 = await A.encode(p22, { encoder: 'builtin' });
  out.e22 = { rate: e22.sampleRate, ch: e22.channelCount, len: e22.length, want: 48000 };
  // 5. Streaming in odd blocks = one-shot.
  const s = await A.createEncoder({ sampleRate: 48000, channels: 2, encoder: 'builtin' });
  for (let i = 0; i < p48.planes[0].length; i += 7777) await s.push(p48.planes.map(p => p.subarray(i, i + 7777)));
  const sr = await s.finish();
  out.stream = sr.frames.length === e48.frames.length && sr.frames.every((f, i) => f.length === e48.frames[i].length && f.every((x, j) => x === e48.frames[i][j]));
  // 6. Very short input (100 samples).
  const tiny = await A.decode(await A.encode(sig(48000, 1, 100), { encoder: 'builtin' }));
  out.tiny = tiny.planes[0].length;
  // 7. 'native' where the browser has none: a clear error.
  if (!out.support.nativeEncoder) { try { await A.encode(p44, { encoder: 'native' }); out.nativeErr = 'no error'; } catch (e) { out.nativeErr = e.message; } }
  // 8. A WAV through decode() (not M4A).
  out.decWav = (await A.decode(A.writeWav(p44))).planes[0].length;
  // 9. Fallback: without AudioDecoder, decodeAudioData of the M4A (the browser applies the edit list).
  const AD = window.AudioDecoder; window.AudioDecoder = undefined;
  try { const f = await A.decode(e48.blob), g = await A.decode(e44); out.fallback = { len: f.planes[0].length, L: align(p48.planes[0], f.planes[0]), len44: g.planes[0].length, al44: align(p44.planes[0], g.planes[0]) }; }
  finally { window.AudioDecoder = AD; }
  // 10. Auto picks a working encoder.
  out.auto = (await A.encode(p44)).encoder;
  return out;
});
console.log(JSON.stringify(r));
const ok = (c, m) => { if (!c) fail(m); };
ok(r.e48.priming === 1024 && r.e48.length === 96333 && r.e48.frames === Math.ceil((96333 + 1024) / 1024) && r.e48.type === 'audio/mp4', 'stereo encode ' + JSON.stringify(r.e48));
ok(r.e48.kbps > 150 && r.e48.kbps < 230, 'stereo bitrate ' + r.e48.kbps);
ok(r.readBack, 'M4A read back differs');
ok(r.d48.len === 96333 && r.d48.rate === 48000 && r.d48.ch === 2 && r.d48.sameAsBlob, 'stereo decode ' + JSON.stringify(r.d48));
ok(r.d48.L.lag === 0 && r.d48.R.lag === 0, 'stereo decode shifted ' + JSON.stringify(r.d48));
ok(r.d48.L.snr > 15 && r.d48.R.snr > 15, 'stereo quality ' + JSON.stringify(r.d48));
ok(r.d44.rate === 44100 && r.d44.ch === 1 && r.d44.len === 50000 && r.d44.al.lag === 0 && r.d44.al.snr > 12, 'mono 44.1 ' + JSON.stringify(r.d44));
ok(r.wav.m16 && r.wav.float && r.wav.rate === 44100, 'wav ' + JSON.stringify(r.wav));
ok(r.wavEncode.rate === 44100 && r.wavEncode.len === 50000, 'encode WAV blob ' + JSON.stringify(r.wavEncode));
ok(r.e22.rate === 48000 && r.e22.ch === 2 && Math.abs(r.e22.len - r.e22.want) <= 1, 'resample/mix ' + JSON.stringify(r.e22));
ok(r.stream, 'streaming encode differs from one-shot');
ok(r.tiny === 100, 'short input length ' + r.tiny);
if (!r.support.nativeEncoder) ok(/no AAC AudioEncoder/.test(r.nativeErr), 'native error ' + r.nativeErr);
ok(r.fallback.len === 96333 && r.fallback.L.lag === 0 && r.fallback.L.snr > 15 && r.fallback.len44 === 50000 && r.fallback.al44.lag === 0, 'decodeAudioData fallback ' + JSON.stringify(r.fallback));
ok(r.decWav === 50000, 'decode WAV ' + r.decWav);
ok(r.auto === (r.support.nativeEncoder && r.support.nativeDelay != null ? 'native' : 'builtin'), 'auto encoder ' + r.auto);

// Demo: pick a WAV, encode, decode.
{
  const wav = await page.evaluate(async () => { const n = 48000, p = new Float32Array(n); for (let i = 0; i < n; i++) p[i] = 0.3 * Math.sin(i / 7); const b = new Uint8Array(await AacCodec.writeWav({ sampleRate: 48000, planes: [p, p] }).arrayBuffer()); let s = ''; for (const x of b) s += String.fromCharCode(x); return btoa(s); });
  await page.setInputFiles('#demo-file', { name: 'tone.wav', mimeType: 'audio/wav', buffer: Buffer.from(wav, 'base64') });
  await page.click('#demo-encode');
  await page.waitForFunction(() => /Encoded with|Error/.test(document.getElementById('demo-out').textContent), null, { timeout: 30000 });
  const t1 = await page.textContent('#demo-out');
  await page.click('#demo-decode');
  await page.waitForFunction(() => /Decoded|Error/.test(document.getElementById('demo-out').textContent), null, { timeout: 30000 });
  const t2 = await page.textContent('#demo-out');
  const links = await page.$$eval('#demo-results a', a => a.map(x => x.download));
  ok(/Encoded with/.test(t1) && /1\.00 s/.test(t1), 'demo encode: ' + t1);
  ok(/Decoded the M4A: 1\.000 s \(48000 samples\), 48000 Hz, 2 ch/.test(t2), 'demo decode: ' + t2);
  ok(links.join() === 'tone.m4a,decoded.wav', 'demo links ' + links);
  if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT, fullPage: true });
  console.log('demo:', t1.replace(/\n/g, ' | '), '||', t2);
}
if (errors.length) fail('page errors: ' + errors.join(' | '));
await browser.close();
console.log(failed ? `${failed} failure(s)` : 'all passed');
process.exit(failed ? 1 : 0);
