// Dev check (Playwright): runs self-tests and layout checks on the dist build.
// Usage: node tools/check.mjs [version]   Screenshots go to $SHOTS (optional).
import { createRequire } from 'node:module';
const { chromium, devices } = createRequire(import.meta.url)('playwright');
import { readFileSync, writeFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';

const version = process.argv[2] || /APP_VERSION\s*=\s*'([\d.]+)'/.exec(readFileSync('src/neocut.html', 'utf8'))[1];
const full = 'file://' + resolve(`dist/neocut-v${version}.html`);
const min = 'file://' + resolve(`dist/neocut-v${version}.min.html`);
const shots = process.env.SHOTS;
// Phase gate: true from v0.<minor>.0 on (any 1.x includes every 0.x phase).
const atLeast = minor => { const [a, b] = version.split('.').map(Number); return a >= 1 || b >= minor; };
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
        canvas: rect('preview-canvas'), zoom: rect('pv-ctl'), play: rect('transport').length && (b => [b.left, b.top, b.width, b.height])(document.querySelector('#transport .tp-nav').getBoundingClientRect()),
        undoRow: (b => Math.round(b.top + b.height / 2))(document.querySelector('[data-action="undo"]').getBoundingClientRect()),
        playRow: (b => Math.round(b.top + b.height / 2))(document.querySelector('[data-action="play"]').getBoundingClientRect()),
        steps: [...document.querySelectorAll('[data-action="back"], [data-action="fwd"]')].filter(e => e.offsetParent).length,
        narrow: document.getElementById('drawer').getBoundingClientRect().width <= 440 || (document.getElementById('app').dataset.mode === 'horizontal' && document.getElementById('drawer').getBoundingClientRect().width <= 520),
        tpRows: new Set([...document.querySelectorAll('#transport .tp-btn')].filter(e => e.offsetParent).map(e => (b => Math.round(b.top + b.height / 2))(e.getBoundingClientRect()))).size,
        hasTests: typeof Tests !== 'undefined' };
    });
    const expMode = w > h ? 'horizontal' : 'vertical';
    if (r.mode !== expMode) fail(`${w}x${h} mode ${r.mode}`);
    const pw = expMode === 'horizontal' ? 0.5625 * w : w;
    for (const n of ['preview', 'drawer', 'timeline']) if (r[n][2] < 40 || r[n][3] < 40) fail(`${w}x${h} ${n} collapsed`);
    if (!odd([w, h]) && Math.abs(r.preview[2] - pw) > 1) fail(`${w}x${h} preview w ${r.preview[2]}`);
    if (Math.abs(r.canvas[2] / r.canvas[3] - 16 / 9) > 0.01) fail(`${w}x${h} canvas aspect`);
    if (r.tpRows > 1) fail(`${w}x${h} transport buttons in ${r.tpRows} rows`);
    if (Math.abs(r.undoRow - r.playRow) > 2) fail(`${w}x${h} undo not in the play row`);
    if (r.steps !== (r.narrow ? 0 : 2)) fail(`${w}x${h} step buttons shown: ${r.steps} (narrow ${r.narrow})`);
    // Preview zoom (user decision): horizontal, left of the play buttons in their row; vertical, a row above them.
    const zc = r.zoom[1] + r.zoom[3] / 2, pc = r.play[1] + r.play[3] / 2;
    if (r.zoom[2] < 100) fail(`${w}x${h} zoom control too narrow ${r.zoom}`);
    if (expMode === 'horizontal' && !(Math.abs(zc - pc) < 4 && r.zoom[0] + r.zoom[2] <= r.play[0] + 1)) fail(`${w}x${h} zoom not left of play ${r.zoom} ${r.play}`);
    if (expMode === 'vertical' && !(r.zoom[1] + r.zoom[3] <= r.play[1] + 1)) fail(`${w}x${h} zoom not above play ${r.zoom} ${r.play}`);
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
if (atLeast(2)) {
  for (const [w, h] of [[1280, 720], [390, 844]]) {
    const { p, ctx, errors } = await page(full, { width: w, height: h });
    const b64 = await makeWebm(p);
    const chooser = p.waitForEvent('filechooser');
    await p.click('#tl-here'); await p.click('#tl-menu [data-add="media"]');
    await (await chooser).setFiles({ name: 'test.webm', mimeType: 'video/webm', buffer: Buffer.from(b64, 'base64') });
    await p.waitForFunction(() => Store.project.clips.length === 1, null, { timeout: 15000 });
    const clip = await p.evaluate(() => { const c = Store.project.clips[0]; const m = Media.get(c.mediaId); return { ...c, dur: m.duration, mw: m.width }; });
    if (clip.trackId !== 'V1' || clip.start !== 0 || !(clip.outPoint > 2)) fail(`${w}x${h} clip placement ${JSON.stringify(clip)}`);
    const f0 = await p.evaluate(() => Engine.stats.frames);
    await p.click('[data-action="play"]');
    await p.waitForTimeout(1500);
    const s = await p.evaluate(() => {
      const e = Engine.pools.video.find(x => x.clipId);
      return { time: Engine.time, playing: Engine.playing, frames: Engine.stats.frames, vt: e ? e.el.currentTime : -1 };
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
    if (await p.isVisible('[data-action="fwd"]')) await p.click('[data-action="fwd"]'); else await p.evaluate(() => Engine.step(1));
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
if (atLeast(3)) {
  for (const [w, h] of [[1280, 720], [390, 844], [844, 390]]) {
    const { p, ctx, errors } = await page(full, { width: w, height: h });
    const b64 = await makeWebm(p, 4);
    const chooser = p.waitForEvent('filechooser');
    await p.click('#tl-here'); await p.click('#tl-menu [data-add="media"]');
    await (await chooser).setFiles({ name: 'test.webm', mimeType: 'video/webm', buffer: Buffer.from(b64, 'base64') });
    await p.waitForFunction(() => Store.project.clips.length === 1, null, { timeout: 15000 });
    await p.waitForTimeout(300);
    const box = await p.locator('#timeline .card').boundingBox();
    const horiz = w > h;
    // Drag on an empty track (V2): a mouse drag on a clip moves the clip (v0.4.0+).
    const a2 = await p.evaluate(() => Timeline.tracks.find(t => t.id === 'V2'));
    const cx = horiz ? box.x + box.width / 2 : box.x + a2.pos + a2.size / 2;
    const cy = horiz ? box.y + a2.pos + a2.size / 2 : box.y + box.height / 2;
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


// Editing with mouse and with touch, both layouts (v0.4.0+).
if (atLeast(4)) {
  for (const input of ['mouse', 'touch']) for (const [w, h] of [[1280, 720], [390, 844]]) {
    const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: 1, hasTouch: input === 'touch' });
    const p = await ctx.newPage();
    const errors = [];
    p.on('pageerror', e => errors.push(e.message));
    await p.goto(full);
    const cdp = await ctx.newCDPSession(p);
    const horiz = w > h;
    const tag = `edit ${input} ${w}x${h}`;
    await p.evaluate(async () => {
      const files = [];
      for (const [n, col] of [['A', '#c33'], ['B', '#3c3'], ['C', '#33c']]) {
        const c = new OffscreenCanvas(160, 90), g = c.getContext('2d');
        g.fillStyle = col; g.fillRect(0, 0, 160, 90); g.fillStyle = '#fff'; g.font = '60px sans-serif'; g.fillText(n, 60, 70);
        files.push(new File([await c.convertToBlob()], n + '.png', { type: 'image/png' }));
      }
      await Timeline.importFiles(files);
    });
    // Zoom so the 15 s project fills about 80 % of the panel, centered.
    await p.evaluate(h => { const r = document.querySelector('#timeline .card').getBoundingClientRect(); Timeline.setZoom((h ? r.width : r.height) * 0.8 / 15); Timeline.setView(7.5); }, horiz);
    await p.waitForTimeout(100);
    const ids = await p.evaluate(() => Store.project.clips.map(c => c.id));
    const [A, B, C] = ids;
    const rect = id => p.evaluate(id => Timeline.clientRect(id), id);
    const lane = id => p.evaluate(id => Timeline.laneRect(id), id);
    const order = () => p.evaluate(() => Timeline.ops.onTrack(Store.project, 'V1').map(c => c.id + '@' + +c.start.toFixed(3)).join(' '));
    const ctr = r => [r.x + r.w / 2, r.y + r.h / 2];
    const along = (x, y, d) => horiz ? [x + d, y] : [x, y + d];   // move d px on the time axis
    const tp = (type, x, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
    async function tap([x, y]) {
      if (input === 'mouse') await p.mouse.click(x, y);
      else { await tp('touchStart', x, y); await tp('touchEnd'); }
      await p.waitForTimeout(80);
    }
    async function drag([x0, y0], [x1, y1], { lift = false } = {}) {
      const steps = 12;
      if (input === 'mouse') {
        await p.mouse.move(x0, y0); await p.mouse.down();
        for (let i = 1; i <= steps; i++) await p.mouse.move(x0 + (x1 - x0) * i / steps, y0 + (y1 - y0) * i / steps);
        await p.waitForTimeout(150); await p.mouse.up();
      } else {
        await tp('touchStart', x0, y0);
        if (lift) await p.waitForTimeout(500);       // long press
        for (let i = 1; i <= steps; i++) await tp('touchMove', x0 + (x1 - x0) * i / steps, y0 + (y1 - y0) * i / steps);
        await p.waitForTimeout(150); await tp('touchEnd');
      }
      await p.waitForTimeout(100);
    }
    const sel = () => p.evaluate(() => Store.project.selection && Store.project.selection.id);
    const pxps = await p.evaluate(() => Timeline.pxPerSec);

    // 1. Tap selects; tap on empty space clears.
    await tap(ctr(await rect(B)));
    if (await sel() !== B) fail(`${tag}: tap did not select B`);
    const a2 = await lane('V2');
    await tap(ctr(a2));
    if (await sel() !== null) fail(`${tag}: tap on empty did not clear`);
    // 2. Trim the end of B by +1 s (ripples C), then undo.
    await tap(ctr(await rect(B)));
    let r = await rect(B);
    const endPt = horiz ? [r.x + r.w - 4, r.y + r.h / 2] : [r.x + r.w / 2, r.y + r.h - 4];
    await drag(endPt, along(...endPt, pxps * 1));
    let o = await order();
    if (o !== `${A}@0 ${B}@5 ${C}@11`) fail(`${tag}: trim end ${o}`);
    await p.click('[data-action="undo"]');
    o = await order();
    if (o !== `${A}@0 ${B}@5 ${C}@10`) fail(`${tag}: undo trim ${o}`);
    // 3. Trim start of B by +1 s (V1: start stays, length shrinks).
    r = await rect(B);
    const startPt = horiz ? [r.x + 4, r.y + r.h / 2] : [r.x + r.w / 2, r.y + 4];
    await drag(startPt, along(...startPt, pxps * 1));
    o = await order();
    const inB = await p.evaluate(id => Store.project.clips.find(c => c.id === id).inPoint, B);
    if (o !== `${A}@0 ${B}@5 ${C}@9` || inB !== 0) fail(`${tag}: trim start ${o} in=${inB} ` + JSON.stringify(await p.evaluate(() => [Timeline.viewTime, Timeline.pxPerSec])) + ' pxps0=' + pxps);   // image: outPoint shrinks
    await p.click('[data-action="undo"]');
    // 4. Move A after C (touch: long press first).
    const ca = ctr(await rect(A));
    const cc = await rect(C);
    const target = horiz ? [cc.x + cc.w * 0.8, ca[1]] : [ca[0], cc.y + cc.h * 0.8];
    if (input === 'mouse') { await p.mouse.move(...ca); await p.mouse.down(); for (let i = 1; i <= 12; i++) await p.mouse.move(ca[0] + (target[0] - ca[0]) * i / 12, ca[1] + (target[1] - ca[1]) * i / 12); }
    else { await tp('touchStart', ...ca); await p.waitForTimeout(500); for (let i = 1; i <= 12; i++) await tp('touchMove', ca[0] + (target[0] - ca[0]) * i / 12, ca[1] + (target[1] - ca[1]) * i / 12); }
    await p.waitForTimeout(150);
    if (shots && input === 'mouse') await p.screenshot({ path: `${shots}/v${version}-move-${w}x${h}.png` });
    if (input === 'mouse') await p.mouse.up(); else await tp('touchEnd');
    await p.waitForTimeout(100);
    o = await order();
    if (o !== `${B}@0 ${C}@5 ${A}@10`) fail(`${tag}: move on V1 ${o}`);
    // 5. Move C to V2 (cross-track); V1 closes the gap.
    const c5 = ctr(await rect(C)), v2 = await lane('V2');
    const to = horiz ? [c5[0], v2.y + v2.h / 2] : [v2.x + v2.w / 2, c5[1]];
    await drag(c5, to, { lift: true });
    o = await order();
    const cOn = await p.evaluate(id => { const c = Store.project.clips.find(x => x.id === id); return c.trackId + '@' + c.start; }, C);
    if (o !== `${B}@0 ${A}@5` || cOn !== 'V2@5') fail(`${tag}: cross-track ${o} / C ${cOn}`);
    // 6. A drop onto an occupied free-track place more than 1 s from a free place is cancelled.
    const b6 = ctr(await rect(B)), c6 = await rect(C);
    const to6 = horiz ? [c6.x + c6.w / 2, c6.y + c6.h / 2] : [c6.x + c6.w / 2, c6.y + c6.h / 2];
    await drag(b6, to6, { lift: true });
    o = await order();
    if (o !== `${B}@0 ${A}@5`) fail(`${tag}: invalid drop not cancelled ${o}`);
    // 7. Split B at 2 s with the clip menu (right click, or a tap on the selected clip); duplicate; delete.
    async function clipMenu(id, item) {
      const r = await rect(id), [x, y] = ctr(r);
      if (input === 'mouse') { await p.mouse.click(x, y, { button: 'right' }); await p.waitForTimeout(80); }
      else { if (await sel() !== id) await tap([x, y]); await tap([x, y]); }
      const open = await p.evaluate(() => Timeline.clipMenuFor);
      if (open !== id) { fail(`${tag}: clip menu for ${id}: ${open}`); return; }
      await p.click(`#clip-menu [data-cm="${item}"]`);
      if (await p.evaluate(() => !document.getElementById('clip-menu').hidden)) fail(`${tag}: clip menu stays open after ${item}`);
    }
    const rb7 = await rect(B);
    const s7 = await sel();
    await tap(ctr(rb7));
    if (await sel() !== B) fail(`${tag}: tap B before split: rect ${JSON.stringify(rb7)} sel before ${s7} after ${await sel()} ` + JSON.stringify(await p.evaluate(() => [Timeline.viewTime, Timeline.tracks])));
    await p.evaluate(() => Engine.setTime(2));
    await clipMenu(B, 'split');
    let n = await p.evaluate(() => Store.project.clips.length);
    if (n !== 4) fail(`${tag}: split (${n} clips) ` + JSON.stringify(await p.evaluate(() => ({ t: Engine.time, sel: Store.project.selection, clips: Store.project.clips.map(c => [c.id, c.trackId, c.start, c.inPoint, c.outPoint]) }))));
    await clipMenu(await sel(), 'duplicate');
    n = await p.evaluate(() => Store.project.clips.length);
    if (n !== 5) fail(`${tag}: duplicate (${n} clips)`);
    await clipMenu(await sel(), 'delete');
    n = await p.evaluate(() => [Store.project.clips.length, Store.projectEnd()]);
    if (n[0] !== 4 || n[1] !== 10) fail(`${tag}: delete ${n}`);
    // 8. Undo all the way, then redo once.
    for (let i = 0; i < 5; i++) await p.click('[data-action="undo"]');   // delete, duplicate, split, 2 moves
    o = await order();
    if (o !== `${A}@0 ${B}@5 ${C}@10`) fail(`${tag}: undo to start ${o}`);
    await p.click('[data-action="undo"]');                                   // the import
    if (await order() !== '' || !(await p.isDisabled('[data-action="undo"]'))) fail(`${tag}: undo import`);
    await p.click('[data-action="redo"]');
    if (await order() !== `${A}@0 ${B}@5 ${C}@10`) fail(`${tag}: redo import`);
    if (errors.length) fail(`${tag} errors: ` + errors.join(' | '));
    console.log(`${tag}: done`);
    await ctx.close();
  }
}


// Two stacked clips composite in real time; Transform/Compositing/Color panels drive them (v0.5.0+).
if (atLeast(5)) {
  for (const [w, h] of [[1280, 720], [390, 844]]) {
    const { p, ctx, errors } = await page(full, { width: w, height: h });
    const tag = `composite ${w}x${h}`;
    const b64 = await makeWebm(p, 3);
    // V1: video. V2: image, left half opaque red, right half transparent.
    await p.evaluate(async (b64) => {
      const bin = atob(b64), u = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
      const oc = new OffscreenCanvas(320, 180), g = oc.getContext('2d');
      g.fillStyle = '#ff0000'; g.fillRect(0, 0, 160, 180);
      await Timeline.importFiles([new File([u], 'v.webm', { type: 'video/webm' }), new File([await oc.convertToBlob()], 'over.png', { type: 'image/png' })]);
      const img = Store.project.clips[1];
      Timeline.ops.move(Store.project, img.id, { trackId: 'V2', start: 0 });
      Store.commit('Move');
      Store.select(img.id);
      Engine.setTime(1);
    }, b64);
    for (const id of ['transform', 'compositing', 'color']) {
      const open = await p.getAttribute(`[data-panel="${id}"]`, 'data-open');
      if (open === null) await p.click(`#dp-head-${id}`);
    }
    await p.waitForTimeout(300);
    // Read a preview pixel from a screenshot (the WebGL canvas does not keep its buffer).
    async function pixel(fx, fy) {
      const box = await p.locator('#preview-canvas').boundingBox();
      const png = await p.screenshot({ clip: { x: box.x + box.width * fx - 1, y: box.y + box.height * fy - 1, width: 3, height: 3 } });
      return p.evaluate(async b => {
        const bin = atob(b), u = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
        const bm = await createImageBitmap(new Blob([u], { type: 'image/png' }));
        const c = new OffscreenCanvas(bm.width, bm.height), g = c.getContext('2d'); g.drawImage(bm, 0, 0);
        return [...g.getImageData(1, 1, 1, 1).data.slice(0, 3)];
      }, png.toString('base64'));
    }
    const vid = await pixel(0.75, 0.5);        // right half: video shows through the transparent part
    const over = await pixel(0.25, 0.5);       // left half: red image over the video
    if (!(over[0] > 200 && over[1] < 40 && over[2] < 40)) fail(`${tag}: red overlay ${over}`);
    if (vid[0] > 200 && vid[1] < 40) fail(`${tag}: transparent half is red ${vid}`);
    // Blend mode multiply via the select: red * video color.
    await p.selectOption('.dp-select', 'multiply');
    await p.waitForTimeout(150);
    const mul = await pixel(0.25, 0.5);
    const blend = await p.evaluate(() => Store.selectedClip().blend);
    if (blend !== 'multiply' || mul[1] > 30 || mul[2] > 30) fail(`${tag}: multiply ${blend} ${mul}`);
    // Opacity slider drag: one undo step.
    const undoBefore = await p.evaluate(() => Store.canUndo);
    const sl = p.locator('[data-param="opacity"] .sl-range');
    const sb = await sl.boundingBox();
    await sl.scrollIntoViewIfNeeded();
    const sb2 = await sl.boundingBox();
    await p.mouse.move(sb2.x + sb2.width - 10, sb2.y + sb2.height / 2); await p.mouse.down();
    for (let i = 1; i <= 8; i++) await p.mouse.move(sb2.x + sb2.width - 10 - i * (sb2.width * 0.5 - 10) / 8, sb2.y + sb2.height / 2);
    await p.mouse.up();
    const op = await p.evaluate(() => Store.selectedClip().params.opacity);
    if (!(op > 40 && op < 60)) fail(`${tag}: opacity drag ${op}`);
    await p.click('[data-action="undo"]');
    const opU = await p.evaluate(() => Store.selectedClip().params.opacity);
    if (opU !== 100) fail(`${tag}: one undo restores opacity (${opU})`);
    // Type an exact value: scale 50.
    await p.click('[data-param="scale"] .sl-val');
    await p.fill('.sl-edit', '50'); await p.keyboard.press('Enter');
    const sc = await p.evaluate(() => Store.selectedClip().params.scale);
    if (sc !== 50) fail(`${tag}: typed scale ${sc}`);
    // Double-tap the label resets.
    await p.click('[data-param="scale"] .sl-label'); await p.click('[data-param="scale"] .sl-label');
    const sc2 = await p.evaluate(() => Store.selectedClip().params.scale);
    if (sc2 !== 100) fail(`${tag}: double-tap reset ${sc2}`);
    // Fill and flip buttons.
    await p.click('.dp-btn:text-is("Fill")');
    await p.click('.dp-btn:text-is("Flip H")');
    const tr = await p.evaluate(() => { const c = Store.selectedClip(); return c.fit + ',' + c.flipH; });
    if (tr !== 'fill,true') fail(`${tag}: fit/flip ${tr}`);
    // Flip H moves the red half to the right.
    await p.selectOption('.dp-select', 'normal');
    await p.waitForTimeout(150);
    const flipped = await pixel(0.75, 0.5);
    if (!(flipped[0] > 200 && flipped[1] < 40)) fail(`${tag}: flip H ${flipped}`);
    // Real time: play with two layers.
    await p.click('[data-action="first"]');
    const f0 = await p.evaluate(() => { window.__raf = 0; (function c() { window.__raf++; requestAnimationFrame(c); })(); return Engine.stats.frames; });
    await p.click('[data-action="play"]');
    await p.waitForTimeout(1500);
    const f1 = await p.evaluate(() => Engine.stats.frames);
    const raf = await p.evaluate(() => window.__raf), played = await p.evaluate(() => Engine.time);
    if (shots) await p.screenshot({ path: `${shots}/v${version}-composite-${w}x${h}.png` });
    await p.click('[data-action="play"]');
    // The renderer must keep up: a picture for every project frame the browser had time for (it draws only
    // when there is a new frame, not on every display refresh), and the clock must keep real time.
    // (The absolute rate here is bounded by software GL at DPR 2; it is logged, not asserted.)
    if (f1 - f0 < 0.75 * Math.min(raf, 45)) fail(`${tag}: drew ${f1 - f0} pictures, ${raf} browser frames, 45 project frames, with 2 layers`);
    if (played < 1.35) fail(`${tag}: clock advanced ${played.toFixed(2)} s in 1.5 s`);
    if (errors.length) fail(`${tag} errors: ` + errors.join(' | '));
    console.log(`${tag}: overlay ${over} video ${vid} multiply ${mul} opacity ${op} frames/1.5s ${f1 - f0} of ${raf}`);
    await ctx.close();
  }
}


// Keyframes: slider row buttons, auto-key, interpolation in the preview and during playback (v0.6.0+).
if (atLeast(6)) {
  for (const [w, h] of [[1280, 720], [390, 844]]) {
    const { p, ctx, errors } = await page(full, { width: w, height: h });
    const tag = `keys ${w}x${h}`;
    await p.evaluate(async () => {
      const oc = new OffscreenCanvas(320, 180), g = oc.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, 320, 180);
      await Timeline.importFiles([new File([await oc.convertToBlob()], 'white.png', { type: 'image/png' })]);
      Store.select(Store.project.clips[0].id); Engine.setTime(0);
    });
    if (await p.getAttribute('[data-panel="compositing"]', 'data-open') === null) await p.click('#dp-head-compositing');
    const row = '[data-param="opacity"]';
    await p.locator(row).scrollIntoViewIfNeeded();
    const keysOf = () => p.evaluate(() => JSON.stringify((Store.selectedClip().keys.opacity || []).map(k => [+k.t.toFixed(3), +k.v.toFixed(1)])));
    const st = () => p.evaluate(r => { const q = s => document.querySelector(r + ' ' + s); return [q('.sl-key').getAttribute('aria-pressed'), q('.sl-prev').hidden, q('.sl-prev').disabled, q('.sl-next').disabled, q('.sl-val').textContent].join(','); }, row);
    if (await st() !== 'false,true,true,true,100%') fail(`${tag}: initial row ${await st()}`);
    // + at t=0: first key.
    await p.click(`${row} .sl-key`);
    if (await keysOf() !== '[[0,100]]') fail(`${tag}: add key ${await keysOf()}`);
    if (await st() !== 'true,false,true,true,100%') fail(`${tag}: on key ${await st()}`);
    // Move to t=2 and drag the slider to the left end: auto-key.
    await p.evaluate(() => Engine.setTime(2));
    await p.waitForTimeout(50);
    if (!(await st()).startsWith('false,false,false,true')) fail(`${tag}: off key ${await st()}`);
    const sl = p.locator(`${row} .sl-range`), sb = await sl.boundingBox();
    await p.mouse.move(sb.x + sb.width * 0.6, sb.y + sb.height / 2); await p.mouse.down();
    for (let i = 1; i <= 6; i++) await p.mouse.move(sb.x + sb.width * (0.6 - i * 0.12), sb.y + sb.height / 2);
    await p.mouse.up();
    if (await keysOf() !== '[[0,100],[2,0]]') fail(`${tag}: auto-key ${await keysOf()}`);
    await p.click('[data-action="undo"]');
    if (await keysOf() !== '[[0,100]]') fail(`${tag}: one undo removes the auto-key ${await keysOf()}`);
    await p.click('[data-action="redo"]');
    // Between keys: value and preview follow the playhead.
    await p.evaluate(() => Engine.setTime(1));
    await p.waitForTimeout(200);
    const v1 = (await st()).split(',')[4];
    if (v1 !== '50%') fail(`${tag}: value at t=1 ${v1}`);
    const box = await p.locator('#preview-canvas').boundingBox();
    const png = await p.screenshot({ clip: { x: box.x + box.width / 2, y: box.y + box.height / 2, width: 1, height: 1 } });
    const px = await p.evaluate(async b64 => { const u = Uint8Array.from(atob(b64), c => c.charCodeAt(0)); const bm = await createImageBitmap(new Blob([u])); const c = new OffscreenCanvas(1, 1), g = c.getContext('2d'); g.drawImage(bm, 0, 0); return g.getImageData(0, 0, 1, 1).data[0]; }, png.toString('base64'));
    if (Math.abs(px - 128) > 12) fail(`${tag}: preview at 50% opacity ${px}`);
    // Type a value off a key: adds a key there.
    await p.click(`${row} .sl-val`);
    const eo = await p.evaluate(() => { const d = document.getElementById('drawer').getBoundingClientRect(); return [...document.querySelectorAll('#drawer .sl-top *')].filter(e => e.getBoundingClientRect().right > d.right + 0.5).map(e => e.className); });
    if (eo.length) fail(`${tag}: value box row past the edge: ${eo}`);
    await p.fill('.sl-edit', '80'); await p.keyboard.press('Enter');
    if (await keysOf() !== '[[0,100],[1,80],[2,0]]') fail(`${tag}: typed key ${await keysOf()}`);
    // Double-tap the label on a key: that key goes to the default.
    await p.click(`${row} .sl-label`); await p.click(`${row} .sl-label`);
    if (await keysOf() !== '[[0,100],[1,100],[2,0]]') fail(`${tag}: reset key ${await keysOf()}`);
    // ◀ ▶ jump between keys; ◆ removes.
    await p.click(`${row} .sl-prev`);
    if (await p.evaluate(() => Engine.time) !== 0) fail(`${tag}: prev`);
    await p.click(`${row} .sl-next`); await p.click(`${row} .sl-next`);
    if (await p.evaluate(() => Engine.time) !== 2) fail(`${tag}: next twice`);
    await p.click(`${row} .sl-key`);
    if (await keysOf() !== '[[0,100],[1,100]]') fail(`${tag}: remove key ${await keysOf()}`);
    await p.click('[data-action="undo"]');
    // Nothing in the drawer may be scrolled or overflow sideways (narrow drawer in vertical mode).
    const sx = await p.evaluate(() => {
      const o = [];
      for (const e of document.querySelectorAll('#drawer, #drawer *')) if (e.scrollLeft) o.push(`${e.id || e.className} scrolled ${e.scrollLeft}`);
      const d = document.getElementById('drawer').getBoundingClientRect();
      for (const e of document.querySelectorAll('#drawer .sl-top *')) { const r = e.getBoundingClientRect(); if (r.width && r.right > d.right + 0.5) o.push(`${e.className} past the edge`); }
      return o;
    });
    if (sx.length) fail(`${tag}: drawer sideways: ${sx.slice(0, 3).join('; ')}`);
    // Keyframe dots on the selected clip are drawn on the timeline.
    if (shots) await p.screenshot({ path: `${shots}/v${version}-keys-${w}x${h}.png` });
    // Playback: the drawn opacity matches the curve at every frame.
    const bad = await p.evaluate(async () => {
      const c = Store.selectedClip(), errs = [];
      Engine.setTime(0); Engine.unlock(); await Engine.play();
      await new Promise(res => {
        const t0 = performance.now();
        (function f() {
          const L = Engine.layers();
          if (L !== 'wait' && L.length) {
            const t = Engine.time, want = t <= 1 ? 100 : t >= 2 ? 0 : 100 - 100 * (t - 1);
            if (Math.abs(L[0].params.opacity - want) > 0.01) errs.push([t, L[0].params.opacity, want]);
          }
          if (performance.now() - t0 < 2500) requestAnimationFrame(f); else res();
        })();
      });
      Engine.pause();
      return errs.slice(0, 3);
    });
    if (bad.length) fail(`${tag}: playback curve ${JSON.stringify(bad)}`);
    if (errors.length) fail(`${tag} errors: ` + errors.join(' | '));
    console.log(`${tag}: keys ${await keysOf()} preview@50% ${px}`);
    await ctx.close();
  }
}


// Audio: mix of a video's audio and an audio clip, in sync; mutes, detach, fades, tracks (v0.7.0+).
if (atLeast(7)) {
  for (const [w, h] of [[1280, 720], [390, 844]]) {
    const { p, ctx, errors } = await page(full, { width: w, height: h });
    const tag = `audio ${w}x${h}`;
    await p.evaluate(async () => {
      async function rec(sec, video, freq) {
        const ac = new AudioContext(); const o = ac.createOscillator(); o.frequency.value = freq; const d = ac.createMediaStreamDestination(); o.connect(d); o.start();
        let tracks = [...d.stream.getAudioTracks()], raf, c, g;
        if (video) {
          c = document.createElement('canvas'); c.width = 160; c.height = 90; g = c.getContext('2d'); tracks = [...c.captureStream(30).getVideoTracks(), ...tracks];
          const t0 = performance.now(); (function f() { g.fillStyle = `hsl(${(performance.now() - t0) / 5 % 360} 70% 50%)`; g.fillRect(0, 0, 160, 90); raf = requestAnimationFrame(f); })();
        }
        const r = new MediaRecorder(new MediaStream(tracks), { mimeType: video ? 'video/webm;codecs=vp8,opus' : 'audio/webm;codecs=opus' });
        const parts = []; r.ondataavailable = e => parts.push(e.data); r.start(250);
        await new Promise(x => setTimeout(x, sec * 1000)); r.stop(); await new Promise(x => r.onstop = x); cancelAnimationFrame(raf); o.stop(); ac.close();
        return new File(parts, video ? 'tone.webm' : 'music.webm', { type: video ? 'video/webm' : 'audio/webm' });
      }
      await Timeline.importFiles([await rec(4, true, 440), await rec(4, false, 880)]);
      await Media.whenPeaksDone();
      Engine.setTime(0);
    });
    // Play, check that every active element follows the clock, and measure the mix level.
    const measure = ms => p.evaluate(async ms => {
      Engine.unlock();
      const { ctx, master } = Engine.audio;
      const an = ctx.createAnalyser(); an.fftSize = 2048; master.connect(an);
      const buf = new Float32Array(an.fftSize);
      Engine.setTime(0); await Engine.play();
      const t0 = performance.now(); let drift = 0, rms = 0, n = 0; const active = new Set();
      await new Promise(res => (function f() {
        if (performance.now() - t0 > 300) {
          for (const pool of [Engine.pools.video, Engine.pools.audio]) for (const e of pool) {
            if (!e.clipId || e.el.paused) continue;
            const c = Store.project.clips.find(x => x.id === e.clipId);
            if (!c || Engine.time < c.start || Engine.time >= Store.clipEnd(c)) continue;
            active.add(c.trackId);
            drift = Math.max(drift, Math.abs(e.el.currentTime - Engine.sourceTime(c, Engine.time, Media.get(c.mediaId))));
          }
          an.getFloatTimeDomainData(buf); let q = 0; for (const v of buf) q += v * v; rms += Math.sqrt(q / buf.length); n++;
        }
        if (performance.now() - t0 < ms) requestAnimationFrame(f); else res();
      })());
      Engine.pause(); master.disconnect(an);
      return { drift, rms: rms / Math.max(1, n), active: [...active].sort().join(',') };
    }, ms);
    let r = await measure(1500);
    if (r.active !== 'A1,V1') fail(`${tag}: active ${r.active}`);
    if (r.drift > 0.1) fail(`${tag}: drift ${r.drift}`);
    if (!(r.rms > 0.05)) fail(`${tag}: no audio in the mix ${r.rms}`);
    const mixed = r.rms;
    // Track mute on both: silence.
    await p.click('[aria-label="Mute V1"]'); await p.click('[aria-label="Mute A1"]');
    r = await measure(800);
    if (r.rms > 0.002) fail(`${tag}: muted tracks not silent ${r.rms}`);
    await p.click('[data-action="undo"]'); await p.click('[data-action="undo"]');
    // Detach audio from the video (A1 is busy: goes to A2), then the video itself is silent.
    await p.evaluate(() => { const c = Store.project.clips[0], r = Timeline.clientRect(c.id); Store.select(c.id); Timeline.openClipMenu(c, r.x + 10, r.y + 10); });
    await p.click('#clip-menu [data-cm="detach"]');
    const det = await p.evaluate(() => { const c = Store.selectedClip(); return `${c.type}@${c.trackId} video detached ${Store.project.clips[0].audioDetached} panel ${!document.querySelector('[data-panel="audio"]').hidden}`; });
    if (det !== 'audio@A2 video detached true panel true') fail(`${tag}: detach ${det}`);
    if (await p.evaluate(() => Engine.gainAt(Store.project.clips[0], 1)) !== 0) fail(`${tag}: detached video not silent`);
    await p.click('[aria-label="Mute A2"]');        // only the music clip on A1 is audible now
    r = await measure(1500);
    if (r.active !== 'A1,A2,V1') fail(`${tag}: active after detach ${r.active}`);
    if (r.drift > 0.1) fail(`${tag}: drift after detach ${r.drift}`);
    if (!(r.rms > 0.02 && r.rms < mixed - 0.05)) fail(`${tag}: one tone only ${r.rms} (both ${mixed})`);
    await p.click('[data-action="undo"]');
    // Audio panel on the detached clip: volume, fades (typed), clip mute.
    if (await p.getAttribute('[data-panel="audio"]', 'data-open') === null) await p.click('#dp-head-audio');
    for (const [param, v] of [['fadeIn', '1'], ['fadeOut', '9'], ['volume', '50']]) {
      await p.locator(`[data-param="${param}"]`).scrollIntoViewIfNeeded();
      await p.click(`[data-param="${param}"] .sl-val`); await p.fill('.sl-edit', v); await p.keyboard.press('Enter');
    }
    // Values within 0.01 (the field shows 2 decimals; the fade out is then limited to the frame-snapped length).
    const f = await p.evaluate(() => { const c = Store.selectedClip(); return [c.fadeIn, c.fadeOut, c.params.volume, Engine.gainAt(c, 0.5)].map(x => +x.toFixed(2)).join(','); });
    const want = await p.evaluate(() => { const c = Store.selectedClip(); return [1, Store.clipEnd(c) - c.start - 1, 50, 0.25].map(x => +x.toFixed(2)).join(','); });
    if (f !== want) fail(`${tag}: fades ${f} (fade out limited to the clip length minus the fade in)`);
    if (await p.locator('[data-param="fadeIn"] .sl-keys').isVisible()) fail(`${tag}: fades must not have keyframe buttons`);
    await p.click('[data-panel="audio"] .dp-btn:text-is("Mute")');
    if (await p.evaluate(() => Store.selectedClip().mute) !== true) fail(`${tag}: clip mute`);
    // Audio tracks exist only when used: a new audio file at the playhead goes to a new track (A1, A2 busy).
    await p.evaluate(async () => {
      const ac = new AudioContext(), o = ac.createOscillator(), d = ac.createMediaStreamDestination(); o.connect(d); o.start();
      const r = new MediaRecorder(d.stream, { mimeType: 'audio/webm;codecs=opus' }), parts = []; r.ondataavailable = e => parts.push(e.data);
      r.start(250); await new Promise(x => setTimeout(x, 1500)); r.stop(); await new Promise(x => r.onstop = x); o.stop(); ac.close();
      Engine.setTime(1);
      await Timeline.importFiles([new File(parts, 'voice.webm', { type: 'audio/webm' })]);
    });
    const tr = await p.evaluate(() => { const c = Store.project.clips[Store.project.clips.length - 1]; return `${c.trackId}@${c.start} ` + Store.project.tracks.map(t => t.id).join(','); });
    if (tr !== 'A3@1 V1,V2,A1,A2,A3') fail(`${tag}: audio import at the playhead ${tr}`);
    await p.click('[data-action="undo"]');
    const tr2 = await p.evaluate(() => Store.project.tracks.map(t => t.id).join(','));
    if (tr2 !== 'V1,V2,A1,A2') fail(`${tag}: undo import removes the track ${tr2}`);
    // Drag the A1 clip onto the "New" lane that shows during an audio move: A1 empties and is removed,
    // so the clips swap tracks (A1: detached tone, A2: music).
    await p.waitForTimeout(100);
    const music = await p.evaluate(() => Store.project.clips.find(c => c.trackId === 'A1').id);
    const mr = await p.evaluate(id => Timeline.clientRect(id), music);
    const x0 = mr.x + Math.min(mr.w / 2, 60), y0 = mr.y + Math.min(mr.h / 2, 60);
    await p.mouse.move(x0, y0); await p.mouse.down();
    await p.mouse.move(x0 + 3, y0 + 3); await p.mouse.move(x0 + 6, y0 + 6);
    await p.waitForTimeout(100);
    const nl = await p.evaluate(() => { const t = Timeline.tracks.find(x => x.phantom); return t && { id: t.id, r: Timeline.laneRect(t.id) }; });
    if (!nl || nl.id !== 'A3') fail(`${tag}: new-track lane during an audio move ${JSON.stringify(nl)}`);
    if (nl) {
      const horiz = w > h;
      const tx = horiz ? x0 + 6 : nl.r.x + nl.r.w / 2, ty = horiz ? nl.r.y + nl.r.h / 2 : y0 + 6;
      for (let i = 1; i <= 8; i++) await p.mouse.move(x0 + 6 + (tx - x0 - 6) * i / 8, y0 + 6 + (ty - y0 - 6) * i / 8);
    }
    await p.mouse.up();
    await p.waitForTimeout(100);
    const sw = await p.evaluate(m => `${Store.project.clips.find(c => c.id === m).trackId} ` + Store.project.tracks.map(t => t.id).join(',') + ' ' + Timeline.tracks.some(t => t.phantom), music);
    if (sw !== 'A2 V1,V2,A1,A2 false') fail(`${tag}: drop on the new lane ${sw}`);
    if (shots) await p.screenshot({ path: `${shots}/v${version}-audio-${w}x${h}.png` });
    if (errors.length) fail(`${tag} errors: ` + errors.join(' | '));
    console.log(`${tag}: mix rms ${mixed.toFixed(3)}, one tone ${r.rms.toFixed(3)}, drift ${r.drift.toFixed(3)} s, fades ${f}, tracks ${sw}`);
    await ctx.close();
  }
}

// Text clips and transitions: T button, Text panel, fonts, Transition panel, bow-tie, preview (v0.8.0+).
if (atLeast(8)) {
  for (const [w, h] of [[1280, 720], [390, 844]]) {
    const { p, ctx, errors } = await page(full, { width: w, height: h });
    const tag = `text+transitions ${w}x${h}`;
    async function pixel(fx, fy) {
      const box = await p.locator('#preview-canvas').boundingBox();
      const png = await p.screenshot({ clip: { x: box.x + box.width * fx - 1, y: box.y + box.height * fy - 1, width: 3, height: 3 } });
      return p.evaluate(async b => {
        const u = Uint8Array.from(atob(b), c => c.charCodeAt(0));
        const bm = await createImageBitmap(new Blob([u], { type: 'image/png' }));
        const c = new OffscreenCanvas(bm.width, bm.height), g = c.getContext('2d'); g.drawImage(bm, 0, 0);
        return [...g.getImageData(1, 1, 1, 1).data.slice(0, 3)];
      }, png.toString('base64'));
    }
    const near = (a, b, tol = 6) => a.every((v, i) => Math.abs(v - b[i]) <= tol);
    const text = () => p.evaluate(() => { const c = Store.selectedClip(); return c && c.text && { ...c.text, type: c.type, track: c.trackId }; });
    // T button: a text clip on V2 at the playhead, selected, Text panel open.
    // Add menu: the + above the track headers opens it (the only +, v1.1); Escape and a tap outside close it.
    if (await p.locator('#tl-plus').count()) fail(`${tag}: the + at the end of V1 is still there`);
    await p.click('#tl-here');
    if (await p.isHidden('#tl-menu')) fail(`${tag}: + does not open the menu`);
    await p.keyboard.press('Escape');
    if (!(await p.isHidden('#tl-menu'))) fail(`${tag}: Escape does not close the menu`);
    await p.click('#tl-here');
    const hb = await p.locator('#tl-here').boundingBox(), mb = await p.locator('#tl-menu').boundingBox();
    if (hb.width < 30 || hb.height < 18) fail(`${tag}: header + too small ${JSON.stringify(hb)}`);
    if (!mb || mb.width < 100) fail(`${tag}: menu ${JSON.stringify(mb)}`);
    await p.mouse.click(5, 5);
    if (!(await p.isHidden('#tl-menu'))) fail(`${tag}: tap outside does not close the menu`);
    // Media asks for video and images only (Android's photo picker, v1.8.4); Files for all three kinds (v1.8.5).
    if (+version.split('.')[0] > 1 || (+version.split('.')[0] === 1 && (+version.split('.')[1] > 8 || (+version.split('.')[1] === 8 && +version.split('.')[2] >= 5)))) {
      const acc = {};
      for (const k of ['media', 'files']) {
        const fc = p.waitForEvent('filechooser');
        await p.click('#tl-here'); await p.click(`#tl-menu [data-add="${k}"]`);
        const ch = await fc; acc[k] = await p.getAttribute('#file-input', 'accept');
        if (k === 'files') {
          // A 1 s WAV and a PNG picked together from Files: the audio on A1, the image on V1 or V2; undone after.
          const n = 8000, wav = Buffer.alloc(44 + n * 2);
          wav.write('RIFF', 0); wav.writeUInt32LE(36 + n * 2, 4); wav.write('WAVEfmt ', 8); wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
          wav.writeUInt32LE(8000, 24); wav.writeUInt32LE(16000, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(n * 2, 40);
          for (let i = 0; i < n; i++) wav.writeInt16LE(Math.round(3000 * Math.sin(i / 5)), 44 + i * 2);
          const png = await p.evaluate(async () => { const c = new OffscreenCanvas(32, 32), g = c.getContext('2d'); g.fillStyle = '#f0f'; g.fillRect(0, 0, 32, 32);
            const u = new Uint8Array(await (await c.convertToBlob()).arrayBuffer()); let b = ''; for (const x of u) b += String.fromCharCode(x); return btoa(b); });
          const n0 = await p.evaluate(() => Store.project.clips.length);
          await ch.setFiles([{ name: 'tone.wav', mimeType: 'audio/wav', buffer: wav }, { name: 'p.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') }]);
          await p.waitForFunction(n0 => Store.project.clips.length === n0 + 2, n0, { timeout: 10000 }).catch(() => {});
          acc.imported = await p.evaluate(n0 => Store.project.clips.slice(n0).map(c => c.type + ' ' + (c.type === 'audio' ? c.trackId : 'video track')).sort().join(', '), n0);
          await p.evaluate(() => Store.undo());
        }
      }
      if (acc.media !== 'video/*,image/*' || acc.files !== 'video/*,image/*,audio/*' || acc.imported !== 'audio A1, image video track') fail(`${tag}: file chooser types ${JSON.stringify(acc)}`);
      else console.log(`${tag}: + menu file types: Media ${acc.media}, Files ${acc.files} (imports ${acc.imported})`);
    }
    // + above the headers, Text: a text clip at the playhead on V2.
    await p.click('#tl-here'); await p.click('#tl-menu [data-add="text"]');
    let t = await text();
    if (!t || t.type !== 'text' || t.track !== 'V2' || t.font !== 'Montserrat') fail(`${tag}: add text ${JSON.stringify(t)}`);
    await p.evaluate(() => Store.select(Store.project.clips[0].id));
    // Panels start closed for a newly selected clip; Project, File and App hide while a clip is selected.
    if (await p.getAttribute('[data-panel="text"]', 'data-open') !== null) fail(`${tag}: Text panel open for a new selection`);
    for (const id of ['project', 'file', 'app']) if (!(await p.isHidden(`[data-panel="${id}"]`))) fail(`${tag}: ${id} shown with a clip selected`);
    await p.click('#dp-head-text');
    if (await p.getAttribute('[data-panel="text"]', 'data-open') === null) fail(`${tag}: Text panel does not open`);
    // Typing is one undo step.
    await p.locator('.dp-textarea').fill('Hi there');
    await p.evaluate(() => document.activeElement.blur());
    t = await text();
    if (t.content !== 'Hi there') fail(`${tag}: text content ${t.content}`);
    await p.evaluate(() => Store.undo());
    if ((await text()).content !== 'Title') fail(`${tag}: undo text`);
    await p.evaluate(() => Store.redo());
    await p.selectOption('[aria-label="Font"]', 'Oswald');
    await p.locator('[data-panel="text"] .dp-btn', { hasText: 'Shadow' }).click();
    t = await text();
    if (t.font !== 'Oswald' || !t.shadow) fail(`${tag}: font/shadow ${JSON.stringify(t)}`);
    // Background box only (a space): the preview shows the box color at 60 %.
    await p.locator('.dp-textarea').fill(' ');
    await p.evaluate(() => document.activeElement.blur());
    await p.locator('[data-panel="text"] .dp-btn', { hasText: 'Background box' }).click();
    await p.fill('input[aria-label="Box color"]', '#ff0000');
    await p.evaluate(() => Engine.setTime(1));
    await p.waitForTimeout(300);
    const boxPx = await pixel(0.5, 0.5);
    if (!near(boxPx, [153, 0, 0])) fail(`${tag}: text box pixel ${boxPx}`);
    // Load a font file (the embedded Nunito bytes stand in for a user file).
    const fontB64 = await p.evaluate(async () => {
      const rule = [...document.styleSheets[0].cssRules].find(r => r instanceof CSSFontFaceRule && /Nunito/.test(r.style.fontFamily));
      const url = /url\("?([^")]+)"?\)/.exec(rule.style.getPropertyValue('src'))[1];
      return url.split(',')[1];
    });
    const chooser = p.waitForEvent('filechooser');
    await p.locator('.dp-btn', { hasText: 'Load font' }).click();
    await (await chooser).setFiles({ name: 'My Font.woff2', mimeType: 'font/woff2', buffer: Buffer.from(fontB64, 'base64') });
    await p.waitForFunction(() => Store.project.fonts.length === 1, null, { timeout: 5000 }).catch(() => {});
    const lf = await p.evaluate(() => ({ fonts: Store.project.fonts, font: Store.selectedClip().text.font,
      shown: document.querySelector('[aria-label="Font"]').selectedOptions[0]?.textContent }));
    if (lf.fonts.length !== 1 || lf.font !== lf.fonts[0].family || lf.shown !== 'My Font') fail(`${tag}: load font ${JSON.stringify(lf)}`);
    if (shots) await p.screenshot({ path: `${shots}/v${version}-text-${w}x${h}.png` });

    // Transitions between two images on V1 (images have unlimited handles).
    await p.evaluate(async () => {
      Store.reset(); Media.clear(); Engine.setTime(0);
      const png = async col => { const c = new OffscreenCanvas(320, 180), g = c.getContext('2d'); g.fillStyle = col; g.fillRect(0, 0, 320, 180); return new File([await c.convertToBlob()], col.slice(1) + '.png', { type: 'image/png' }); };
      await Timeline.importFiles([await png('#ff0000'), await png('#0000ff')]);
      Engine.setTime(2.5);
    });
    await p.waitForTimeout(200);
    const r0 = await p.evaluate(() => Timeline.clientRect(Store.project.clips[0].id));
    await p.mouse.click(r0.x + r0.w * 0.3, r0.y + r0.h / 2);
    await p.waitForTimeout(100);
    if (await p.isHidden('[data-panel="transition"]')) fail(`${tag}: Transition panel hidden for a V1 clip`);
    if (await p.getAttribute('[data-panel="transition"]', 'data-open') === null) await p.click('#dp-head-transition');
    await p.locator('[data-panel="transition"] .dp-btn', { hasText: 'Add at end' }).click();
    const tr = await p.evaluate(() => ({ list: Store.project.transitions, sel: Store.project.selection }));
    if (tr.list.length !== 1 || tr.list[0].duration !== 0.5 || tr.sel.kind !== 'transition') fail(`${tag}: add transition ${JSON.stringify(tr)}`);
    if (await p.getAttribute('[data-panel="transition"]', 'data-open') !== null) fail(`${tag}: Transition panel open for a new selection`);
    await p.click('#dp-head-transition');
    await p.selectOption('[aria-label="Transition type"]', 'wipeR');
    await p.click('[data-panel="transition"] .sl-val');
    await p.keyboard.type('1'); await p.keyboard.press('Enter');
    const d = await p.evaluate(() => Store.project.transitions[0]);
    if (d.type !== 'wipeR' || d.duration !== 1) fail(`${tag}: type/duration ${JSON.stringify(d)}`);
    await p.evaluate(() => Engine.setTime(5));
    await p.waitForTimeout(300);
    const L = await pixel(0.25, 0.5), Rr = await pixel(0.75, 0.5);
    if (!near(L, [0, 0, 255]) || !near(Rr, [255, 0, 0])) fail(`${tag}: wipe right at the cut ${L} ${Rr}`);
    if (shots) await p.screenshot({ path: `${shots}/v${version}-transition-${w}x${h}.png` });
    // + above the headers, Media: an image at the playhead on V2.
    {
      await p.evaluate(() => Engine.setTime(2));
      const chooser = p.waitForEvent('filechooser');
      await p.click('#tl-here'); await p.click('#tl-menu [data-add="media"]');
      const png = await p.evaluate(async () => { const c = new OffscreenCanvas(32, 32), g = c.getContext('2d'); g.fillStyle = '#0f0'; g.fillRect(0, 0, 32, 32);
        const u = new Uint8Array(await (await c.convertToBlob()).arrayBuffer()); let b = ''; for (const x of u) b += String.fromCharCode(x); return btoa(b); });
      await (await chooser).setFiles({ name: 'g.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') });
      await p.waitForFunction(() => Store.project.clips.length === 3, null, { timeout: 5000 }).catch(() => {});
      const c = await p.evaluate(() => { const c = Store.project.clips[2]; return c && { track: c.trackId, start: c.start }; });
      if (!c || c.track !== 'V2' || c.start !== 2) fail(`${tag}: media at the playhead ${JSON.stringify(c)}`);
      await p.evaluate(() => { Store.undo(); Engine.setTime(5); });
    }
    // Tap the bow-tie selects the transition; Delete transition removes it; undo brings it back.
    await p.keyboard.press('Escape');
    const bt = await p.evaluate(id => Timeline.transitionPoint(id), d.id);
    await p.mouse.click(bt.x, bt.y);
    await p.waitForTimeout(100);
    const sel = await p.evaluate(() => Store.project.selection);
    if (!sel || sel.kind !== 'transition') fail(`${tag}: bow-tie tap ${JSON.stringify(sel)}`);
    if (await p.getAttribute('[data-panel="transition"]', 'data-open') === null) await p.click('#dp-head-transition');
    await p.locator('.dp-btn', { hasText: 'Delete transition' }).click();
    if (await p.evaluate(() => Store.project.transitions.length) !== 0) fail(`${tag}: delete transition`);
    await p.click('[data-action="undo"]');
    if (await p.evaluate(() => Store.project.transitions.length) !== 1) fail(`${tag}: undo delete`);

    // A crossfade between two parts of a video: both elements decode during the transition; playback runs through it.
    if (w === 1280) {
      const b64 = await makeWebm(p, 3);
      const v = await p.evaluate(async b64 => {
        Store.reset(); Media.clear(); Engine.setTime(0);
        const u = Uint8Array.from(atob(b64), c => c.charCodeAt(0));
        await Timeline.importFiles([new File([u], 'v.webm', { type: 'video/webm' })]);
        const c = Store.project.clips[0];
        Store.select(c.id);
        Engine.setTime(1.5); Timeline.actions.split();
        Store.select(c.id);
        const r = Timeline.actions.addTransition('end');
        Engine.setTime(1.5);
        await new Promise(res => setTimeout(res, 800));
        const ls = Engine.layers();
        const ids = Engine.pools.video.filter(e => e.clipId).map(e => e.clipId).sort();
        return { r, ls: ls === 'wait' ? 'wait' : ls.map(l => !!l.trans), ids, clips: Store.project.clips.map(c => c.id).sort() };
      }, b64);
      if (v.r.duration !== 0.5 || JSON.stringify(v.ls) !== '[true]' || JSON.stringify(v.ids) !== JSON.stringify(v.clips)) fail(`${tag}: video transition ${JSON.stringify(v)}`);
      await p.evaluate(() => Engine.setTime(0.8));
      const f0 = await p.evaluate(() => Engine.stats.frames);
      await p.click('[data-action="play"]');
      await p.waitForTimeout(1500);
      const s = await p.evaluate(() => ({ t: Engine.time, playing: Engine.playing, frames: Engine.stats.frames }));
      await p.click('[data-action="play"]');
      if (!(s.t > 2) || s.frames - f0 < 15) fail(`${tag}: playback through the transition ${JSON.stringify(s)} from ${f0}`);
      console.log(`${tag}: video crossfade ok, ${s.frames - f0} frames over 1.5 s`);
    }
    if (errors.length) fail(`${tag} errors: ` + errors.join(' | '));
    console.log(`${tag}: box ${boxPx}, wipe ${L}/${Rr}, font ${lf.shown}`);
    await ctx.close();
  }
}

// Export (v0.9.0+): frame-accurate MP4 with synced audio, rotation, slow path, image/text/transition, dialog.
if (atLeast(9)) {
  const media = readFileSync(resolve('tools/testmedia.js'), 'utf8');
  {
    const { p, ctx, errors } = await page(full, { width: 1280, height: 800 });
    await p.addScriptTag({ content: media });
    // 1. A trimmed H.264 clip: every output frame is the right source frame; audio bursts on time.
    const r = await p.evaluate(async () => {
      const file = await __gen({});
      await Timeline.importFiles([file]); await Media.whenPeaksDone();
      const c = Store.project.clips[0], m = Media.get(c.mediaId);
      Object.assign(Store.project.settings, { width: 640, height: 360 });
      c.inPoint = 0.5; Store.commit('trim');
      const res = await Export.run({ cancelled: false, progress() {} }, { bitrate: 4e6 });
      const out = await __analyze(res.blob);
      return { peaks: !!m.peaks, n: out.frames.length, codes: out.frames.map(f => f.code), ts: out.frames.map(f => f.ts), bursts: out.bursts, bursts2: out.bursts2, audio: out.audio, head: [...new Uint8Array(await res.blob.slice(0, 64).arrayBuffer())].map(x => String.fromCharCode(x)).join('') };
    });
    const codesOk = r.n === 75 && r.codes.every((c, i) => c === i + 15) && r.ts.every((t, i) => Math.abs(t - i / 30) < 1e-4);
    const syncOk = r.bursts.length === 3 && r.bursts.every((b, i) => Math.abs(b - i) < 0.002) && r.bursts2.length === 3 && r.bursts2.every((b, i) => Math.abs(b - r.bursts[i]) < 0.0002);
    if (!codesOk) fail(`export frames ${r.n} ${r.codes.join(',')}`);
    if (!syncOk) fail(`export audio sync ${JSON.stringify(r.bursts)} ${JSON.stringify(r.bursts2)}`);
    if (!r.peaks) fail('streamed waveform for MP4 missing');
    // v0.10.0+: AAC (in-app encoder here: this browser has no AAC AudioEncoder) with its priming in the edit list.
    if (atLeast(10) && !(r.audio && r.audio.codec === 'mp4a.40.2' && r.audio.mediaTime === 1024)) fail('export audio is not AAC with priming ' + JSON.stringify(r.audio));
    if (!/ftyp[\s\S]*moov/.test(r.head)) fail('export is not fast start: ' + r.head);
    console.log(`export: ${r.n} frames exact, audio ${r.audio && r.audio.codec} bursts ${r.bursts.map(b => b.toFixed(4)).join('/')}`);

    // 2. Rotation (MP4 matrix 90°): the export shows the video upright (portrait in the 16:9 frame).
    const rot = await p.evaluate(async () => {
      Store.reset(); Media.clear(); Engine.setTime(0);
      const file = await __gen({ rot: 90, audio: false, secs: 1 });
      await Timeline.importFiles([file]);
      Object.assign(Store.project.settings, { width: 640, height: 360 }); Store.commit('x');
      const res = await Export.run({ cancelled: false, progress() {} }, { bitrate: 4e6 });
      const m = Media.all()[0], d = await Mp4.demux(res.blob), v = d.video;
      const cv = new OffscreenCanvas(640, 360), g = cv.getContext('2d');
      let got = 0;
      const dec = new VideoDecoder({ output: f => { if (!got++) g.drawImage(f, 0, 0); f.close(); }, error: () => {} });
      dec.configure({ codec: v.codec, codedWidth: v.width, codedHeight: v.height, description: v.description });
      dec.decode(new EncodedVideoChunk({ type: 'key', timestamp: 0, data: new Uint8Array(await res.blob.slice(v.offset[0], v.offset[0] + v.size[0]).arrayBuffer()) }));
      await dec.flush();
      const px = (x, y) => [...g.getImageData(x, y, 1, 1).data].slice(0, 3);
      return { mw: m.width, mh: m.height, red: px(238, 36), gray: px(238, 300), bar: px(100, 180) };
    });
    if (!(rot.mw === 360 && rot.mh === 640 && rot.red[0] > 200 && rot.red[1] < 60 && Math.abs(rot.gray[0] - 128) < 20 && rot.bar[0] < 20)) fail('export rotation ' + JSON.stringify(rot));
    else console.log('export: rotated video upright');

    // 3. WebM (slow path), transition with audio crossfade, text and image.
    const mix = await p.evaluate(async () => {
      Store.reset(); Media.clear(); Engine.setTime(0);
      const c = document.createElement('canvas'); c.width = 320; c.height = 180; const g = c.getContext('2d');
      const ac = new AudioContext(); const osc = ac.createOscillator(); const gn = ac.createGain(); gn.gain.value = 0.5; const dst = ac.createMediaStreamDestination();
      osc.frequency.value = 440; osc.connect(gn).connect(dst); osc.start();
      const rec = new MediaRecorder(new MediaStream([...c.captureStream(30).getVideoTracks(), ...dst.stream.getAudioTracks()]), { mimeType: 'video/webm;codecs=vp8,opus' });
      const parts = []; rec.ondataavailable = e => parts.push(e.data);
      let raf; const draw = () => { g.fillStyle = '#c03030'; g.fillRect(0, 0, 320, 180); raf = requestAnimationFrame(draw); };
      draw(); rec.start(250); await new Promise(r => setTimeout(r, 3000)); rec.stop(); await new Promise(r => rec.onstop = r); cancelAnimationFrame(raf); osc.stop(); ac.close();
      const webm = new File(parts, 'tone.webm', { type: 'video/webm' });
      const mp4 = await __gen({ secs: 3 });
      const ic = new OffscreenCanvas(64, 36); const ig = ic.getContext('2d'); ig.fillStyle = '#0000ff'; ig.fillRect(0, 0, 64, 36);
      const png = new File([await ic.convertToBlob()], 'blue.png', { type: 'image/png' });
      await Timeline.importFiles([webm, mp4]); await Media.whenPeaksDone();
      const P = Store.project; Object.assign(P.settings, { width: 640, height: 360 });
      const [cw, cm] = P.clips;
      cw.outPoint = 2; cm.start = 2; cm.inPoint = 0.5; cm.outPoint = 2.5; Store.commit('layout');
      Timeline.ops.addTransition(P, cw.id, 'end'); Store.commit('tr');
      const t = Store.makeClip({ type: 'text', trackId: 'V2', start: 0.5, inPoint: 0, outPoint: 1 }); t.text.color = '#00ff00'; Store.addClip(t); Store.commit('text');
      Engine.setTime(3); await Timeline.importFiles([png], 'here');
      const ci = Store.project.clips.find(x => x.type === 'image'); ci.outPoint = ci.inPoint + 0.5; Store.commit('img');
      const res = await Export.run({ cancelled: false, progress() {} }, { bitrate: 4e6 });
      const d = await Mp4.demux(res.blob), v = d.video;
      const cv = new OffscreenCanvas(640, 360), q = cv.getContext('2d', { willReadFrequently: true });
      const info = [];
      const dec = new VideoDecoder({ output: f => { q.drawImage(f, 0, 0);
        const img = q.getImageData(0, 0, 640, 360).data; let green = 0; for (let i = 0; i < img.length; i += 4) if (img[i] < 60 && img[i + 1] > 200 && img[i + 2] < 60) green++;
        info.push({ ts: f.timestamp, px: [...q.getImageData(330, 20, 1, 1).data].slice(0, 3), green }); f.close(); }, error: () => {} });
      dec.configure({ codec: v.codec, codedWidth: v.width, codedHeight: v.height, description: v.description });
      for (let i = 0; i < v.n; i++) dec.decode(new EncodedVideoChunk({ type: v.key[i] ? 'key' : 'delta', timestamp: Math.round(Mp4.pts(v, i) * 1e6), data: new Uint8Array(await res.blob.slice(v.offset[i], v.offset[i] + v.size[i]).arrayBuffer()) }));
      await dec.flush();
      info.sort((a, b) => a.ts - b.ts);
      const buf = await new OfflineAudioContext(2, 1, 48000).decodeAudioData(await res.blob.arrayBuffer());
      const x = buf.getChannelData(0), rms = (a, b) => { let s = 0, n = 0; for (let i = Math.round(a * 48000); i < Math.round(b * 48000); i++) { s += x[i] * x[i]; n++; } return Math.sqrt(s / n); };
      let burst = null; for (let i = Math.round(2.3 * 48000); i < x.length; i++) if (Math.abs(x[i]) > 0.3) { burst = i / 48000; break; }
      return { n: v.n, notice: document.getElementById('notice').textContent, f: [15, 60, 75, 95].map(n => info[n]), rms: [rms(0.9, 1.4), rms(1.95, 2.05), rms(2.3, 2.9)], burst };
    });
    const [f15, f60, f75, f95] = mix.f, near = (a, b, d = 12) => a.every((x, i) => Math.abs(x - b[i]) <= d);
    const mixOk = mix.n === 120 && /Slow export for tone\.webm/.test(mix.notice) && f15.green > 2000 && near(f15.px, [192, 48, 45], 20)
      && near(f60.px, [223, 151, 149], 20) && f60.green === 0 && near(f75.px, [255, 255, 255]) && near(f95.px, [0, 0, 255])
      && mix.rms[0] > 0.3 && mix.rms[1] > 0.18 && mix.rms[1] < mix.rms[0] && mix.rms[2] < 0.01 && Math.abs(mix.burst - 3) < 0.002;
    if (!mixOk) fail('export mix ' + JSON.stringify(mix));
    else console.log(`export: slow path, transition (${f60.px}), text, image, audio crossfade (rms ${mix.rms.map(x => x.toFixed(3)).join('/')}) ok`);
    if (errors.length) fail('export errors: ' + errors.join(' | '));
    await ctx.close();
  }
  // 5. A long project (v0.10.0+): audio crosses the 60 s render segments; clicks stay on time; min build
  //    (the AAC Worker is made from the minified source).
  if (atLeast(10)) {
    const { p, ctx, errors } = await page(min, { width: 1280, height: 800 });
    const r = await p.evaluate(async () => {
      const R = 44100, secs = 70, n = R * secs, bursts = [5, 59.99, 60.013, 60.5, 66.25];
      const data = new Int16Array(n * 2);
      for (const b of bursts) { const s0 = Math.round(b * R); for (let i = 0; i < 220; i++) { const v = Math.round(26000 * Math.sin(2 * Math.PI * 2000 * i / R)); data[2 * (s0 + i)] = v; data[2 * (s0 + i) + 1] = v; } }
      const h = new DataView(new ArrayBuffer(44)); const w = (o, s) => { for (let i = 0; i < 4; i++) h.setUint8(o + i, s.charCodeAt(i)); };
      w(0, 'RIFF'); h.setUint32(4, 36 + data.byteLength, true); w(8, 'WAVE'); w(12, 'fmt '); h.setUint32(16, 16, true); h.setUint16(20, 1, true); h.setUint16(22, 2, true);
      h.setUint32(24, R, true); h.setUint32(28, R * 4, true); h.setUint16(32, 4, true); h.setUint16(34, 16, true); w(36, 'data'); h.setUint32(40, data.byteLength, true);
      const wav = new File([h.buffer, data.buffer], 'clicks.wav', { type: 'audio/wav' });
      const ic = new OffscreenCanvas(64, 36); const ig = ic.getContext('2d'); ig.fillStyle = '#336699'; ig.fillRect(0, 0, 64, 36);
      await Timeline.importFiles([new File([await ic.convertToBlob()], 'bg.png', { type: 'image/png' })]);
      Engine.setTime(0);
      await Timeline.importFiles([wav]); await Media.whenPeaksDone();
      const P = Store.project; Object.assign(P.settings, { width: 320, height: 180 });
      const img = P.clips.find(c => c.type === 'image'); img.outPoint = img.inPoint + 68;
      const au = P.clips.find(c => c.type === 'audio'); au.start = 1; au.inPoint = 0; au.outPoint = 67;
      Store.commit('x');
      const res = await Export.run({ cancelled: false, progress() {} }, { bitrate: 1e6 });
      const d = await Mp4.demux(res.blob);
      const buf = await new OfflineAudioContext(2, 1, 48000).decodeAudioData(await res.blob.arrayBuffer());
      const x = buf.getChannelData(0), found = []; let last = -1e9;
      for (let i = 0; i < x.length; i++) if (Math.abs(x[i]) > 0.3) { if (i - last > 480) found.push(i / 48000); last = i; }
      return { vdur: d.video.n / 30, adur: buf.duration, found, expected: bursts.map(b => b + 1) };
    });
    const ok = r.vdur === 68 && Math.abs(r.adur - 68) < 1e-6 && r.found.length === r.expected.length && r.found.every((t, i) => Math.abs(t - r.expected[i]) < 0.001);
    if (!ok) fail('long export ' + JSON.stringify(r));
    else console.log(`long export (min build): 68 s, clicks ${r.found.map(t => t.toFixed(4)).join('/')}`);
    if (errors.length) fail('long export errors: ' + errors.join(' | '));
    await ctx.close();
  }
  // 4. The dialog, in both layouts: File > Export… > Export downloads the MP4; Cancel stops.
  for (const [w, h] of [[1280, 720], [390, 844]]) {
    const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: 2, acceptDownloads: true });
    await ctx.addInitScript(() => { delete window.showSaveFilePicker; });
    const p = await ctx.newPage();
    const errors = [];
    p.on('pageerror', e => errors.push(e.message));
    await p.goto(full); await p.waitForTimeout(300);
    await p.addScriptTag({ content: media });
    await p.evaluate(async () => {
      const f = await __gen({ secs: 2 });
      await Timeline.importFiles([f]); await Media.whenPeaksDone();
      Store.select(null);
    });
    const tag = `export dialog ${w}x${h}`;
    const head = p.locator('#drawer .dp-head', { hasText: 'File' });
    await head.scrollIntoViewIfNeeded();
    if (await head.getAttribute('aria-expanded') !== 'true') await head.click();
    await p.locator('[data-act="export"]').click();
    await p.selectOption('#ex-quality', 'low');
    const dl = p.waitForEvent('download', { timeout: 120000 });
    await p.locator('#job [data-job="export"]').click();
    const d = await dl;
    const path = await d.path();
    const bytes = readFileSync(path);
    const done = await p.locator('#job .job-body').innerText();
    if (d.suggestedFilename() !== 'untitled.mp4' || bytes.toString('latin1', 4, 8) !== 'ftyp' || !/Done in/.test(done)) fail(`${tag}: ${d.suggestedFilename()} ${bytes.length} ${done}`);
    await p.locator('#job [data-job="close"]').click();
    // Cancel: a longer project at 1080p, cancelled after it starts.
    await p.evaluate(async () => { const c = Store.project.clips[0]; for (let i = 0; i < 4; i++) { Store.select(c.id); Timeline.actions.duplicate(); } Store.select(null); });
    if (await head.getAttribute('aria-expanded') !== 'true') await head.click();
    await p.locator('[data-act="export"]').click();
    await p.locator('#job [data-job="export"]').click();
    await p.waitForFunction(() => /frame \d+/.test(document.querySelector('#job .job-what').textContent));
    if (shots) await p.screenshot({ path: `${shots}/v${version}-export-progress-${w}x${h}.png` });
    await p.locator('#job [data-job="cancel"]').click();
    await p.waitForFunction(() => /cancelled/.test(document.querySelector('#job .job-body').textContent), null, { timeout: 30000 });
    await p.locator('#job [data-job="close"]').click();
    if (await p.evaluate(() => !document.getElementById('job').hidden)) fail(`${tag}: dialog did not close`);
    if (shots) await p.screenshot({ path: `${shots}/v${version}-export-${w}x${h}.png` });
    if (errors.length) fail(`${tag} errors: ` + errors.join(' | '));
    console.log(`${tag}: downloaded ${bytes.length} bytes, cancel ok`);
    await ctx.close();
  }
}

