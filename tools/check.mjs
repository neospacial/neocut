// Dev check (Playwright): runs self-tests and layout checks on the dist build.
// Usage: node tools/check.mjs [version]   Screenshots go to $SHOTS (optional).
import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright');
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const version = process.argv[2] || /APP_VERSION\s*=\s*'([\d.]+)'/.exec(readFileSync('src/neocut.html', 'utf8'))[1];
const full = 'file://' + resolve(`dist/neocut-v${version}.html`);
const min = 'file://' + resolve(`dist/neocut-v${version}.min.html`);
const shots = process.env.SHOTS;
const browser = await chromium.launch({ args: ['--enable-unsafe-swiftshader', '--use-angle=swiftshader', '--autoplay-policy=no-user-gesture-required'] });
let failed = 0;
const fail = m => { failed++; console.log('FAIL', m); };

async function page(url, viewport) {
  const ctx = await browser.newContext({ viewport, deviceScaleFactor: 2 });
  const p = await ctx.newPage();
  const errors = [];
  p.on('pageerror', e => errors.push(e.message));
  p.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  await p.goto(url);
  await p.waitForTimeout(300);
  return { p, ctx, errors };
}

// Self-tests in the full build.
{
  const { p, ctx, errors } = await page(full + '#test', { width: 1280, height: 800 });
  await p.waitForFunction(() => window.__neocutTests, null, { timeout: 10000 });
  const t = await p.evaluate(() => window.__neocutTests);
  console.log(`self-tests: ${t.pass}/${t.total}`);
  for (const r of t.results) if (!r.ok) fail(`${r.name}: ${r.msg}`);
  if (errors.length) fail('errors: ' + errors.join(' | '));
  await ctx.close();
}

// Layout in both modes, both builds; and resize switching.
const sizes = [[1920, 1080], [844, 390], [390, 844], [1024, 1366], [1600, 300], [300, 320]];
const odd = ([w, h]) => (w > h ? h < 0.3164 * w + 120 || 0.4375 * w < 260 : h - 0.5625 * w < 200);
for (const url of [full, min]) {
  for (const [w, h] of sizes) {
    const { p, ctx, errors } = await page(url, { width: w, height: h });
    const r = await p.evaluate(() => {
      const rect = id => { const b = document.getElementById(id).getBoundingClientRect(); return [b.left, b.top, b.width, b.height]; };
      return { mode: document.getElementById('app').dataset.mode, preview: rect('preview'), drawer: rect('drawer'), timeline: rect('timeline'),
        canvas: rect('preview-canvas'), tpRows: new Set([...document.querySelectorAll('#transport button, #timecode')].map(e => (b => Math.round(b.top + b.height / 2))(e.getBoundingClientRect()))).size,
        hasTests: typeof Tests !== 'undefined' };
    });
    const expMode = w > h ? 'horizontal' : 'vertical';
    if (r.mode !== expMode) fail(`${w}x${h} mode ${r.mode}`);
    const pw = expMode === 'horizontal' ? 0.5625 * w : w;
    for (const n of ['preview', 'drawer', 'timeline']) if (r[n][2] < 40 || r[n][3] < 40) fail(`${w}x${h} ${n} collapsed`);
    if (!odd([w, h]) && Math.abs(r.preview[2] - pw) > 1) fail(`${w}x${h} preview w ${r.preview[2]}`);
    if (Math.abs(r.canvas[2] / r.canvas[3] - 16 / 9) > 0.01) fail(`${w}x${h} canvas aspect`);
    if (r.tpRows > 2) fail(`${w}x${h} transport has ${r.tpRows} rows`);
    if (url === min && r.hasTests) fail('min build has Tests');
    if (errors.length) fail(`${w}x${h} errors: ` + errors.join(' | '));
    console.log(`${url === min ? 'min ' : 'full'} ${w}x${h} ${r.mode} transport rows=${r.tpRows}`);
    if (shots && url === full) await p.screenshot({ path: `${shots}/v${version}-${w}x${h}.png` });
    // Resize to the other orientation: the mode must switch.
    await p.setViewportSize({ width: h, height: w });
    await p.waitForTimeout(150);
    const m2 = await p.evaluate(() => document.getElementById('app').dataset.mode);
    if (m2 === r.mode && w !== h) fail(`${w}x${h} -> ${h}x${w} did not switch mode`);
    await ctx.close();
  }
}


