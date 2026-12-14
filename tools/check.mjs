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


// Scroll scrubs the preview in both modes (v0.3.0+).
if (+version.split('.')[1] >= 3) {
  for (const [w, h] of [[1280, 720], [390, 844], [844, 390]]) {
    const { p, ctx, errors } = await page(full, { width: w, height: h });
    const b64 = await makeWebm(p, 4);
    const chooser = p.waitForEvent('filechooser');
    await p.click('#tl-plus');
    await (await chooser).setFiles({ name: 'test.webm', mimeType: 'video/webm', buffer: Buffer.from(b64, 'base64') });
    await p.waitForFunction(() => Store.project.clips.length === 1, null, { timeout: 15000 });
    await p.waitForTimeout(300);
    const box = await p.locator('#timeline .card').boundingBox();
    const horiz = w > h;
    const cx = box.x + box.width / 2, cy = box.y + box.height / 2 + (horiz ? 10 : 0);
    const pxps = await p.evaluate(() => Timeline.pxPerSec);
    // Drag 60 px toward the start of the main axis: time moves forward by 60 / pxps.
    await p.mouse.move(cx, cy);
    await p.mouse.down();
    for (let i = 1; i <= 12; i++) await p.mouse.move(cx - (horiz ? 5 * i : 0), cy - (horiz ? 0 : 5 * i));
    await p.waitForTimeout(150);   // let velocity decay: no inertia
    await p.mouse.up();
    await p.waitForTimeout(400);
    const r = await p.evaluate(() => {
      const e = Engine.pools.video.find(x => x.clipId);
      return { t: Engine.time, vt: e ? e.el.currentTime : -1, thumbs: Timeline.thumbCount(), frames: Engine.stats.frames };
    });
    const exp = Math.round(60 / pxps * 30) / 30;
    if (Math.abs(r.t - exp) > 2 / 30) fail(`${w}x${h} scrub time ${r.t}, expected ${exp}`);
    if (Math.abs(r.vt - r.t) > 0.05) fail(`${w}x${h} preview not at scrub time: video ${r.vt} vs ${r.t}`);
    if (r.thumbs < 1) fail(`${w}x${h} no thumbnails`);
    // Flick: inertia carries the time further after release.
    await p.mouse.move(cx, cy); await p.mouse.down();
    for (let i = 1; i <= 4; i++) await p.mouse.move(cx - (horiz ? 15 * i : 0), cy - (horiz ? 0 : 15 * i));
    await p.mouse.up();
    const [tUp, fUp] = await p.evaluate(() => [Engine.time, Engine.stats.frames]);
    await p.waitForTimeout(600);
    const [tAfter, fAfter] = await p.evaluate(() => [Engine.time, Engine.stats.frames]);
    if (fAfter - fUp < 3) fail(`${w}x${h} preview did not update during inertia scrub (${fAfter - fUp} frames)`);
    await p.waitForTimeout(1500);
    if (!(tAfter > tUp)) fail(`${w}x${h} no inertia (${tUp} -> ${tAfter})`);
    // Ctrl + wheel zooms the timeline.
    await p.mouse.move(cx, cy);
    await p.keyboard.down('Control'); await p.mouse.wheel(0, -200); await p.keyboard.up('Control');
    await p.waitForTimeout(100);
    const px2 = await p.evaluate(() => Timeline.pxPerSec);
    if (!(px2 > pxps)) fail(`${w}x${h} ctrl+wheel zoom ${pxps} -> ${px2}`);
    // Play, then scroll: playback pauses.
    await p.click('[data-action="first"]');
    await p.click('[data-action="play"]');
    await p.waitForTimeout(300);
    await p.mouse.move(cx, cy); await p.mouse.down(); await p.mouse.move(cx - (horiz ? 20 : 0), cy - (horiz ? 0 : 20)); await p.mouse.up();
    if (await p.evaluate(() => Engine.playing)) fail(`${w}x${h} scroll during play did not pause`);
    await p.waitForTimeout(2000);
    await p.evaluate(() => Timeline.setView(1.2));
    await p.waitForTimeout(800);
    if (shots) await p.screenshot({ path: `${shots}/v${version}-scrub-${w}x${h}.png` });
    await p.click('[aria-label="Mute V1"]');
    await p.waitForTimeout(100);
    const muted = await p.evaluate(() => [Store.track('V1').mute, Engine.pools.video.find(x => x.clipId)?.gain.gain.value]);
    if (!muted[0] || muted[1] !== 0) fail(`${w}x${h} mute V1 ${muted}`);
    await p.click('[aria-label="Mute V1"]');
    if (errors.length) fail(`${w}x${h} errors: ` + errors.join(' | '));
    console.log(`scrub ${w}x${h}: t=${r.t.toFixed(3)} (exp ${exp.toFixed(3)}) video=${r.vt.toFixed(3)} thumbs=${r.thumbs} inertia ${tUp.toFixed(2)}->${tAfter.toFixed(2)} (${fAfter - fUp} preview frames) zoom ${pxps.toFixed(0)}->${px2.toFixed(0)}`);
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