// Speed and reverse (v0.11.0+): reversed copy and export, time stretch with and without Keep pitch, UI.
if (atLeast(11)) {
  const media = readFileSync(resolve('tools/testmedia.js'), 'utf8');
  {
    const { p, ctx, errors } = await page(full, { width: 1280, height: 800 });
    await p.addScriptTag({ content: media });
    const r = await p.evaluate(async () => {
      const out = {}, job = { cancelled: false, progress() {} };
      // 1. Reversed copy: frames in reverse order, keyframe every 15 frames, audio reversed (t -> D - t).
      await Timeline.importFiles([await __gen({ secs: 3, bursts: [0.7, 1.2] })]); await Media.whenPeaksDone();
      const m = Media.all()[0];
      const blob = await Reverse.build(m, job);
      const a = await __analyze(blob), d = await Mp4.demux(blob);
      out.rev = { codes: a.frames.map(f => f.code).join(), keys: [...d.video.key].map((k, i) => k ? i : -1).filter(i => i >= 0).join(), bursts: a.bursts, D: m.duration, codec: a.audio && a.audio.codec };
      const rm = await Media.addDerived(m, 'reversed', blob, 'code (reversed).mp4');
      // 2. Export of a trimmed reversed clip (source 0.5..2.5 backwards).
      const c = Store.project.clips[0];
      Object.assign(Store.project.settings, { width: 640, height: 360 });
      c.inPoint = 0.5; c.outPoint = 2.5; c.reversed = true; Store.commit('rev');
      const e = await __analyze((await Export.run(job, { bitrate: 4e6 })).blob);
      out.exp = { codes: e.frames.map(f => f.code).join(), bursts: e.bursts };
      Engine.setTime(1); await new Promise(r => setTimeout(r, 300));
      out.preview = Engine.pools.video.some(x => x.url === rm.url);
      // 3. Speed 2x: every second frame, bursts at half the time.
      c.reversed = false; c.inPoint = 0; c.outPoint = 3; Timeline.ops.setSpeed(Store.project, c.id, 2); Store.commit('sp');
      const s = await __analyze((await Export.run(job, { bitrate: 4e6 })).blob);
      out.speed = { codes: s.frames.map(f => f.code).join(), bursts: s.bursts };
      // 4. Audio clip (WAV: 440 Hz tone, noise hits at 1, 2, 3 s) at 2x and 0.5x: Keep pitch on and off.
      Store.reset(); Media.clear(); Engine.setTime(0);
      const R = 48000, L = 4 * R, pcm = new Int16Array(L);
      let seed = 1; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5;
      for (let i = 0; i < L; i++) pcm[i] = Math.round(0.25 * Math.sin(2 * Math.PI * 440 * i / R) * 32767);
      for (const t of [1, 2, 3]) for (let i = 0; i < 2400; i++) pcm[t * R + i] = Math.max(-32767, Math.min(32767, pcm[t * R + i] + Math.round(rnd() * 1.6 * Math.exp(-i / 500) * 32767)));
      const h = new DataView(new ArrayBuffer(44)), W = (o, x) => [...x].forEach((ch, i) => h.setUint8(o + i, ch.charCodeAt(0)));
      W(0, 'RIFF'); h.setUint32(4, 36 + L * 2, true); W(8, 'WAVE'); W(12, 'fmt '); h.setUint32(16, 16, true); h.setUint16(20, 1, true); h.setUint16(22, 1, true);
      h.setUint32(24, R, true); h.setUint32(28, R * 2, true); h.setUint16(32, 2, true); h.setUint16(34, 16, true); W(36, 'data'); h.setUint32(40, L * 2, true);
      await Timeline.importFiles([new File([h.buffer, pcm.buffer], 'tone.wav', { type: 'audio/wav' })]); await Media.whenPeaksDone();
      const ac = Store.project.clips[0];
      out.audio = {};
      for (const [sp, kp] of [[2, true], [2, false], [0.5, true]]) {
        Timeline.ops.setSpeed(Store.project, ac.id, sp); ac.keepPitch = kp; Store.commit('s');
        const buf = await new OfflineAudioContext(1, 1, R).decodeAudioData(await (await Export.run(job, { bitrate: 2e6 })).blob.arrayBuffer());
        const x = buf.getChannelData(0), hits = []; let last = -1e9;
        for (let i = 0; i < x.length; i++) if (Math.abs(x[i]) > 0.35) { if (i - last > 9600) hits.push(+(i / R).toFixed(3)); last = i; }
        const a0 = Math.round(0.2 / sp * R), n = Math.round(0.6 / sp * R); let zc = 0;   // between the hits
        for (let i = a0 + 1; i < a0 + n; i++) if (x[i - 1] < 0 && x[i] >= 0) zc++;
        out.audio[sp + (kp ? ' keep' : ' resample')] = { dur: +buf.duration.toFixed(3), hits, hz: Math.round(zc / (0.6 / sp)) };
      }
      return out;
    });
    const seq = (a, b, step = 1) => { const o = []; for (let i = a; step > 0 ? i <= b : i >= b; i += step) o.push(i); return o.join(); };
    if (r.rev.codes !== seq(89, 0, -1) || r.rev.keys !== '0,15,30,45,60,75' || r.rev.codec !== 'mp4a.40.2') fail('reverse copy ' + JSON.stringify(r.rev));
    const revB = [r.rev.D - 1.21, r.rev.D - 0.71];
    if (!(r.rev.bursts.length === 2 && r.rev.bursts.every((b, i) => Math.abs(b - revB[i]) < 0.003))) fail('reverse copy audio ' + JSON.stringify(r.rev.bursts) + ' want ' + revB);
    if (r.exp.codes !== seq(74, 15, -1) || !(r.exp.bursts.length === 2 && Math.abs(r.exp.bursts[0] - 1.29) < 0.003 && Math.abs(r.exp.bursts[1] - 1.79) < 0.003)) fail('reversed clip export ' + JSON.stringify(r.exp));
    if (!r.preview) fail('preview does not play the reversed copy');
    if (r.speed.codes !== seq(0, 88, 2) || !(Math.abs(r.speed.bursts[0] - 0.35) < 0.003 && Math.abs(r.speed.bursts[1] - 0.6) < 0.003)) fail('2x export ' + JSON.stringify(r.speed));
    const A = r.audio, hitsOk = (h, sp) => h.length === 3 && h.every((t, i) => Math.abs(t - (i + 1) / sp) < 0.012);
    if (!(A['2 keep'].dur === 2 && Math.abs(A['2 keep'].hz - 440) <= 8 && hitsOk(A['2 keep'].hits, 2))) fail('2x keep pitch ' + JSON.stringify(A['2 keep']));
    if (!(A['2 resample'].dur === 2 && Math.abs(A['2 resample'].hz - 880) <= 12 && hitsOk(A['2 resample'].hits, 2))) fail('2x resample ' + JSON.stringify(A['2 resample']));
    if (!(A['0.5 keep'].dur === 8 && Math.abs(A['0.5 keep'].hz - 440) <= 8 && hitsOk(A['0.5 keep'].hits, 0.5))) fail('0.5x keep pitch ' + JSON.stringify(A['0.5 keep']));
    if (errors.length) fail('speed/reverse errors: ' + errors.join(' | '));
    console.log(`reverse: copy ${r.rev.codes.split(',').length} frames, keys ${r.rev.keys}; clip export exact; speed: 2x frames exact; audio ${JSON.stringify(A)}`);
    await ctx.close();
  }
  // UI: Reverse (job dialog once, then instant), undo/redo, speed typed in, Keep pitch toggle; both layouts, min build.
  for (const [w, h] of [[1280, 720], [390, 844]]) {
    const { p, ctx, errors } = await page(min, { width: w, height: h });
    await p.addScriptTag({ content: media });
    await p.evaluate(async () => {
      await Timeline.importFiles([await __gen({ secs: 3 })]); await Media.whenPeaksDone();
      Store.project.selection = { kind: 'clip', id: Store.project.clips[0].id }; Store.commit('sel');
    });
    await p.evaluate(() => Drawer.setOpen('speed', true));
    const btn = p.locator('[data-panel="speed"] [data-act="reverse"]');
    await btn.scrollIntoViewIfNeeded(); await btn.click();
    await p.waitForSelector('#job:not([hidden]) .job-bar', { timeout: 5000 });
    await p.waitForFunction(() => document.getElementById('job').hidden, null, { timeout: 30000 });
    const a = await p.evaluate(() => [Store.project.clips[0].reversed, Media.all().length]);
    await btn.click(); const off = await p.evaluate(() => Store.project.clips[0].reversed);
    await btn.click(); await p.waitForTimeout(100);
    const b = await p.evaluate(() => [Store.project.clips[0].reversed, Media.all().length, document.getElementById('job').hidden]);
    const ur = await p.evaluate(() => { document.querySelector('[aria-label="Undo"]').click(); const x = Store.project.clips[0].reversed; document.querySelector('[aria-label="Redo"]').click(); return [x, Store.project.clips[0].reversed]; });
    await p.locator('[data-panel="speed"] .sl[data-param="speed"] .sl-val').click();
    await p.keyboard.press('Control+A'); await p.keyboard.type('2'); await p.keyboard.press('Enter');
    const sp = await p.evaluate(() => { const c = Store.project.clips[0]; return [c.speed, +(Store.clipEnd(c) - c.start).toFixed(4), !document.querySelector('[data-act="keepPitch"]').closest('.dp-seg').hidden]; });
    await p.locator('[data-act="keepPitch"]').click();
    const kp = await p.evaluate(() => Store.project.clips[0].keepPitch);
    const want = JSON.stringify([[true, 2], false, [true, 2, true], [false, true], [2, 1.5, true], false]);
    const got = JSON.stringify([a, off, b, ur, sp, kp]);
    if (got !== want) fail(`speed/reverse UI ${w}x${h}: ${got} want ${want}`);
    if (shots) await p.screenshot({ path: `${shots}/v${version}-speed-reverse-${w}x${h}.png` });
    if (errors.length) fail(`speed/reverse UI ${w}x${h} errors: ` + errors.join(' | '));
    console.log(`speed/reverse UI ${w}x${h} ok`);
    await ctx.close();
  }
}