// Import a generated video with the + button and play it (v0.2.0+).
// Playwright's Chromium has no H.264 decoder, so the test video is WebM (VP8 + Opus) from MediaRecorder.
async function makeWebm(p, seconds = 3) {
  return p.evaluate(async (seconds) => {
    const c = document.createElement('canvas'); c.width = 320; c.height = 180;
    const g = c.getContext('2d');
    const ac = new AudioContext(); const osc = ac.createOscillator(); const dst = ac.createMediaStreamDestination();
    osc.frequency.value = 440; osc.connect(dst); osc.start();
    const stream = new MediaStream([...c.captureStream(30).getVideoTracks(), ...dst.stream.getAudioTracks()]);
    const rec = new MediaRecorder(stream, { mimeType: 'video/webm;codecs=vp8,opus' });
    const parts = []; rec.ondataavailable = e => parts.push(e.data);
    const t0 = performance.now();
    let raf;
    const draw = () => {
      const t = (performance.now() - t0) / 1000;
      g.fillStyle = `hsl(${(t * 120) % 360} 80% 50%)`; g.fillRect(0, 0, 320, 180);
      g.fillStyle = '#fff'; g.font = '48px sans-serif'; g.fillText(t.toFixed(1), 100, 110);
      raf = requestAnimationFrame(draw);
    };
    draw(); rec.start(250);
    await new Promise(r => setTimeout(r, seconds * 1000));
    rec.stop(); await new Promise(r => rec.onstop = r);
    cancelAnimationFrame(raf); osc.stop(); ac.close();
    const buf = new Uint8Array(await new Blob(parts, { type: 'video/webm' }).arrayBuffer());
    let bin = ''; for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
    return btoa(bin);
  }, seconds);
}
if (+version.split('.')[1] >= 2) {
  for (const [w, h] of [[1280, 720], [390, 844]]) {
    const { p, ctx, errors } = await page(full, { width: w, height: h });
    const b64 = await makeWebm(p);
    const chooser = p.waitForEvent('filechooser');
    await p.click('#tl-plus');
    await (await chooser).setFiles({ name: 'test.webm', mimeType: 'video/webm', buffer: Buffer.from(b64, 'base64') });
    await p.waitForFunction(() => Store.project.clips.length === 1, null, { timeout: 15000 });
    const clip = await p.evaluate(() => { const c = Store.project.clips[0]; const m = Media.get(c.mediaId); return { ...c, dur: m.duration, mw: m.width }; });
    if (clip.trackId !== 'V1' || clip.start !== 0 || !(clip.outPoint > 2)) fail(`${w}x${h} clip placement ${JSON.stringify(clip)}`);
    const f0 = await p.evaluate(() => Engine.stats.frames);
    await p.click('[data-action="play"]');
    await p.waitForTimeout(1500);
    const s = await p.evaluate(() => {
      const e = Engine.pools.video.find(x => x.clipId);
      return { time: Engine.time, playing: Engine.playing, frames: Engine.stats.frames, vt: e ? e.el.currentTime : -1, tc: document.getElementById('timecode').textContent };
    });
    if (shots) await p.screenshot({ path: `${shots}/v${version}-play-${w}x${h}.png` });
    if (!s.playing || s.time < 1 || s.time > 2.2) fail(`${w}x${h} playback clock ${JSON.stringify(s)}`);
    if (s.frames - f0 < 20) fail(`${w}x${h} few frames drawn: ${s.frames - f0}`);
    if (Math.abs(s.vt - s.time) > 0.3) fail(`${w}x${h} video out of sync: video ${s.vt} clock ${s.time}`);
    await p.click('[data-action="play"]');   // pause
    await p.waitForTimeout(100);
    const paused = await p.evaluate(() => ({ playing: Engine.playing, t: Engine.time }));
    if (paused.playing) fail(`${w}x${h} pause`);
    await p.waitForFunction(() => Media.all()[0].hasAudio !== null, null, { timeout: 15000 });
    const media = await p.evaluate(() => { const m = Media.all()[0]; return { hasAudio: m.hasAudio, peaks: m.peaks && m.peaks.levels[0].data.length }; });
    if (!media.hasAudio || !media.peaks) fail(`${w}x${h} audio peaks ${JSON.stringify(media)}`);
    // Step and jump.
    await p.click('[data-action="first"]');
    await p.click('[data-action="fwd"]');
    const t1 = await p.evaluate(() => Engine.time);
    if (Math.abs(t1 - 1 / 30) > 1e-9) fail(`${w}x${h} step forward ${t1}`);
    await p.click('[data-action="last"]');
    const t2 = await p.evaluate(() => [Engine.time, Engine.lastFrameTime()]);
    if (t2[0] !== t2[1]) fail(`${w}x${h} go to last ${t2}`);
    if (errors.length) fail(`${w}x${h} errors: ` + errors.join(' | '));
    console.log(`play ${w}x${h}: t=${s.time.toFixed(2)} video=${s.vt.toFixed(2)} frames=${s.frames - f0} audio=${media.hasAudio}`);
    await ctx.close();
  }
}

// Error screen when a feature is missing.
{
  const ctx = await browser.newContext();
  await ctx.addInitScript(() => { delete window.VideoEncoder; });
  const p = await ctx.newPage();
  await p.goto(min);
  const txt = await p.evaluate(() => document.getElementById('error-screen').hidden ? '' : document.getElementById('error-screen').innerText);
  if (!/VideoEncoder/.test(txt) || !/Use Chrome, Edge or Opera/.test(txt)) fail('error screen: ' + txt);
  else console.log('error screen ok');
  if (shots) await p.screenshot({ path: `${shots}/v${version}-error.png` });
  await ctx.close();
}

await browser.close();
console.log(failed ? `${failed} failure(s)` : 'all checks passed');
process.exit(failed ? 1 : 0);