// Project files and autosave (v0.12.0+), minified build: save, close the tab, restore, open the saved file.
if (atLeast(12)) {
  const url = min, media = readFileSync(resolve('tools/testmedia.js'), 'utf8');
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 }, acceptDownloads: true });
  await ctx.addInitScript(() => { delete window.showSaveFilePicker; });
  const errors = [];
  const open = async () => { const p = await ctx.newPage(); p.on('pageerror', e => errors.push(e.message)); p.on('console', m => { if (m.type() === 'error') errors.push(m.text()); }); p.on('dialog', d => d.accept()); await p.goto(url); await p.addScriptTag({ content: media }); await p.waitForTimeout(300); return p; };
  const state = p => p.evaluate(async () => {
    const { selection, ...rest } = Store.project;
    const ents = Media.all().map(m => { const e = Media.entry(m); return JSON.stringify(e); }).sort();
    const sums = {};
    for (const m of Media.all().sort((a, b) => a.id < b.id ? -1 : 1)) { const u = new Uint8Array(await m.blob.arrayBuffer()); let h = 0; for (let i = 0; i < u.length; i++) h = (h * 31 + u[i]) | 0; sums[m.id] = u.length + ':' + h; }
    const fonts = (Store.project.fonts || []).map(f => document.fonts.check(`20px "${f.family}"`));
    return JSON.stringify({ p: rest, ents, sums, fonts });
  });
  // 1. Build a project: MP4 (audio), image, text in a loaded font, reversed + speed, transition, keyframes.
  let p = await open();
  await p.evaluate(async () => {
    Object.assign(Store.project.settings, { width: 640, height: 360 });
    await Timeline.importFiles([await __gen({ secs: 3 }), await __gen({ secs: 2, bursts: [0.3] })]); await Media.whenPeaksDone();
    const oc = new OffscreenCanvas(64, 36); oc.getContext('2d').fillStyle = '#0f0'; oc.getContext('2d').fillRect(0, 0, 64, 36);
    Engine.setTime(0.5); await Timeline.importFiles([new File([await oc.convertToBlob()], 'green.png', { type: 'image/png' })], 'here');
    const [a, b] = Store.project.clips;
    Store.project.name = 'Persist test';
    const m = Media.get(b.mediaId);
    Media.addDerived(m, 'reversed', await Reverse.build(m, { cancelled: false, progress() {} }), 'r.mp4').then(() => {});
    await new Promise(r => setTimeout(r, 500));
    b.reversed = true; Timeline.ops.setSpeed(Store.project, b.id, 1.5);
    Timeline.ops.addTransition(Store.project, a.id, 'end');
    Keys.set(a, 'opacity', 0.5, 30, 30);
    // A text clip in a font loaded from a file (one of the embedded fonts, as a file).
    const src = [...document.querySelectorAll('style')].map(x => x.textContent).join('').match(/url\((data:[^)]+)\)/)[1];
    const fm = await Media.addFont(new File([await (await fetch(src)).blob()], 'My Font.woff2'));
    Store.project.fonts.push({ mediaId: fm.id, family: fm.family, label: fm.label });
    const tx = Store.makeClip({ type: 'text', trackId: 'V2', start: 2, outPoint: 1 }); tx.text.content = 'Saved'; tx.text.font = fm.family;
    Store.project.clips.push(tx);
    Store.commit('setup');
  });
  const s1 = await state(p);
  // Save through the File panel (download).
  await p.evaluate(() => { Store.select(null); Drawer.setOpen('file', true); }); await p.waitForTimeout(400);
  await p.locator('[data-panel="file"] [data-act="saveProject"]').scrollIntoViewIfNeeded();
  await p.locator('[data-panel="file"] [data-act="saveProject"]').click();
  const [dl] = await Promise.all([p.waitForEvent('download'), p.locator('#job [data-job="save"]').click()]);
  const path = join(tmpdir(), 'neocut-check-' + dl.suggestedFilename());
  await dl.saveAs(path);
  const exp1 = await p.evaluate(async () => { const r = await __analyze((await Export.run({ cancelled: false, progress() {} }, { bitrate: 3e6 })).blob); return JSON.stringify({ codes: r.frames.map(f => f.code), px: r.frames.map(f => f.px), bursts: r.bursts }); });
  // Wait for autosave (2 s debounce), then close the tab.
  await p.waitForTimeout(2500);
  await p.close();
  // 2. Reopen: restore prompt.
  p = await open();
  await p.waitForSelector('#job:not([hidden])', { timeout: 5000 });
  const title = await p.locator('#job h2').textContent();
  await p.locator('#job [data-job="restore"]').click();
  await p.waitForFunction(() => document.getElementById('job').hidden && Store.project.clips.length > 0, null, { timeout: 10000 });
  const s2 = await state(p);
  const exp2 = await p.evaluate(async () => { const r = await __analyze((await Export.run({ cancelled: false, progress() {} }, { bitrate: 3e6 })).blob); return JSON.stringify({ codes: r.frames.map(f => f.code), px: r.frames.map(f => f.px), bursts: r.bursts }); });
  // 3. New project, then open the saved file (with confirm).
  await p.evaluate(() => { Store.reset(); Media.clear(); });
  await p.locator('#project-input').setInputFiles(path);
  await p.waitForFunction(() => Store.project.clips.length > 0, null, { timeout: 10000 });
  const s3 = await state(p);
  const undoOff = await p.evaluate(() => !Store.canUndo);
  await p.waitForTimeout(2500);
  await p.close();
  // 4. Discard.
  p = await open();
  await p.waitForSelector('#job:not([hidden])', { timeout: 5000 });
  await p.locator('#job [data-job="discard"]').click();
  await p.waitForFunction(() => Autosave.status === 'on', null, { timeout: 5000 });
  const emptyAfterDiscard = await p.evaluate(() => Store.project.clips.length === 0);
  await p.close();
  p = await open();
  const noPrompt = await p.evaluate(() => document.getElementById('job').hidden);
  // 5. Bad file.
  const bad = join(tmpdir(), 'neocut-check-bad.neocut');
  writeFileSync(bad, 'not a project');
  await p.locator('#project-input').setInputFiles(bad);
  await p.waitForTimeout(300);
  const notice = await p.evaluate(() => document.getElementById('notice').textContent);
  const st = await p.evaluate(() => Autosave.status);
  const res = { title, same12: s1 === s2, same13: s1 === s3, exportSame: exp1 === exp2, undoOff, emptyAfterDiscard, noPrompt, notice: /not a neocut project/.test(notice), st };
  if (JSON.stringify(res) !== JSON.stringify({ title: 'Restore last session?', same12: true, same13: true, exportSame: true, undoOff: true, emptyAfterDiscard: true, noPrompt: true, notice: true, st: 'on' })) fail('project files / autosave ' + JSON.stringify(res));
  else console.log(`project file ${statSync(path).size} bytes: save, close tab, restore, open: identical project, media and export; discard ok; bad file refused`);
  if (errors.length) fail('project files / autosave errors: ' + errors.join(' | '));
  await ctx.close();

  // No IndexedDB: a notice, and the app works.
  {
    const c2 = await browser.newContext();
    await c2.addInitScript(() => { delete window.indexedDB; });
    const p2 = await c2.newPage();
    await p2.goto(min); await p2.waitForTimeout(300);
    const r2 = await p2.evaluate(() => [Autosave.status, document.getElementById('notice').textContent]);
    if (r2[0] !== 'unavailable' || !/Autosave is not available/.test(r2[1])) fail('no IndexedDB: ' + r2); else console.log('no IndexedDB: notice ok');
    await c2.close();
  }
}

// Grid generator (v1.3): drag the tile onto V1/V2 (mouse and touch), tap to add at the playhead, the
// Grid panel, the preview, playback of a changing set, and export.
if (+version.split('.')[0] > 1 || (+version.split('.')[0] === 1 && +version.split('.')[1] >= 3)) {
  for (const [w, h, input] of [[1280, 720, 'mouse'], [390, 844, 'touch']]) {
    const tag = `grid ${w}x${h} ${input}`;
    const ctx = await browser.newContext({ viewport: { width: w, height: h }, hasTouch: input === 'touch' });
    const p = await ctx.newPage();
    const errors = []; p.on('pageerror', e => errors.push(e.message));
    await p.goto(full); await p.waitForTimeout(300);
    const cdp = await ctx.newCDPSession(p);
    const tp = (type, x, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
    await p.evaluate(() => { Store.reset(); Object.assign(Store.project.settings, { width: 640, height: 360, background: '#ffffff' }); Store.commit('x');
      for (let i = 0; i < 2; i++) Store.project.clips.push(Store.makeClip({ type: 'text', trackId: 'V1', start: i * 5, outPoint: 5 }));
      Store.commit('two'); Store.select(null); Engine.setTime(1); Drawer.setOpen('generators', true); });
    await p.waitForTimeout(400);
    const tile = p.locator('.gen-tile[data-gen="grid"]');
    await tile.scrollIntoViewIfNeeded();
    const tb = await tile.boundingBox(), t0 = [tb.x + tb.width / 2, tb.y + tb.height / 2];
    async function dragTo([x1, y1]) {
      const [x0, y0] = t0, steps = 10;
      if (input === 'mouse') { await p.mouse.move(x0, y0); await p.mouse.down(); for (let i = 1; i <= steps; i++) await p.mouse.move(x0 + (x1 - x0) * i / steps, y0 + (y1 - y0) * i / steps); await p.mouse.up(); }
      else { await tp('touchStart', x0, y0); for (let i = 1; i <= steps; i++) await tp('touchMove', x0 + (x1 - x0) * i / steps, y0 + (y1 - y0) * i / steps); await tp('touchEnd'); }
      await p.waitForTimeout(150);
    }
    const gens = () => p.evaluate(() => Store.project.clips.filter(c => c.type === 'generator').map(c => ({ track: c.trackId, start: +c.start.toFixed(3), id: c.id })));
    // Drop on V2 at the point under the finger.
    const l2 = await p.evaluate(() => Timeline.laneRect('V2'));
    const target = { x: l2.x + l2.w * 0.5, y: l2.y + l2.h * 0.5 };
    const want = await p.evaluate(([x, y]) => Timeline.dropPoint(x, y), [target.x, target.y]);
    await dragTo([target.x, target.y]);
    let g = await gens();
    if (g.length !== 1 || g[0].track !== 'V2' || Math.abs(g[0].start - want.time) > 0.05) fail(`${tag}: drop on V2 ${JSON.stringify(g)} want ${JSON.stringify(want)}`);
    if (await p.evaluate(() => Drawer.selectionKind) !== 'gen:grid') fail(`${tag}: dropped clip not selected`);
    if (await p.isHidden('[data-panel="grid"]')) fail(`${tag}: Grid panel hidden`);
    // Drop on V1 between the two text clips (at their cut).
    await p.evaluate(() => { Store.select(null); Drawer.setOpen('generators', true); });
    await tile.scrollIntoViewIfNeeded();
    const l1 = await p.evaluate(() => Timeline.laneRect('V1'));
    const cut = await p.evaluate(() => { const r = Timeline.clientRect(Store.project.clips[1].id); return r; });
    const horiz = l1.w > l1.h;
    await dragTo(horiz ? [cut.x + 2, l1.y + l1.h / 2] : [l1.x + l1.w / 2, cut.y + 2]);
    const v1 = await p.evaluate(() => Timeline.ops.onTrack(Store.project, 'V1').map(c => c.type).join(','));
    if (v1 !== 'text,generator,text') fail(`${tag}: drop on V1 ${v1}`);
    // Tap: at the playhead on V2 (the nearest free place).
    await p.evaluate(() => { Store.undo(); Store.undo(); Store.select(null); Engine.setTime(0.5); Drawer.setOpen('generators', true); });
    await tile.scrollIntoViewIfNeeded();
    const tb2 = await tile.boundingBox();
    if (input === 'mouse') await p.mouse.click(tb2.x + tb2.width / 2, tb2.y + tb2.height / 2);
    else { await tp('touchStart', tb2.x + tb2.width / 2, tb2.y + tb2.height / 2); await tp('touchEnd'); }
    await p.waitForFunction(() => Store.project.clips.some(c => c.type === 'generator'), null, { timeout: 3000 }).catch(() => {});
    g = await gens();
    if (g.length !== 1 || g[0].track !== 'V2' || g[0].start !== 0.5) fail(`${tag}: tap ${JSON.stringify(g)}`);
    // Grid panel: red dots 100 px apart; the preview shows a dot at the center on the white background.
    await p.click('#dp-head-grid');
    await p.locator('[data-panel="grid"] input[aria-label="Character color"]').fill('#ff0000');
    for (const [param, v] of [['gridSpacing', '100']]) { await p.click(`[data-param="${param}"] .sl-val`); await p.fill('.sl-edit', v); await p.keyboard.press('Enter'); }
    if (!(await p.isHidden('[data-param="gridInterval"]'))) fail(`${tag}: Change every shown for dots`);
    await p.evaluate(() => Engine.setTime(1)); await p.waitForTimeout(300);
    const pix = async (fx, fy) => {
      const box = await p.locator('#preview-canvas').boundingBox();
      const png = await p.screenshot({ clip: { x: box.x + box.width * fx - 0.5, y: box.y + box.height * fy - 0.5, width: 1, height: 1 } });
      return p.evaluate(async b => { const bm = await createImageBitmap(new Blob([Uint8Array.from(atob(b), c => c.charCodeAt(0))])); const c = new OffscreenCanvas(1, 1), g = c.getContext('2d'); g.drawImage(bm, 0, 0); return [...g.getImageData(0, 0, 1, 1).data].slice(0, 3); }, png.toString('base64'));
    };
    const center = await pix(0.5, 0.5), between = await pix(0.5 + 50 / 640, 0.5 + 50 / 360);
    if (!(center[0] > 200 && center[1] < 80) || !(between[0] > 200 && between[1] > 200)) fail(`${tag}: preview dot ${center} between ${between}`);
    // Numeric: Change every shows; playback keeps up; the picture changes over time.
    await p.selectOption('[aria-label="Characters"]', 'numeric');
    if (await p.isHidden('[data-param="gridInterval"]')) fail(`${tag}: Change every hidden for numeric`);
    // Font and size from the panel.
    await p.selectOption('[data-panel="grid"] [aria-label="Font"]', 'Oswald');
    await p.click('[data-param="gridSize"] .sl-val'); await p.fill('.sl-edit', '150'); await p.keyboard.press('Enter');
    const fs = await p.evaluate(() => { const c = Store.selectedClip(); return c.gen.font + ' ' + c.gen.size; });
    if (fs !== 'Oswald 150') fail(`${tag}: font/size ${fs}`);
    const f0 = await p.evaluate(() => Engine.stats.frames);
    await p.evaluate(() => Engine.setTime(0.5)); await p.click('[data-action="play"]'); await p.waitForTimeout(1500); await p.click('[data-action="play"]');
    const st = await p.evaluate(f0 => ({ t: Engine.time, frames: Engine.stats.frames - f0 }), f0);
    if (st.t < 1.6 || st.frames < 15) fail(`${tag}: playback ${JSON.stringify(st)}`);
    else console.log(`${tag}: drops, tap, panel, preview ok; play ${st.frames} frames in 1.5 s`);
    if (shots) await p.screenshot({ path: `${shots}/v${version}-grid-${w}x${h}.png` });
    // Export (once): frame 0 shows the dot grid; frames in different 100 ms steps differ.
    if (input === 'mouse') {
      const ex = await p.evaluate(async () => {
        const c = Store.project.clips.find(x => x.type === 'generator');
        Store.project.clips = [c]; c.start = 0; c.gen.charset = 'dots'; Store.commit('only grid');
        const r1 = await Export.run({ cancelled: false, progress() {} }, { bitrate: 4e6 });
        c.gen.charset = 'numeric'; c.gen.charColor = '#000000'; c.gen.spacing = 30; Store.commit('numeric');
        const r2 = await Export.run({ cancelled: false, progress() {} }, { bitrate: 4e6 });
        async function frames(blob, idx) {
          const d = await Mp4.demux(blob), v = d.video, out = [];
          const dec = new VideoDecoder({ output: f => { const cv = new OffscreenCanvas(640, 360); cv.getContext('2d', { willReadFrequently: true }).drawImage(f, 0, 0); out.push({ ts: f.timestamp, cv }); f.close(); }, error: () => {} });
          dec.configure({ codec: v.codec, codedWidth: v.width, codedHeight: v.height, description: v.description });
          for (let i = 0; i < v.n; i++) dec.decode(new EncodedVideoChunk({ type: v.key[i] ? 'key' : 'delta', timestamp: Math.round(Mp4.pts(v, i) * 1e6), data: new Uint8Array(await blob.slice(v.offset[i], v.offset[i] + v.size[i]).arrayBuffer()) }));
          await dec.flush();
          out.sort((a, b) => a.ts - b.ts);
          return idx.map(i => out[i].cv);
        }
        const [a] = await frames(r1.blob, [0]);
        const px = (cv, x, y) => [...cv.getContext('2d').getImageData(x, y, 1, 1).data].slice(0, 3);
        const [n0, n1, n2] = await frames(r2.blob, [0, 1, 4]);
        const diff = (x, y) => { const A = x.getContext('2d').getImageData(0, 0, 640, 360).data, B = y.getContext('2d').getImageData(0, 0, 640, 360).data; let d = 0; for (let i = 0; i < A.length; i += 4) d += Math.abs(A[i] - B[i]); return d / (A.length / 4); };
        return { frames: r1.frames, dot: px(a, 320, 180), bg: px(a, 370, 230), same: diff(n0, n1), changed: diff(n0, n2) };
      });
      if (!(ex.dot[0] > 200 && ex.dot[1] < 80 && ex.bg[1] > 200 && ex.same < 2 && ex.changed > 4)) fail(`grid export ${JSON.stringify(ex)}`);
      else console.log(`grid export: ${ex.frames} frames, dot ${ex.dot}, step change ${ex.changed.toFixed(1)} (same step ${ex.same.toFixed(2)})`);
    }
    if (errors.length) fail(`${tag}: errors ${errors.join(' | ')}`);
    await ctx.close();
  }
}

// Double-tap on a slider resets it, in one undo step (v1.3); full view (mouse and touch).
if (+version.split('.')[0] > 1 || (+version.split('.')[0] === 1 && +version.split('.')[1] >= 3)) {
  for (const [w, h, input] of [[1280, 720, 'mouse'], [390, 844, 'touch']]) {
    const tag = `slider reset ${w}x${h} ${input}`;
    const ctx = await browser.newContext({ viewport: { width: w, height: h }, hasTouch: input === 'touch' });
    const p = await ctx.newPage();
    const errors = []; p.on('pageerror', e => errors.push(e.message));
    await p.goto(full); await p.waitForTimeout(300);
    const cdp = await ctx.newCDPSession(p);
    const tp = (type, x, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
    await p.evaluate(() => { Store.reset(); const c = Store.makeClip({ type: 'text', trackId: 'V2', start: 0, outPoint: 5 }); Store.project.clips.push(c); Store.commit('t'); Store.select(c.id); });
    await p.click('#dp-head-compositing');
    await p.waitForTimeout(300);
    const row = '[data-panel="compositing"] .sl[data-param="opacity"]';
    await p.click(`${row} .sl-val`); await p.fill('.sl-edit', '50'); await p.keyboard.press('Enter');
    const op = () => p.evaluate(() => Store.selectedClip().params.opacity);
    if (await op() !== 50) fail(`${tag}: typed 50 -> ${await op()}`);
    const rb = await p.locator(`${row} .sl-range`).boundingBox();
    const x = rb.x + rb.width * 0.25, y = rb.y + rb.height / 2;
    for (let i = 0; i < 2; i++) {
      if (input === 'mouse') { await p.mouse.move(x, y); await p.mouse.down(); await p.mouse.up(); }
      else { await tp('touchStart', x, y); await tp('touchEnd'); }
      await p.waitForTimeout(90);
    }
    await p.waitForTimeout(200);
    const after = await op();
    await p.evaluate(() => Store.undo());
    const undone = await op();
    if (after !== 100 || undone !== 50) fail(`${tag}: after ${after}, one undo ${undone}`);
    // A single click sets the value. A single touch does not (v1.8.9): a swipe up or down scrolls the drawer and
    // leaves the value; a sideways drag moves it from where it was (no jump).
    if (input === 'mouse') await p.mouse.click(x, y); else { await tp('touchStart', x, y); await tp('touchEnd'); }
    await p.waitForTimeout(500);
    const single = await op();
    let touchInfo = '';
    if (input === 'mouse') { if (!(single > 15 && single < 35)) fail(`${tag}: single tap ${single}`); }
    else {
      if (single !== undone) fail(`${tag}: a touch tap changed the value ${undone} -> ${single}`);
      // Room to scroll: every panel open.
      await p.evaluate(() => { for (const id of ['transform', 'text', 'effects', 'generators']) try { Drawer.setOpen(id, true); } catch (e) { /* not shown */ } });
      await p.waitForTimeout(300);
      await p.locator(`${row} .sl-range`).scrollIntoViewIfNeeded();
      const rbs = await p.locator(`${row} .sl-range`).boundingBox();
      const sc0 = await p.evaluate(() => document.getElementById('drawer-scroll').scrollTop);
      const sx = rbs.x + rbs.width * 0.25, sy = rbs.y + rbs.height / 2;
      for (let i = 0; i <= 8; i++) await tp(i ? 'touchMove' : 'touchStart', sx, sy - i * 15);
      await tp('touchEnd'); await p.waitForTimeout(300);
      const afterSwipe = await op(), sc1 = await p.evaluate(() => document.getElementById('drawer-scroll').scrollTop);
      if (afterSwipe !== undone) fail(`${tag}: a vertical swipe changed the value ${undone} -> ${afterSwipe}`);
      if (!(sc1 > sc0)) fail(`${tag}: a vertical swipe on the slider did not scroll the drawer (${sc0} -> ${sc1})`);
      const rb2 = await p.locator(`${row} .sl-range`).boundingBox(), y2 = rb2.y + rb2.height / 2, x0 = rb2.x + rb2.width * 0.25;
      await p.evaluate(() => Store.commit('x'));
      const und0 = await p.evaluate(() => Store.canUndo);
      for (let i = 0; i <= 10; i++) await tp(i ? 'touchMove' : 'touchStart', x0 - i * 4, y2);
      await tp('touchEnd'); await p.waitForTimeout(300);
      const dragged = await op();
      // 40 px left minus the 8 px start: about 32 / (width - 20) of the range below 100.
      const want = undone - 100 * 32 / (rb2.width - 20);
      if (!(Math.abs(dragged - want) < 4)) fail(`${tag}: sideways drag ${dragged}, want about ${want.toFixed(1)} (from ${undone}, no jump)`);
      await p.evaluate(() => Store.undo());
      if (await op() !== undone) fail(`${tag}: one undo after the drag ${await op()}`);
      touchInfo = `, swipe keeps ${undone} and scrolls ${sc0}->${sc1}, drag ${undone} -> ${dragged}`;
    }
    // Full view: the button left of Fit; the X returns.
    const fb = await p.locator('#pv-full').boundingBox(), fit = await p.locator('#pv-fit').boundingBox();
    if (!(fb.x + fb.width <= fit.x + 1 && Math.abs(fb.y - fit.y) < 4)) fail(`${tag}: full button not left of Fit`);
    if (input === 'mouse') await p.click('#pv-full'); else { await tp('touchStart', fb.x + fb.width / 2, fb.y + fb.height / 2); await tp('touchEnd'); }
    await p.waitForTimeout(200);
    const pr = await p.locator('#preview').boundingBox(), cv = await p.locator('#preview-canvas').boundingBox();
    if (pr.width !== w || pr.height !== h || Math.max(cv.width / w, cv.height / h) < 0.99) fail(`${tag}: full view ${JSON.stringify(pr)} canvas ${JSON.stringify(cv)}`);
    if (shots) await p.screenshot({ path: `${shots}/v${version}-fullview-${w}x${h}.png` });
    const xb = await p.locator('#pv-exit').boundingBox();
    if (input === 'mouse') await p.click('#pv-exit'); else { await tp('touchStart', xb.x + xb.width / 2, xb.y + xb.height / 2); await tp('touchEnd'); }
    await p.waitForTimeout(200);
    if (await p.evaluate(() => Preview.full)) fail(`${tag}: X does not return`);
    console.log(`${tag}: double tap 50 -> ${after} (undo ${undone}), single tap ${single}${touchInfo}, full view ok`);
    if (errors.length) fail(`${tag}: errors ${errors.join(' | ')}`);
    await ctx.close();
  }
}

// Effects (v1.4): Time Map added from the Effects panel; preview frames match the export frame for frame;
// playback keeps up; Fill from previous clip; an image map chosen in the panel; a video map; both layouts.
if (+version.split('.')[0] > 1 || (+version.split('.')[0] === 1 && +version.split('.')[1] >= 4)) {
  const media = readFileSync(resolve('tools/testmedia.js'), 'utf8');
  for (const [w, h] of [[1280, 800], [390, 844]]) {
    const tag = `effects ${w}x${h}`;
    // 1× pixels: at 2× this browser's software GPU (not the effect) limits the preview's frame rate.
    const ctx = await browser.newContext({ viewport: { width: w, height: h } });
    const p = await ctx.newPage();
    const errors = []; p.on('pageerror', e => errors.push(e.message)); p.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
    await p.goto(full); await p.waitForTimeout(300);
    await p.addScriptTag({ content: media });
    await p.evaluate(async () => {
      Object.assign(Store.project.settings, { width: 640, height: 360 }); Store.commit('x');
      await Timeline.importFiles([await __gen({ secs: 3, audio: false })]);
      Store.select(Store.project.clips[0].id);
    });
    await p.waitForTimeout(300);
    const head = p.locator('#dp-head-effects'); await head.scrollIntoViewIfNeeded();
    if (await p.getAttribute('[data-panel="effects"]', 'data-open') === null) await head.click();
    await p.locator('[data-panel="effects"] [data-act="fx-add"] button').first().click();
    await p.waitForTimeout(200);
    const kind = await p.evaluate(() => { const c = Store.project.clips[0]; return c.effect && c.effect.kind + ':' + c.effect.on; });
    if (kind !== 'timemap:true') fail(`${tag}: Add effect ${kind}`);
    if (await p.locator('[data-panel="effects"] .fx-group').count() < 5) fail(`${tag}: Effects panel groups missing`);
    if (shots) await p.screenshot({ path: `${shots}/v${version}-effects-${w}x${h}.png` });
    // A uniform 10-frame delay: frame n shows source frame n - 10 (frame 0 before that: no clip before).
    await p.evaluate(() => { const P = Store.project.clips[0].effect.params; P.maxDelay = 10; P.frameBlend = false;
      P.map.type = 'corners'; P.map.params = { corners: { tl: 1, tr: 1, bl: 1, br: 1 } }; Store.commit('fx'); });
    async function code() {
      const box = await p.locator('#preview-canvas').boundingBox();
      const png = await p.screenshot({ clip: box });
      return p.evaluate(async b => {
        const bin = atob(b), u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
        const bm = await createImageBitmap(new Blob([u], { type: 'image/png' }));
        const c = new OffscreenCanvas(bm.width, bm.height), g = c.getContext('2d'); g.drawImage(bm, 0, 0);
        // The 16:9 project frame sits centred in the canvas.
        const fw = Math.min(bm.width, bm.height * 16 / 9), fh = fw * 9 / 16, x0 = (bm.width - fw) / 2, y0 = (bm.height - fh) / 2;
        let code = 0; for (let k = 0; k < 7; k++) if (g.getImageData(x0 + (k + 0.5) * fw / 7, y0 + fh * 0.3, 1, 1).data[0] > 140) code |= 1 << k;
        return code;
      }, png.toString('base64'));
    }
    const pv = [];
    for (const n of [5, 12, 40, 70, 30]) {
      await p.evaluate(n => Engine.setTime(n / 30), n);
      await p.waitForFunction(n => { const st = Gfx.fx.states.get(Store.project.clips[0].id); return st && st.shownK === n; }, n, { timeout: 10000 }).catch(() => {});
      await p.waitForTimeout(100);
      pv.push([n, await code()]);
    }
    const want = n => Math.max(0, n - 10);
    if (!pv.every(([n, c]) => c === want(n))) fail(`${tag}: preview frames ${JSON.stringify(pv)}`);
    await p.evaluate(() => Engine.setTime(0));
    await p.click('[data-action="play"]');
    const lag = await p.evaluate(async () => { const st = Gfx.fx.states.get(Store.project.clips[0].id), out = [];
      for (let i = 0; i < 15; i++) { await new Promise(r => setTimeout(r, 100)); out.push(Math.round(Engine.time * 30) - st.shownK); } return out; });
    await p.click('[data-action="play"]');
    if (Math.max(...lag.slice(3)) > 3) fail(`${tag}: playback lags the clock: ${lag}`);
    const ex = await p.evaluate(async () => (await __analyze((await Export.run({ cancelled: false, progress() {} }, { bitrate: 4e6 })).blob)).frames.map(f => f.code));
    if (!(ex.length === 90 && ex.every((c, n) => c === want(n)))) fail(`${tag}: export frames ${ex}`);
    if (!pv.every(([n, c]) => c === ex[n])) fail(`${tag}: preview and export differ ${JSON.stringify(pv)}`);
    console.log(`${tag}: preview ${pv.map(x => x.join('->')).join(' ')} = export; lag ${Math.max(...lag.slice(3))} frames`);

    if (w === 1280) {
      // Fill from previous clip: the second clip's first 10 frames come from the clip before.
      const fill = await p.evaluate(async () => {
        const c = Store.project.clips[0], e = JSON.parse(JSON.stringify(c.effect)); c.effect = null; c.outPoint = 1;
        const b = Store.makeClip({ type: 'video', mediaId: c.mediaId, trackId: 'V1', start: 1, inPoint: 1.5, outPoint: 2.5 });
        b.effect = e; Store.project.clips.push(b); Store.commit('fill');
        return (await __analyze((await Export.run({ cancelled: false, progress() {} }, { bitrate: 4e6 })).blob)).frames.map(f => f.code);
      });
      const fw = fill.map((_, n) => n < 30 ? n : n < 40 ? n - 10 : 45 + n - 40);
      if (JSON.stringify(fill) !== JSON.stringify(fw)) fail(`effects fill from previous clip ${fill}`);
      else console.log('effects: fill from previous clip exact');
      // Image map chosen in the panel: left half delay 0, right half delay 10.
      await p.evaluate(() => { Store.project.clips.splice(1, 1); const c = Store.project.clips[0]; c.outPoint = 3; c.effect = Fx.make('timemap', 'e2');
        Object.assign(c.effect.params, { maxDelay: 10, frameBlend: false }); Store.commit('x'); Store.select(c.id); });
      await p.waitForTimeout(200);
      await p.evaluate(() => { const d = [...document.querySelectorAll('[data-panel="effects"] details.fx-group')].find(d => d.dataset.group === 'map'); if (d && !d.open) d.querySelector('summary').click(); });
      await p.waitForTimeout(100);
      await p.selectOption('[data-panel="effects"] select[aria-label="Map source"]', 'image');
      await p.waitForTimeout(200);
      const png = await p.evaluate(async () => { const c = new OffscreenCanvas(640, 360), g = c.getContext('2d'); g.fillStyle = '#000'; g.fillRect(0, 0, 320, 360); g.fillStyle = '#fff'; g.fillRect(320, 0, 320, 360);
        const b = new Uint8Array(await (await c.convertToBlob()).arrayBuffer()); let s = ''; for (const x of b) s += String.fromCharCode(x); return btoa(s); });
      const chooser = p.waitForEvent('filechooser');
      await p.click('[data-panel="effects"] button:has-text("Choose image")');
      await (await chooser).setFiles({ name: 'map.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') });
      await p.waitForFunction(() => { const M = Store.project.clips[0].effect.params.map; return M.source === 'image' && M.mediaId; }, null, { timeout: 10000 });
      const im = await p.evaluate(async () => (await __analyze((await Export.run({ cancelled: false, progress() {} }, { bitrate: 4e6 })).blob)).frames.map(f => f.code));
      // Bits 0-2 (left) show frame n, bits 4-6 (right) frame n - 10; bit 3 straddles the edge.
      const bad = im.filter((c, n) => (c & 7) !== (n & 7) || (c >> 4) !== (Math.max(0, n - 10) >> 4));
      if (im.length !== 90 || bad.length) fail(`effects image map ${im}`);
      else console.log('effects: image map from the panel (left now, right 10 frames late)');
      // A video map (the clip's own video, luminance): renders in preview and export without errors.
      const vm = await p.evaluate(async () => {
        const c = Store.project.clips[0], M = c.effect.params.map; M.source = 'video'; M.mediaId = c.mediaId; Store.commit('vm');
        Engine.setTime(1); await new Promise(r => setTimeout(r, 1500));
        const st = Gfx.fx.states.get(c.id);
        const r = await __analyze((await Export.run({ cancelled: false, progress() {} }, { bitrate: 4e6 })).blob);
        return { n: r.frames.length, mapFrames: st && st.mapFrames ? st.mapFrames.size : 0 };
      });
      if (vm.n !== 90 || !vm.mapFrames) fail(`effects video map ${JSON.stringify(vm)}`);
      else console.log(`effects: video map ok (${vm.mapFrames} map frames cached in the preview)`);
    }
    if (errors.length) fail(`${tag}: errors ${errors.join(' | ')}`);
    await ctx.close();
  }
}

// Slit Scan (v1.5): added from the Effects panel; a horizontal line near the top scanning down at 10 px a
// frame puts the frame of 10 frames before on the code row; preview = export; playback keeps up; Fill from
// previous clip; presets, Reset, the rate curve and Show line (preview only); both layouts.
if (+version.split('.')[0] > 1 || (+version.split('.')[0] === 1 && +version.split('.')[1] >= 5)) {
  const media = readFileSync(resolve('tools/testmedia.js'), 'utf8');
  for (const [w, h] of [[1280, 800], [390, 844]]) {
    const tag = `slit scan ${w}x${h}`;
    const ctx = await browser.newContext({ viewport: { width: w, height: h } });
    const p = await ctx.newPage();
    const errors = []; p.on('pageerror', e => errors.push(e.message)); p.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
    await p.goto(full); await p.waitForTimeout(300);
    await p.addScriptTag({ content: media });
    await p.evaluate(async () => {
      Object.assign(Store.project.settings, { width: 640, height: 360 }); Store.commit('x');
      await Timeline.importFiles([await __gen({ secs: 3, audio: false })]);
      Store.select(Store.project.clips[0].id);
    });
    await p.waitForTimeout(300);
    const head = p.locator('#dp-head-effects'); await head.scrollIntoViewIfNeeded();
    if (await p.getAttribute('[data-panel="effects"]', 'data-open') === null) await head.click();
    await p.locator('[data-panel="effects"] [data-act="fx-add"] button:has-text("Slit Scan")').click();
    await p.waitForTimeout(200);
    const kind = await p.evaluate(() => { const c = Store.project.clips[0]; return c.effect && c.effect.kind + ':' + c.effect.on; });
    if (kind !== 'slitscan:true') fail(`${tag}: Add effect ${kind}`);
    const groups = await p.evaluate(() => [...document.querySelectorAll('[data-panel="effects"] .fx-group')].map(d => d.dataset.group).join());
    const wantGroups = 'line,time,warp,mix,look' + (+version.split('.')[0] > 1 || +version.split('.')[1] >= 7 ? ',splice' : '');      // the Mosh group from v1.7
    if (groups !== wantGroups) fail(`${tag}: groups ${groups}`);
    if (shots) await p.screenshot({ path: `${shots}/v${version}-slit-${w}x${h}.png` });
    // Line y 8/360 (row 8.5), angle 0 flipped: scans down. The code row (108.5) is 100 px on: age 10 at 10 px/f.
    await p.evaluate(() => { const P = Store.project.clips[0].effect.params; Object.assign(P, { y: 8 / 360, angle: 0, flip: true, rate: 10 }); Store.commit('fx'); });
    async function code(row = 0.3) {
      const box = await p.locator('#preview-canvas').boundingBox();
      const png = await p.screenshot({ clip: box });
      return p.evaluate(async ([b, row]) => {
        const bin = atob(b), u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
        const bm = await createImageBitmap(new Blob([u], { type: 'image/png' }));
        const c = new OffscreenCanvas(bm.width, bm.height), g = c.getContext('2d'); g.drawImage(bm, 0, 0);
        const fw = Math.min(bm.width, bm.height * 16 / 9), fh = fw * 9 / 16, x0 = (bm.width - fw) / 2, y0 = (bm.height - fh) / 2;
        if (row !== 0.3) return [...g.getImageData(x0 + fw * 0.5, y0 + fh * row, 1, 1).data].slice(0, 3);
        let code = 0; for (let k = 0; k < 7; k++) if (g.getImageData(x0 + (k + 0.5) * fw / 7, y0 + fh * 0.3, 1, 1).data[0] > 140) code |= 1 << k;
        return code;
      }, [png.toString('base64'), row]);
    }
    const done = n => p.waitForFunction(n => { const st = Gfx.fx.states.get(Store.project.clips[0].id); return st && st.shownK === n && !st.filling; }, n, { timeout: 15000 }).catch(() => {});
    const pv = [];
    for (const n of [5, 12, 40, 70, 30]) {
      await p.evaluate(n => Engine.setTime(n / 30), n);
      await done(n);
      await p.waitForTimeout(150);
      pv.push([n, await code()]);
    }
    const want = n => Math.max(0, n - 10);
    if (!pv.every(([n, c]) => c === want(n))) fail(`${tag}: preview frames ${JSON.stringify(pv)}`);
    await p.evaluate(() => Engine.setTime(0));
    await done(0);
    await p.click('[data-action="play"]');
    const lag = await p.evaluate(async () => { const st = Gfx.fx.states.get(Store.project.clips[0].id), out = [];
      for (let i = 0; i < 15; i++) { await new Promise(r => setTimeout(r, 100)); out.push(Math.round(Engine.time * 30) - st.shownK); } return out; });
    await p.click('[data-action="play"]');
    if (Math.max(...lag.slice(3)) > 3) fail(`${tag}: playback lags the clock: ${lag}`);
    const ex = await p.evaluate(async () => (await __analyze((await Export.run({ cancelled: false, progress() {} }, { bitrate: 4e6 })).blob)).frames.map(f => f.code));
    if (!(ex.length === 90 && ex.every((c, n) => c === want(n)))) fail(`${tag}: export frames ${ex}`);
    if (!pv.every(([n, c]) => c === ex[n])) fail(`${tag}: preview and export differ ${JSON.stringify(pv)}`);
    console.log(`${tag}: preview ${pv.map(x => x.join('->')).join(' ')} = export; lag ${Math.max(...lag.slice(3))} frames`);

    // Show line: the preview draws it (accent), the project does not change, the export does not have it.
    const before = await p.evaluate(() => JSON.stringify(Store.project));
    await p.evaluate(() => { const d = [...document.querySelectorAll('[data-panel="effects"] details.fx-group')].find(d => d.dataset.group === 'line'); if (d && !d.open) d.querySelector('summary').click(); });
    await p.locator('[data-panel="effects"] [data-act="fx-showline"] button').click();
    await p.evaluate(() => Engine.setTime(1)); await done(30); await p.waitForTimeout(150);
    const lc = await code(8.5 / 360);
    if (!(lc[0] > 170 && lc[1] > 220 && lc[2] < 60)) fail(`${tag}: Show line pixel ${lc}`);
    if (await p.evaluate(() => JSON.stringify(Store.project)) !== before) fail(`${tag}: Show line changed the project`);
    if (await p.getAttribute('[data-panel="effects"] [data-act="fx-showline"] button', 'aria-pressed') !== 'true') fail(`${tag}: Show line not pressed`);
    await p.locator('[data-panel="effects"] [data-act="fx-showline"] button').click();
    console.log(`${tag}: Show line drawn in the preview only (${lc})`);

    if (w === 1280) {
      // Fill from previous clip: the second clip's trail before its start comes from the clip before.
      const fill = await p.evaluate(async () => {
        const c = Store.project.clips[0], e = JSON.parse(JSON.stringify(c.effect)); c.effect = null; c.outPoint = 1;
        const b = Store.makeClip({ type: 'video', mediaId: c.mediaId, trackId: 'V1', start: 1, inPoint: 1.5, outPoint: 2.5 });
        b.effect = e; Store.project.clips.push(b); Store.commit('fill');
        return (await __analyze((await Export.run({ cancelled: false, progress() {} }, { bitrate: 4e6 })).blob)).frames.map(f => f.code);
      });
      const fw = fill.map((_, n) => n < 30 ? n : n < 40 ? n - 10 : 45 + n - 40);
      if (JSON.stringify(fill) !== JSON.stringify(fw)) fail(`slit scan fill from previous clip ${fill}`);
      else console.log('slit scan: fill from previous clip exact');
      await p.evaluate(() => { Store.project.clips.splice(1, 1); const c = Store.project.clips[0]; c.outPoint = 3; c.effect = Fx.make('slitscan', 'e2'); Store.commit('x'); Store.select(c.id); });
      await p.waitForTimeout(200);
      // (A new selection closes the panels.)
      if (await head.getAttribute('aria-expanded') !== 'true') await head.click();
      // Presets, Reset to defaults, the rate curve editor.
      await p.selectOption('[data-panel="effects"] select[aria-label="Preset"]', 'smear');
      await p.waitForTimeout(100);
      const sm = await p.evaluate(() => { const P = Store.project.clips[0].effect.params; return [P.time, P.x, P.y, P.rate].join(); });
      if (sm !== 'false,0.5,0.5,1') fail(`slit scan preset smear ${sm}`);
      await p.locator('[data-panel="effects"] button:has-text("Reset to defaults")').click();
      await p.waitForTimeout(100);
      if (!await p.evaluate(() => Store.project.clips[0].effect.params.time)) fail('slit scan reset to defaults');
      await p.selectOption('[data-panel="effects"] select[aria-label="Rate type"]', 'curve');
      await p.waitForTimeout(150);
      const curves = await p.locator('[data-panel="effects"] .fx-curve-canvas').count();
      if (curves !== 1) fail(`slit scan rate curve editor ${curves}`);
      await p.locator('[data-panel="effects"] .fx-curve-presets button:has-text("S-curve")').click();
      const cv = await p.evaluate(() => Store.project.clips[0].effect.params.curve);
      if (cv !== 'sCurve') fail(`slit scan rate curve ${cv}`);
      else console.log('slit scan: presets, reset, rate curve');
    }
    if (errors.length) fail(`${tag}: errors ${errors.join(' | ')}`);
    await ctx.close();
  }
}

// Datamosh (v1.6): added from the Effects panel on the second half of a clip; the proxy encodes in the
// background; frame 0 is the clip before's last frame; preview = export (seeks too); a second Datamosh clip
// right after it starts from the first one's moshed last frame; the transition rules; playback; both layouts.
if (+version.split('.')[0] > 1 || (+version.split('.')[0] === 1 && +version.split('.')[1] >= 6)) {
  const media = readFileSync(resolve('tools/testmedia.js'), 'utf8');
  for (const [w, h] of [[1280, 800], [390, 844]]) {
    const tag = `datamosh ${w}x${h}`;
    const ctx = await browser.newContext({ viewport: { width: w, height: h } });
    const p = await ctx.newPage();
    const errors = []; p.on('pageerror', e => errors.push(e.message)); p.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
    await p.goto(full); await p.waitForTimeout(300);
    await p.addScriptTag({ content: media });
    await p.evaluate(async () => {
      Object.assign(Store.project.settings, { width: 640, height: 360 }); Store.commit('x');
      await Timeline.importFiles([await __gen({ secs: 3, audio: false })]);
      const a = Store.project.clips[0]; a.outPoint = 1.5;
      const b = Store.makeClip({ type: 'video', mediaId: a.mediaId, trackId: 'V1', start: 1.5, inPoint: 1.5, outPoint: 3 });
      Store.project.clips.push(b); Store.commit('b');
      Timeline.ops.addTransition(Store.project, b.id, 'start'); Store.commit('tr');
      Store.select(b.id);
    });
    await p.waitForTimeout(300);
    const head = p.locator('#dp-head-effects'); await head.scrollIntoViewIfNeeded();
    if (await head.getAttribute('aria-expanded') !== 'true') await head.click();
    await p.locator('[data-panel="effects"] [data-act="fx-add"] button:has-text("Datamosh")').click();
    await p.waitForTimeout(200);
    const st0 = await p.evaluate(() => { const c = Store.project.clips[1]; return [c.effect && c.effect.kind, Store.project.transitions.length].join(); });
    if (st0 !== 'datamosh,0') fail(`${tag}: add Datamosh ${st0} (kind, transitions left)`);
    await p.evaluate(() => Engine.setTime(1.6));
    await p.waitForFunction(() => /Mosh ready/.test(document.querySelector('[data-act="mosh-status"]').textContent), null, { timeout: 30000 }).catch(() => fail(`${tag}: proxy not ready`));
    const groups = await p.evaluate(() => [...document.querySelectorAll('[data-panel="effects"] .fx-group')].map(d => d.dataset.group).join());
    if (groups !== 'mosh') fail(`${tag}: groups ${groups}`);
    if (shots) await p.screenshot({ path: `${shots}/v${version}-mosh-${w}x${h}.png` });
    // The Transition panel: no Add at start for the Datamosh clip.
    const tr = await p.evaluate(() => [...document.querySelectorAll('[data-panel="transition"] button')].map(b => b.textContent).join('|'));
    if (/Add at start/.test(tr)) fail(`${tag}: transition panel ${tr}`);
    async function code() {
      const box = await p.locator('#preview-canvas').boundingBox();
      const png = await p.screenshot({ clip: box });
      return p.evaluate(async b => {
        const bin = atob(b), u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
        const bm = await createImageBitmap(new Blob([u], { type: 'image/png' }));
        const c = new OffscreenCanvas(bm.width, bm.height), g = c.getContext('2d'); g.drawImage(bm, 0, 0);
        const fw = Math.min(bm.width, bm.height * 16 / 9), fh = fw * 9 / 16, x0 = (bm.width - fw) / 2, y0 = (bm.height - fh) / 2;
        let code = 0; for (let k = 0; k < 7; k++) if (g.getImageData(x0 + (k + 0.5) * fw / 7, y0 + fh * 0.3, 1, 1).data[0] > 140) code |= 1 << k;
        return code;
      }, png.toString('base64'));
    }
    const done = n => p.waitForFunction(n => { const st = Gfx.fx.states.get(Store.project.clips[1].id); return st && st.shown && st.shown.startsWith((n - 45) + '|') && !st.filling; }, n, { timeout: 15000 }).catch(() => {});
    const ex = await p.evaluate(async () => (await __analyze((await Export.run({ cancelled: false, progress() {} }, { bitrate: 4e6 })).blob)).frames.map(f => f.code));
    if (!(ex.length === 90 && ex[45] === 44 && ex.slice(0, 45).every((c, n) => c === n))) fail(`${tag}: export frames ${ex}`);
    const pv = [];
    for (const n of [45, 60, 89, 50]) {
      await p.evaluate(n => Engine.setTime(n / 30), n);
      await done(n); await p.waitForTimeout(150);
      pv.push([n, await code()]);
    }
    if (!pv.every(([n, c]) => c === ex[n])) fail(`${tag}: preview ${JSON.stringify(pv)} export ${ex.slice(45)}`);
    await p.evaluate(() => Engine.setTime(1.5)); await done(45);
    await p.click('[data-action="play"]');
    const lag = await p.evaluate(async () => { const id = Store.project.clips[1].id, out = [];
      for (let i = 0; i < 12; i++) { await new Promise(r => setTimeout(r, 100)); const st = Gfx.fx.states.get(id); out.push(Math.round(Engine.time * 30) - 45 - parseInt(st.shown)); } return out; });
    await p.click('[data-action="play"]');
    if (Math.max(...lag.slice(3)) > 3) fail(`${tag}: playback lags the clock: ${lag}`);
    console.log(`${tag}: preview ${pv.map(x => x.join('->')).join(' ')} = export; frame 0 = the clip before's last; lag ${Math.max(...lag.slice(3))} frames`);
    if (w === 1280) {
      // A chain: a second Datamosh clip right after the first starts from its moshed last frame; the first
      // clip's Add at end is hidden.
      const chain = await p.evaluate(async () => {
        const b = Store.project.clips[1]; b.outPoint = 2.25;
        const c = Store.makeClip({ type: 'video', mediaId: b.mediaId, trackId: 'V1', start: 2.25, inPoint: 0.2, outPoint: 0.95 });
        c.effect = Fx.make('datamosh', 'm2'); Store.project.clips.push(c); Store.commit('chain'); Store.select(b.id);
        const f = (await __analyze((await Export.run({ cancelled: false, progress() {} }, { bitrate: 4e6 })).blob)).frames.map(f => f.code);
        return { f, tr: [...document.querySelectorAll('[data-panel="transition"] button')].map(b => b.textContent).join('|') };
      });
      if (!(chain.f.length >= 89 && chain.f[67] === chain.f[68] && chain.f[45] === 44)) fail(`datamosh chain ${chain.f}`);
      if (/Add at end/.test(chain.tr)) fail(`datamosh chain: transition panel ${chain.tr}`);
      else console.log(`datamosh chain: the second clip starts on the first one's moshed last frame (${chain.f[67]})`);
    }
    if (errors.length) fail(`${tag}: errors ${errors.join(' | ')}`);
    await ctx.close();
  }
}

// Mosh in Time Map and Slit Scan (v1.7): turned on from the Effects panel (the Mosh switch; a Mosh preset for
// Slit Scan); the shared proxy encodes; preview = export frame for frame; a seek gives the picture of
// playback from the start; playback keeps up; both layouts.
if (+version.split('.')[0] > 1 || (+version.split('.')[0] === 1 && +version.split('.')[1] >= 7)) {
  const media = readFileSync(resolve('tools/testmedia.js'), 'utf8');
  for (const [w, h] of [[1280, 800], [390, 844]]) for (const kind of ['timemap', 'slitscan']) {
    const tag = `mosh ${kind} ${w}x${h}`;
    const ctx = await browser.newContext({ viewport: { width: w, height: h } });
    const p = await ctx.newPage();
    const errors = []; p.on('pageerror', e => errors.push(e.message)); p.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
    await p.goto(full); await p.waitForTimeout(300);
    await p.addScriptTag({ content: media });
    await p.evaluate(async () => {
      Object.assign(Store.project.settings, { width: 640, height: 360 }); Store.commit('x');
      await Timeline.importFiles([await __gen({ secs: 3, audio: false })]);
      Store.select(Store.project.clips[0].id); Engine.setTime(1);
    });
    await p.waitForTimeout(300);
    const head = p.locator('#dp-head-effects'); await head.scrollIntoViewIfNeeded();
    if (await head.getAttribute('aria-expanded') !== 'true') await head.click();
    await p.locator(`[data-panel="effects"] [data-act="fx-add"] button:has-text("${kind === 'timemap' ? 'Time Map' : 'Slit Scan'}")`).click();
    await p.waitForTimeout(200);
    if (kind === 'timemap') {
      // A radial map, Max delay 20, then the Mosh switch in the Mosh group.
      await p.evaluate(() => { const c = Store.project.clips[0]; c.effect.params.map.type = 'radial'; c.effect.params.maxDelay = 20; Store.commit('map'); });
      await p.waitForTimeout(200);
      const g = p.locator('[data-panel="effects"] .fx-group[data-group="splice"]');
      await g.locator('summary').click();
      await g.locator('[data-act="fx-mosh"] button').click();
    } else {
      await p.selectOption('[data-panel="effects"] select[aria-label="Preset"]', 'moshtrail');
    }
    await p.waitForTimeout(200);
    const on = await p.evaluate(() => { const c = Store.project.clips[0]; return [c.effect.kind, Fx.spliceOn(c), c.effect.mosh.refresh].join(); });
    if (on !== `${kind},true,0.03`) fail(`${tag}: Mosh on ${on}`);
    await p.waitForFunction(() => { const e = document.querySelector('[data-panel="effects"] [data-act="mosh-status"]'); return e && /Mosh ready/.test(e.textContent); }, null, { timeout: 30000 }).catch(() => fail(`${tag}: proxy not ready`));
    // Preview: the moshed picture of frames 1..80 in order, then seeks (the checkpoints) give the same.
    const seq = await p.evaluate(async () => {
      const c = Store.project.clips[0], sum = u => { let s = 0; for (let i = 0; i < u.length; i += 7) s = (s * 31 + u[i]) >>> 0; return s; };
      const out = [], t0 = performance.now();
      for (let k = 0; k <= 80; k++) out.push(sum(await Gfx.fx.testMosh(c, k)));
      const stepMs = (performance.now() - t0) / 81;
      const seeks = [];
      for (const k of [75, 12, 30, 59, 0, 31]) seeks.push(sum(await Gfx.fx.testMosh(c, k)) === out[k]);
      return { distinct: new Set(out).size, seeks, cps: (await Gfx.fx.testCheckpoints(c)).frames.join(','), stepMs: Math.round(stepMs) };
    });
    if (seq.seeks.some(x => !x) || seq.distinct < 60 || seq.cps !== '0,30,60') fail(`${tag}: seeks ${JSON.stringify(seq)}`);
    // Preview = export: the frame code of the bars, read from the preview and from the exported file.
    async function code() {
      const box = await p.locator('#preview-canvas').boundingBox();
      const png = await p.screenshot({ clip: box });
      return p.evaluate(async b => {
        const bin = atob(b), u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
        const bm = await createImageBitmap(new Blob([u], { type: 'image/png' }));
        const c = new OffscreenCanvas(bm.width, bm.height), g = c.getContext('2d'); g.drawImage(bm, 0, 0);
        const fw = Math.min(bm.width, bm.height * 16 / 9), fh = fw * 9 / 16, x0 = (bm.width - fw) / 2, y0 = (bm.height - fh) / 2;
        let code = 0; for (let k = 0; k < 7; k++) if (g.getImageData(x0 + (k + 0.5) * fw / 7, y0 + fh * 0.3, 1, 1).data[0] > 140) code |= 1 << k;
        return code;
      }, png.toString('base64'));
    }
    const ex = await p.evaluate(async () => (await __analyze((await Export.run({ cancelled: false, progress() {} }, { bitrate: 8e6 })).blob)).frames.map(f => f.code));
    const pv = [];
    for (const n of [20, 45, 70, 33]) {
      await p.evaluate(n => Engine.setTime(n / 30), n);
      await p.waitForFunction(n => { const i = Gfx.fx.info(Store.project.clips[0]); return i && i.shown === n; }, n, { timeout: 20000 }).catch(() => {});
      await p.waitForTimeout(200);
      pv.push([n, await code()]);
    }
    if (ex.length !== 90 || !pv.every(([n, c]) => c === ex[n])) fail(`${tag}: preview ${JSON.stringify(pv)} export ${ex}`);
    if (shots) await p.screenshot({ path: `${shots}/v${version}-mosh-${kind}-${w}x${h}.png` });
    // Playback: the moshed picture follows the clock. Each mosh step is sequential GPU + worker work: when a
    // step takes more than 3/4 of a frame (software GL here: ~25 ms at 30 fps) the preview cannot keep up, and
    // then it must still move on steadily (at least half the clock's speed).
    await p.evaluate(() => Engine.setTime(0.5));
    await p.waitForFunction(() => { const i = Gfx.fx.info(Store.project.clips[0]); return i && i.shown === 15; }, null, { timeout: 20000 }).catch(() => {});
    await p.click('[data-action="play"]');
    const lag = await p.evaluate(async () => { const id = Store.project.clips[0], out = [];
      for (let i = 0; i < 12; i++) { await new Promise(r => setTimeout(r, 100)); const inf = Gfx.fx.info(id); out.push([Math.round(Engine.time * 30), inf.shown]); } return out; });
    await p.click('[data-action="play"]');
    const lags = lag.map(([t, s]) => t - s), maxLag = Math.max(...lags.slice(3));
    const rate = (lag[11][1] - lag[2][1]) / Math.max(1, lag[11][0] - lag[2][0]);
    const fast = seq.stepMs <= 25;
    if (fast ? maxLag > 8 : rate < 0.5) fail(`${tag}: playback lags the clock (${seq.stepMs} ms a step): ${lags}`);
    console.log(`${tag}: seeks exact (checkpoints ${seq.cps}); preview ${pv.map(x => x.join('->')).join(' ')} = export; ${seq.stepMs} ms a mosh step; playback lag ${maxLag} frames, ${Math.round(rate * 100)}% of real time`);
    if (errors.length) fail(`${tag}: errors ${errors.join(' | ')}`);
    await ctx.close();
  }
}

// Asciify (v1.8): added from the Effects panel; the panel is built from the engine's parameter list (groups,
// hidden controls, a preset, Reset, Surprise me); preview = export frame for frame (Pixelate keeps the code
// bars readable); playback keeps up; Clear is transparent over V1; both layouts.
if (+version.split('.')[0] > 1 || (+version.split('.')[0] === 1 && +version.split('.')[1] >= 8)) {
  const media = readFileSync(resolve('tools/testmedia.js'), 'utf8');
  for (const [w, h] of [[1280, 800], [390, 844]]) {
    const tag = `asciify ${w}x${h}`;
    const ctx = await browser.newContext({ viewport: { width: w, height: h } });
    const p = await ctx.newPage();
    const errors = []; p.on('pageerror', e => errors.push(e.message)); p.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
    await p.goto(full); await p.waitForTimeout(300);
    await p.addScriptTag({ content: media });
    await p.evaluate(async () => {
      Object.assign(Store.project.settings, { width: 640, height: 360 }); Store.commit('x');
      await Timeline.importFiles([await __gen({ secs: 3, audio: false })]);
      Store.select(Store.project.clips[0].id);
    });
    await p.waitForTimeout(300);
    const head = p.locator('#dp-head-effects'); await head.scrollIntoViewIfNeeded();
    if (await p.getAttribute('[data-panel="effects"]', 'data-open') === null) await head.click();
    await p.locator('[data-panel="effects"] [data-act="fx-add"] button:has-text("Asciify")').click();
    await p.waitForTimeout(300);
    const kind = await p.evaluate(() => { const c = Store.project.clips[0]; return c.effect && c.effect.kind + ':' + c.effect.on; });
    if (kind !== 'asciify:true') fail(`${tag}: Add effect ${kind}`);
    const groups = await p.locator('[data-panel="effects"] details.fx-group').count();
    if (groups !== 6) fail(`${tag}: ${groups} groups, want 6`);
    // Open the Glyph and Color groups; a hidden control appears when its setting needs it.
    await p.evaluate(() => { for (const d of document.querySelectorAll('[data-panel="effects"] details.fx-group')) if (d.dataset.group === 'asc-glyph' || d.dataset.group === 'asc-colour') if (!d.open) d.querySelector('summary').click(); });
    await p.waitForTimeout(100);
    const vis = () => p.evaluate(() => { const s = document.querySelector('[data-panel="effects"] input[aria-label="Second color"]'); return !!s && !s.closest('[hidden]') && s.closest('label').offsetParent !== null; });
    if (await vis()) fail(`${tag}: Second color shown with a flat background`);
    await p.selectOption('[data-panel="effects"] select[aria-label="Type"]', 'grad');
    await p.waitForTimeout(100);
    if (!await vis()) fail(`${tag}: Second color hidden with a gradient`);
    await p.selectOption('[data-panel="effects"] select[aria-label="Preset"]', 'matrix-rain');
    await p.waitForTimeout(100);
    const look = await p.evaluate(() => Store.project.clips[0].effect.params.charset);
    if (shots) await p.screenshot({ path: `${shots}/v${version}-asciify-${w}x${h}.png` });
    await p.click('[data-panel="effects"] [data-act="asc-reset"] button:has-text("Reset to defaults")');
    await p.waitForTimeout(100);
    const reset = await p.evaluate(() => JSON.stringify(Store.project.clips[0].effect.params) === JSON.stringify(Fx.DEFAULTS.asciify()));
    if (!reset) fail(`${tag}: Reset to defaults`);
    await p.click('[data-panel="effects"] [data-act="asc-reset"] button:has-text("Surprise me")');
    await p.waitForTimeout(100);
    const surprise = await p.evaluate(() => JSON.stringify(Store.project.clips[0].effect.params) !== JSON.stringify(Fx.DEFAULTS.asciify()));
    if (!surprise) fail(`${tag}: Surprise me changed nothing`);
    const undo = await p.evaluate(() => { Store.undo(); return JSON.stringify(Store.project.clips[0].effect.params) === JSON.stringify(Fx.DEFAULTS.asciify()); });
    if (!undo) fail(`${tag}: Surprise me is not one undo step`);
    console.log(`${tag}: panel (6 groups, shown/hidden controls, preset ${look}, Reset, Surprise me, undo)`);
    // Pixelate with fine cells: the 7 code bars stay readable, so the frame number can be read back.
    await p.evaluate(() => { Object.assign(Store.project.clips[0].effect.params, Fx.DEFAULTS.asciify(), { mode: 'pixel', cols: 140 }); Store.commit('fx'); });
    async function code() {
      const box = await p.locator('#preview-canvas').boundingBox();
      const png = await p.screenshot({ clip: box });
      return p.evaluate(async b => {
        const bin = atob(b), u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
        const bm = await createImageBitmap(new Blob([u], { type: 'image/png' }));
        const c = new OffscreenCanvas(bm.width, bm.height), g = c.getContext('2d'); g.drawImage(bm, 0, 0);
        const fw = Math.min(bm.width, bm.height * 16 / 9), fh = fw * 9 / 16, x0 = (bm.width - fw) / 2, y0 = (bm.height - fh) / 2;
        let code = 0; for (let k = 0; k < 7; k++) if (g.getImageData(x0 + (k + 0.5) * fw / 7, y0 + fh * 0.3, 1, 1).data[0] > 100) code |= 1 << k;
        return code;
      }, png.toString('base64'));
    }
    const pv = [];
    for (const n of [5, 12, 40, 70, 30]) {
      await p.evaluate(n => Engine.setTime(n / 30), n);
      await p.waitForFunction(n => { const st = Gfx.fx.states.get(Store.project.clips[0].id); return st && st.k === n; }, n, { timeout: 10000 }).catch(() => {});
      await p.waitForTimeout(150);
      pv.push([n, await code()]);
    }
    if (!pv.every(([n, c]) => c === n)) fail(`${tag}: preview frames ${JSON.stringify(pv)}`);
    await p.evaluate(() => Engine.setTime(0));
    await p.click('[data-action="play"]');
    const lag = await p.evaluate(async () => { const st = Gfx.fx.states.get(Store.project.clips[0].id), out = [];
      for (let i = 0; i < 15; i++) { await new Promise(r => setTimeout(r, 100)); out.push(Math.round(Engine.time * 30) - st.k); } return out; });
    await p.click('[data-action="play"]');
    if (Math.max(...lag.slice(3)) > 3) fail(`${tag}: playback lags the clock: ${lag}`);
    const ex = await p.evaluate(async () => (await __analyze((await Export.run({ cancelled: false, progress() {} }, { bitrate: 4e6 })).blob)).frames.map(f => f.code));
    if (!(ex.length === 90 && ex.every((c, n) => c === n))) fail(`${tag}: export frames ${ex}`);
    if (!pv.every(([n, c]) => c === ex[n])) fail(`${tag}: preview and export differ ${JSON.stringify(pv)}`);
    console.log(`${tag}: preview ${pv.map(x => x.join('->')).join(' ')} = export; lag ${Math.max(...lag.slice(3))} frames`);
    if (w === 1280) {
      // Clear background on V2 over the plain clip on V1: halftone dots on a transparent ground, so V1 shows.
      const clear = await p.evaluate(async () => {
        const a = Store.project.clips[0], b = JSON.parse(JSON.stringify(a)); a.effect = null;
        b.id = 'asc-v2'; b.trackId = 'V2'; b.effect = Fx.make('asciify', 'e3'); Object.assign(b.effect.params, { mode: 'halftone', bgMode: 'none', cols: 40 });
        Store.project.clips.push(b); Store.commit('clear');
        const r = await __analyze((await Export.run({ cancelled: false, progress() {} }, { bitrate: 4e6 })).blob);
        return r.frames.map(f => f.code);
      });
      // V1 shows through, so every frame's code reads (the dots only add light where V1 is bright).
      const bad = clear.filter((c, n) => c !== n);
      if (clear.length !== 90 || bad.length > 9) fail(`asciify Clear over V1: ${clear}`);
      else console.log(`asciify: Clear shows V1 through (${90 - bad.length}/90 frames read exactly)`);
    }
    if (errors.length) fail(`${tag}: errors ${errors.join(' | ')}`);
    await ctx.close();
  }
}

// Effects stack into Datamosh (v1.8.1): a Datamosh clip after a Time Map clip starts from the Time Map's last
// picture (its 10-frame delay), after an Asciify clip from the ASCII picture; preview = export; the reference
// is kept when scrubbing away and back, and remade when the clip before changes.
if (+version.split('.')[0] > 1 || (+version.split('.')[0] === 1 && (+version.split('.')[1] > 8 || (+version.split('.')[1] === 8 && +version.split('.')[2] >= 1)))) {
  const media = readFileSync(resolve('tools/testmedia.js'), 'utf8');
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const p = await ctx.newPage();
  const errors = []; p.on('pageerror', e => errors.push(e.message)); p.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  await p.goto(full); await p.waitForTimeout(300);
  await p.addScriptTag({ content: media });
  const r = await p.evaluate(async () => {
    Object.assign(Store.project.settings, { width: 640, height: 360 }); Store.commit('x');
    await Timeline.importFiles([await __gen({ secs: 3, audio: false })]);
    const a = Store.project.clips[0]; a.outPoint = 1.5;
    a.effect = Fx.make('timemap', 'ea'); Object.assign(a.effect.params, { maxDelay: 10, frameBlend: false });
    a.effect.params.map.type = 'corners'; a.effect.params.map.params = { corners: { tl: 1, tr: 1, bl: 1, br: 1 } };
    const b = Store.makeClip({ type: 'video', mediaId: a.mediaId, trackId: 'V1', start: 1.5, inPoint: 1.5, outPoint: 3 });
    b.effect = Fx.make('datamosh', 'eb'); Store.project.clips.push(b); Store.commit('b');
    const ex = async () => (await __analyze((await Export.run({ cancelled: false, progress() {} }, { bitrate: 4e6 })).blob)).frames.map(f => f.code);
    const out = {};
    out.tm = (await ex()).slice(43, 47);                          // 33 34 | 34 (the Time Map's last picture)
    // Preview: seek onto the Datamosh clip, away, and back: the same reference entry (not made again).
    const sh = async t => { Engine.setTime(t); for (let i = 0; i < 100; i++) { await new Promise(r => setTimeout(r, 50)); const st = Gfx.fx.states.get(b.id); if (st && st.shown && st.shown.startsWith(Math.round((t - 1.5) * 30) + '|') && !st.filling) break; } };
    await sh(1.5);
    const e1 = [...Mosh.refs.values()];
    await sh(0.3); await sh(2.5); await sh(1.5);
    const e2 = [...Mosh.refs.values()];
    out.kept = e1.length > 0 && e1.every(x => e2.includes(x));
    // The clip before changes (Max delay 5): a new reference.
    a.effect.params.maxDelay = 5; Store.commit('d5');
    out.d5 = (await ex()).slice(44, 46);                          // 39 | 39
    // Asciify before (Pixelate, inverted): the reference is the inverted picture of frame 44.
    a.effect = Fx.make('asciify', 'ec'); Object.assign(a.effect.params, { mode: 'pixel', cols: 140, invert: true }); Store.commit('asc');
    out.asc = (await ex()).slice(44, 46);                         // 83 | 83 (127 - 44)
    out.hidden = Fx.hiddenOpen;
    await new Promise(r => setTimeout(r, 5500));
    out.hiddenLater = Fx.hiddenOpen;
    return out;
  });
  const okTm = r.tm[0] === 33 && r.tm[1] === 34 && r.tm[2] === 34;
  if (!okTm) fail(`stack: Time Map then Datamosh ${r.tm}`);
  if (!r.kept) fail('stack: the reference was made again after scrubbing');
  if (!(r.d5[0] === 39 && r.d5[1] === 39)) fail(`stack: changed clip before ${r.d5}`);
  if (!(r.asc[0] === 83 && r.asc[1] === 83)) fail(`stack: Asciify then Datamosh ${r.asc}`);
  if (r.hiddenLater) fail('stack: the hidden renderer stays open');
  console.log(`stack: Datamosh after Time Map starts on its picture (${r.tm}), after a change (${r.d5}), after Asciify (${r.asc}); reference kept across scrubbing; hidden renderer closes`);
  if (errors.length) fail(`stack: errors ${errors.join(' | ')}`);
  await ctx.close();
}

// Effects stack (v1.8.2): Fill from previous clip reads the clip before's effect picture (inverted Asciify);
// in a transition the effect plays through the clips' handles (the incoming clip's frames before its start,
// the outgoing clip's frames after its end), paused and playing, preview = export; a Datamosh clip's proxy
// covers its frames after its end in a transition.
if (+version.split('.')[0] > 1 || (+version.split('.')[0] === 1 && (+version.split('.')[1] > 8 || (+version.split('.')[1] === 8 && +version.split('.')[2] >= 2)))) {
  const media = readFileSync(resolve('tools/testmedia.js'), 'utf8');
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const p = await ctx.newPage();
  const errors = []; p.on('pageerror', e => errors.push(e.message)); p.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  await p.goto(full); await p.waitForTimeout(300);
  await p.addScriptTag({ content: media });
  const r = await p.evaluate(async () => {
    Object.assign(Store.project.settings, { width: 640, height: 360 }); Store.commit('x');
    await Timeline.importFiles([await __gen({ secs: 3, audio: false })]);
    const a = Store.project.clips[0]; a.outPoint = 1.5;
    const b = Store.makeClip({ type: 'video', mediaId: a.mediaId, trackId: 'V1', start: 1.5, inPoint: 2.0, outPoint: 3 });
    Store.project.clips.push(b); Store.commit('b');
    const ex = async () => (await __analyze((await Export.run({ cancelled: false, progress() {} }, { bitrate: 4e6 })).blob)).frames.map(f => f.code);
    const wait = ms => new Promise(r => setTimeout(r, ms));
    const out = {};
    a.effect = Fx.make('asciify', 'ea'); Object.assign(a.effect.params, { mode: 'pixel', cols: 140, invert: true });
    b.effect = Fx.make('timemap', 'eb'); Object.assign(b.effect.params, { maxDelay: 10, frameBlend: false });
    b.effect.params.map.type = 'corners'; b.effect.params.map.params = { corners: { tl: 1, tr: 1, bl: 1, br: 1 } };
    Store.commit('fill');
    out.fill = (await ex()).slice(45, 57);
    // Transition handles: read each effect's own output (the code bars of its picture).
    a.effect = null; b.effect = null; Store.commit('x');
    Timeline.ops.addTransition(Store.project, b.id, 'start'); Store.commit('tr');
    Store.project.transitions[0].duration = 1; Store.commit('w');
    const read = (c, t) => { const o = Gfx.fx.readOut(c, t); if (!o) return null; let code = 0; const y = Math.floor(o.h * 0.3);
      for (let k = 0; k < 7; k++) { const x = Math.floor((k + 0.5) * o.w / 7); if (o.rgba[(y * o.w + x) * 4] > 100) code |= 1 << k; } return code; };
    const want = (c, t) => Math.round((Engine.sourceTime(c, t)) * 30);
    out.bad = [];
    for (const kind of ['asciify', 'timemap', 'slitscan']) {
      for (const c of [a, b]) { c.effect = Fx.make(kind, 'e' + kind + c.id);
        if (kind === 'asciify') Object.assign(c.effect.params, { mode: 'pixel', cols: 140 });
        else if (kind === 'timemap') c.effect.params.maxDelay = 0;
        else c.effect.params.time = false; }
      Store.commit('k');
      for (const t of [1.1, 1.3, 1.6, 1.9]) {
        Engine.setTime(t); await wait(1500);
        const T = Engine.time;
        // Asciify and Time Map (no delay): the picture's code. Slit Scan: the frame it shows.
        for (const c of [a, b]) {
          const st = Gfx.fx.states.get(c.id), k = Math.round((T - c.start) * 30);
          const got = kind === 'slitscan' ? st && st.shownK : read(c, T), w = kind === 'slitscan' ? k : want(c, T);
          if (got !== w) out.bad.push(`${kind} ${c === a ? 'out' : 'in'} t=${T.toFixed(2)}: ${got} want ${w}`);
        }
      }
    }
    // Playing through the transition (Time Map on both): each clip's shown frame keeps up.
    for (const c of [a, b]) { c.effect = Fx.make('timemap', 'p' + c.id); c.effect.params.maxDelay = 0; }
    Store.commit('p');
    Engine.setTime(0.9); await wait(800); Engine.play();
    const lag = [];
    for (let i = 0; i < 12; i++) { await wait(100); const f = Math.round(Engine.time * 30); const vis = Engine.visibleClips(Engine.time); for (const c of [a, b]) { const st = Gfx.fx.states.get(c.id); if (st && vis.some(x => x.id === c.id)) lag.push(f - Math.round(c.start * 30) - st.shownK); } }
    Engine.pause();
    out.lag = Math.max(...lag.slice(-3)); out.peak = Math.max(...lag); out.lags = lag.join();
    // Datamosh on the outgoing clip: its proxy covers the 15 frames after its end.
    a.effect = Fx.make('datamosh', 'dm'); b.effect = null; Store.commit('dm');
    await Mosh.ready(a); out.moshFrames = Mosh.status(a).frames;
    return out;
  });
  if (r.fill.join() !== '92,91,90,89,88,87,86,85,84,83,60,61') fail(`stack: fill from the effect of the clip before ${r.fill}`);
  if (r.bad.length) fail(`stack: transition handles ${r.bad.join(' | ')}`);
  // The incoming clip's effect starts when the transition does: a short catch-up (at most 15 frames on
  // software GL), then it keeps up (the last readings within 3 frames).
  if (r.lag > 3 || r.peak > 15) fail(`stack: playing through a transition lags ${r.lag}, peak ${r.peak} (${r.lags})`);
  if (r.moshFrames !== 60) fail(`stack: Datamosh proxy frames ${r.moshFrames}, want 45 + 15`);
  console.log(`stack: fill reads the Asciify picture (${r.fill.slice(0, 4)}...), effects play through transition handles (Asciify, Time Map, Slit Scan; lag ${r.lags}), Datamosh proxy ${r.moshFrames} frames`);
  if (errors.length) fail(`stack 1.8.2: errors ${errors.join(' | ')}`);
  await ctx.close();
}

// Export saving (v1.6.1): a phone gets no save-as picker, and Download gives the whole file; on desktop the
// picked file is written; a picked file that cannot be written is removed and the export downloaded.
// Vertical layout: the track columns are mirrored (V1 left of V2).
if (+version.split('.')[0] > 1 || (+version.split('.')[0] === 1 && (+version.split('.')[1] > 6 || (+version.split('.')[1] === 6 && +version.split('.')[2] >= 1)))) {
  const media = readFileSync(resolve('tools/testmedia.js'), 'utf8');
  const setup = async ctx => {
    const p = await ctx.newPage();
    const errors = []; p.on('pageerror', e => errors.push(e.message));
    await p.goto(full); await p.waitForTimeout(300);
    await p.addScriptTag({ content: media });
    await p.evaluate(async () => { Object.assign(Store.project.settings, { width: 640, height: 360 }); Store.commit('x'); await Timeline.importFiles([await __gen({ secs: 1, audio: true })]); });
    return { p, errors };
  };
  const exportNow = async p => {
    await p.locator('[role="dialog"] button:has-text("Export")').last().click();
    await p.waitForFunction(() => Export.last && (Export.last.blob || Export.last.error), null, { timeout: 60000 });
    await p.waitForTimeout(300);
  };
  {
    const ctx = await browser.newContext({ ...devices['Pixel 7'], acceptDownloads: true });
    const { p, errors } = await setup(ctx);
    await p.evaluate(() => { window.__picked = 0; window.showSaveFilePicker = async () => { __picked++; throw new Error('picker'); }; Export.open(); });
    await exportNow(p);
    const [dl] = await Promise.all([p.waitForEvent('download'), p.locator('[role="dialog"] button:has-text("Download")').click()]);
    const size = readFileSync(await dl.path()).length, want = await p.evaluate(() => Export.last.blob.size), picked = await p.evaluate(() => __picked);
    if (!(want > 1000 && size === want && picked === 0)) fail(`phone export: downloaded ${size} of ${want} bytes, picker ${picked}`);
    else console.log(`phone export: no picker, Download gives the whole file (${size} bytes)`);
    if (errors.length) fail('phone export errors ' + errors.join(' | '));
    await ctx.close();
  }
  for (const refuse of [false, true]) {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, acceptDownloads: true });
    const { p, errors } = await setup(ctx);
    await p.evaluate(refuse => {
      window.__file = { bytes: 0, removed: false };
      window.showSaveFilePicker = async () => ({
        async createWritable() { if (refuse) throw new DOMException('not allowed', 'NotAllowedError'); return new WritableStream({ write(c) { __file.bytes += c.byteLength; } }); },
        async remove() { __file.removed = true; }
      });
      Export.open();
    }, refuse);
    const dlP = refuse ? p.waitForEvent('download', { timeout: 60000 }) : null;
    await exportNow(p);
    const r = await p.evaluate(() => ({ ...__file, blob: Export.last.blob.size }));
    if (refuse) {
      const size = readFileSync(await (await dlP).path()).length;
      if (!(r.removed && r.bytes === 0 && size === r.blob)) fail(`desktop export, write refused: ${JSON.stringify(r)} downloaded ${size}`);
      else console.log('desktop export, write refused: the empty file removed, downloaded instead');
    } else if (!(r.bytes === r.blob && !r.removed)) fail(`desktop export to the picked file: ${JSON.stringify(r)}`);
    else console.log(`desktop export: written to the picked file (${r.bytes} bytes)`);
    if (errors.length) fail('desktop export errors ' + errors.join(' | '));
    await ctx.close();
  }
  {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const { p } = await setup(ctx);
    await p.waitForTimeout(300);
    const order = await p.evaluate(() => [...document.querySelectorAll('.tl-head')].map(h => [h.textContent.trim().slice(0, 2), h.getBoundingClientRect().left]).sort((a, b) => a[1] - b[1]).map(x => x[0]).join());
    if (order !== 'V1,V2') fail(`vertical track columns ${order}`);
    else console.log('vertical layout: V1 left of V2');
    await ctx.close();
  }
}

// Mosh checkpoints compressed (v1.6.5): a 6 s Datamosh clip decoded in order keeps a checkpoint every 30 frames,
// smaller than the raw pictures; seeks back and forth give the same pixels as decoding in order.
{
  const [a, b, c] = version.split('.').map(Number);
  if (a > 1 || (a === 1 && (b > 6 || (b === 6 && c >= 5)))) {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const p = await ctx.newPage();
    const errors = []; p.on('pageerror', e => errors.push(e.message)); p.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
    await p.goto(full); await p.waitForTimeout(300);
    await p.addScriptTag({ content: readFileSync(resolve('tools/testmedia.js'), 'utf8') });
    const r = await p.evaluate(async () => {
      Object.assign(Store.project.settings, { width: 640, height: 360 }); Store.commit('x');
      await Timeline.importFiles([await __gen({ secs: 6, audio: false })]);
      const c = Store.project.clips[0]; c.effect = Fx.make('datamosh', 'm'); Store.commit('m');
      await Mosh.ready(c);
      const dec = Mosh.decoder(), sum = r => { let s = 0; const u = new Uint8Array(r.rgba); for (let i = 0; i < u.length; i += 61) s = (s * 31 + u[i]) >>> 0; return s; };
      const seq = [];
      for (let k = 0; k < 180; k++) seq.push(sum(await dec.render(c, k)));
      const info = await dec.checkpoints(c.id);
      const seeks = [];
      for (const k of [95, 31, 150, 0, 61, 179, 7]) seeks.push(sum(await dec.render(c, k)) === seq[k]);
      dec.dispose();
      return { frames: info.frames.join(), bytes: info.bytes, raw: info.raw, seeks };
    });
    if (r.frames !== '0,30,60,90,120,150' || !(r.bytes < r.raw / 2) || !r.seeks.every(Boolean)) fail(`mosh checkpoints ${JSON.stringify(r)}`);
    else console.log(`mosh checkpoints: ${r.frames}, ${Math.round(r.bytes / 1024)} KB compressed (raw ${Math.round(r.raw / 1024)} KB); seeks exact`);
    if (errors.length) fail('mosh checkpoints errors ' + errors.join(' | '));
    await ctx.close();
  }
}

// Startup (v1.8.6): only the Project panel is open; frame rates are listed in order; the Snap button shows
// the letters S N / A P.
if (+version.split('.')[0] > 1 || (+version.split('.')[0] === 1 && (+version.split('.')[1] > 8 || (+version.split('.')[1] === 8 && +version.split('.')[2] >= 6)))) {
  for (const [w, h] of [[1280, 800], [390, 844]]) {
    const { p, ctx, errors } = await page(full, { width: w, height: h });
    const r = await p.evaluate(() => ({
      open: [...document.querySelectorAll('.dp[data-open]')].filter(x => !x.hidden).map(x => x.dataset.panel).join(),
      fps: [...document.querySelectorAll('#pj-fps option')].map(o => o.textContent).join(),
      snap: (b => b ? b.textContent + ':' + b.getAttribute('aria-pressed') : '')(document.querySelector('#app-toggles [data-pref="snap"]'))
    }));
    if (r.open !== 'project') fail(`startup ${w}x${h}: open panels ${r.open}`);
    if (r.fps !== '23.976,24,25,29.97,30,50,59.94,60') fail(`startup ${w}x${h}: frame rates ${r.fps}`);
    if (r.snap !== 'Snapping:true') fail(`startup ${w}x${h}: Snapping setting ${r.snap}`);
    if (shots) await p.screenshot({ path: `${shots}/v${version}-startup-${w}x${h}.png` });
    console.log(`startup ${w}x${h}: open ${r.open}; frame rates ${r.fps}; snap ${r.snap}`);
    if (errors.length) fail(`startup ${w}x${h}: errors ${errors.join(' | ')}`);
    await ctx.close();
  }
}

// Export frees the preview (v1.8.7): while it runs the preview's media elements have no source and nothing is
// drawn; after it the preview draws again. A file that can no longer be read fails with a message that says so.
if (+version.split('.')[0] > 1 || (+version.split('.')[0] === 1 && (+version.split('.')[1] > 8 || (+version.split('.')[1] === 8 && +version.split('.')[2] >= 7)))) {
  const { p, ctx, errors } = await page(full, { width: 1280, height: 800 });
  await p.addScriptTag({ content: readFileSync(resolve('tools/testmedia.js'), 'utf8') });
  const r = await p.evaluate(async () => {
    Object.assign(Store.project.settings, { width: 320, height: 180 }); Store.commit('x');
    await Timeline.importFiles([await __gen({ secs: 2 }), await __gen({ secs: 1, audio: false })]);
    Engine.setTime(0.5); await new Promise(r => setTimeout(r, 600));
    const before = Engine.pools.video.filter(e => e.el.getAttribute('src')).length;
    let during = null;
    const res = await Export.run({ cancelled: false, progress() { if (!during) during = { suspended: Engine.suspended, srcs: Engine.pools.video.concat(Engine.pools.audio).filter(e => e.el.getAttribute('src')).length }; } }, { bitrate: 2e6 });
    const f0 = Engine.stats.frames; Engine.setTime(1.2); await new Promise(r => setTimeout(r, 600));
    const after = { suspended: Engine.suspended, drew: Engine.stats.frames > f0, srcs: Engine.pools.video.filter(e => e.el.getAttribute('src')).length };
    // An unreadable file: its bytes cannot be read and its element cannot open it.
    const m = Media.get(Store.project.clips[0].mediaId), keep = { blob: m.blob, url: m.url };
    m.blob = { size: keep.blob.size, type: keep.blob.type, slice: () => ({ arrayBuffer: () => Promise.reject(new Error('NotReadableError')) }) };
    m.url = 'blob:null/00000000-0000-0000-0000-000000000000';
    let msg = '';
    try { await Export.run({ cancelled: false, progress() {} }, { bitrate: 2e6 }); } catch (e) { msg = e.message; }
    Object.assign(m, keep);
    return { before, during, ok: !!(res && res.blob && res.blob.size), after, msg, susp: Engine.suspended };
  });
  if (!(r.before > 0)) fail(`export frees preview: no preview element before ${JSON.stringify(r)}`);
  if (!r.during || !r.during.suspended || r.during.srcs !== 0) fail(`export frees preview: during ${JSON.stringify(r.during)}`);
  if (!r.ok || r.after.suspended || !r.after.drew || !(r.after.srcs > 0)) fail(`export frees preview: after ${JSON.stringify(r)}`);
  if (!/can no longer be read from this device/.test(r.msg) || r.susp) fail(`export unreadable file: ${r.msg} (suspended ${r.susp})`);
  console.log(`export frees preview: ${r.before} element(s) before, ${r.during && r.during.srcs} during, ${r.after.srcs} after; unreadable file: "${r.msg}"`);
  if (errors.filter(e => !/blob:null|ERR_|Failed to load/.test(e)).length) fail(`export frees preview: errors ${errors.join(' | ')}`);
  await ctx.close();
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
