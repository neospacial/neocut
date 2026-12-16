// Android phone running Opera (Samsung Galaxy A54 class): 412x915 @ 2.625, touch only, Opera UA + client
// hints, 4x CPU throttle, deviceMemory 4, no File System Access pickers, navigator.share present.
// Drives the main flow with real touch events: import through the + menu, play, Time Map, Time Map + Mosh, Asciify,
// address-bar resizes, finger scrub, rotation, export with Download and Share. Prints CPU / heap / layouts
// per state and any page errors. Screenshots go to OUT-*.png.
//   node tools/emulate-android.mjs dist/neocut-vX.Y.Z.min.html [outPrefix] [--dark]
// --dark launches with Blink's forced dark mode (Opera "dark web pages"; Samsung Internet's dark mode).
// Note: no real GPU here (SwiftShader runs GL on the CPU), so CPU numbers overstate a real phone.
import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright');
import { readFileSync, writeFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { tmpdir } from 'node:os';
const FILE = resolve(process.argv[2]), OUT = (process.argv[3] && !process.argv[3].startsWith('--')) ? process.argv[3] : tmpdir() + '/neocut-android';
const DARK = process.argv.includes('--dark');
const UA = 'Mozilla/5.0 (Linux; Android 14; SM-A546B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36 OPR/86.0.4363.80';
const args = ['--enable-unsafe-swiftshader', '--use-angle=swiftshader', '--autoplay-policy=no-user-gesture-required'];
if (DARK) args.push('--blink-settings=forceDarkModeEnabled=true');
const browser = await chromium.launch({ args });
const ctx = await browser.newContext({ viewport: { width: 412, height: 915 }, deviceScaleFactor: 2.625, isMobile: true, hasTouch: true, userAgent: UA, acceptDownloads: true });
await ctx.addInitScript(() => {
  Object.defineProperty(navigator, 'deviceMemory', { get: () => 4 });
  Object.defineProperty(navigator, 'hardwareConcurrency', { get: () => 8 });
  delete window.showSaveFilePicker; delete window.showOpenFilePicker; delete window.showDirectoryPicker;
  window.__shared = [];
  navigator.canShare = d => !!(d && d.files && d.files.length);
  navigator.share = async d => { window.__shared.push(d.files.map(f => [f.name, f.size, f.type])); };
});
const p = await ctx.newPage();
const cdp = await ctx.newCDPSession(p);
await cdp.send('Emulation.setUserAgentOverride', { userAgent: UA, platform: 'Linux armv8l', userAgentMetadata: {
  brands: [{ brand: 'Chromium', version: '130' }, { brand: 'OperaMobile', version: '86' }, { brand: 'Not?A_Brand', version: '99' }],
  fullVersion: '130.0.0.0', platform: 'Android', platformVersion: '14.0.0', architecture: '', model: 'SM-A546B', mobile: true } });
const errors = []; p.on('pageerror', e => errors.push('PAGE ' + e.message)); p.on('console', m => { if ((m.type() === 'error' || m.type() === 'warning') && !/GPU stall|willReadFrequently/.test(m.text())) errors.push(m.type() + ' ' + m.text().slice(0, 200)); });
const log = (...a) => console.log(...a);
const tp = (type, x, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
async function tapXY(x, y) { await tp('touchStart', x, y); await p.waitForTimeout(40); await tp('touchEnd'); await p.waitForTimeout(150); }
async function tap(loc) { await loc.scrollIntoViewIfNeeded(); const b = await loc.boundingBox(); if (!b) throw new Error('no box for ' + loc); await tapXY(b.x + b.width / 2, b.y + b.height / 2); }
async function metrics() { const m = Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map(x => [x.name, x.value])); return m; }
await cdp.send('Performance.enable');
async function measure(label, ms, during) {
  const a = await metrics(), t0 = Date.now(); if (during) await during(); else await p.waitForTimeout(ms); const b = await metrics(), dt = (Date.now() - t0) / 1000;
  const r = { label, cpu: +((b.TaskDuration - a.TaskDuration) / dt * 100).toFixed(1) + '%', script: +((b.ScriptDuration - a.ScriptDuration) / dt * 100).toFixed(1) + '%', layouts: Math.round((b.LayoutCount - a.LayoutCount) / dt), recalcs: Math.round((b.RecalcStyleCount - a.RecalcStyleCount) / dt), heapMB: +(b.JSHeapUsedSize / 1e6).toFixed(1), nodes: b.Nodes };
  log(JSON.stringify(r)); return r;
}

await p.goto('file://' + FILE); await p.waitForTimeout(600);
const blocked = await p.evaluate(() => { const e = document.getElementById('error-screen'); return e && !e.hidden && e.textContent.trim().slice(0, 200); });
log('error screen:', blocked || 'none', '| Env:', JSON.stringify(await p.evaluate(() => ({ mobile: /Android/.test(navigator.userAgent), dm: navigator.deviceMemory, pick: !!window.showSaveFilePicker }))));
await p.screenshot({ path: OUT + '-empty.png' });
await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
await measure('idle empty (4x CPU)', 3000);

// Import through the + menu and the file chooser.
await p.addScriptTag({ content: readFileSync(resolve('tools/testmedia.js'), 'utf8') });
const b64 = await p.evaluate(async () => { const f = await __gen({ secs: 8 }); const u = new Uint8Array(await f.arrayBuffer()); let s = ''; for (let i = 0; i < u.length; i += 32768) s += String.fromCharCode(...u.subarray(i, i + 32768)); return btoa(s); });
writeFileSync(OUT + '-clip.webm', Buffer.from(b64, 'base64'));
await tap(p.locator('#tl-here'));
const fcP = p.waitForEvent('filechooser');
await tap(p.locator('#tl-menu [data-add="media"]'));
(await fcP).setFiles(OUT + '-clip.webm');
await p.waitForFunction(() => Store.project.clips.length > 0, null, { timeout: 30000 });
await p.waitForTimeout(1500);
log('imported:', JSON.stringify(await p.evaluate(() => Store.project.clips.map(c => [c.type, c.trackId, +Store.clipEnd(c).toFixed(2)]))));
await measure('idle with clip', 3000);

// Play (tap the transport button).
const playBtn = p.getByRole('button', { name: 'Play', exact: true }).first();
await p.evaluate(() => Engine.setTime(0));
await tap(playBtn);
const t0 = await p.evaluate(() => Engine.time);
const pl = await measure('playing plain', 3000);
const t1 = await p.evaluate(() => [Engine.time, Engine.playing]);
log('play: advanced', (t1[0] - t0).toFixed(2), 's in 3 s, playing', t1[1]);
await tap(p.getByRole('button', { name: 'Pause', exact: true }).first());
await p.screenshot({ path: OUT + '-clip.png' });

// Address bar shows/hides while playing: viewport height changes 915 <-> 859.
await tap(playBtn);
for (let i = 0; i < 6; i++) { await p.setViewportSize({ width: 412, height: i % 2 ? 915 : 859 }); await p.waitForTimeout(250); }
log('after bar resizes: playing', await p.evaluate(() => Engine.playing), 'layout', JSON.stringify(await p.evaluate(() => { const r = id => { const b = document.getElementById(id).getBoundingClientRect(); return [Math.round(b.top), Math.round(b.height)]; }; return { preview: r('preview'), timeline: r('timeline'), drawer: r('drawer') }; }).catch(e => e.message)));
await tap(p.getByRole('button', { name: 'Pause', exact: true }).first());

// Select the clip with a tap, add Time Map in the Effects panel.
// Tap the middle of the part of the clip that is visible in the timeline.
const cr = await p.evaluate(() => { const r = Timeline.clientRect(Store.project.clips.find(c => c.type === 'video').id), t = document.getElementById('timeline').getBoundingClientRect();
  const x0 = Math.max(r.x, t.left), x1 = Math.min(r.x + r.w, t.right), y0 = Math.max(r.y, t.top + 60), y1 = Math.min(r.y + r.h, t.bottom); return { x: (x0 + x1) / 2, y: (y0 + y1) / 2 }; });
await tapXY(cr.x, cr.y);
log('selected:', await p.evaluate(() => Store.project.selection && Store.project.selection.id));
await p.evaluate(() => Drawer.setOpen('effects', true)); await p.waitForTimeout(300);
await tap(p.locator('[data-panel="effects"] [data-act="fx-add"] button', { hasText: 'Time Map' }));
log('effect:', await p.evaluate(() => { const c = Store.selectedClip(); return c && c.effect && c.effect.kind; }));
await p.screenshot({ path: OUT + '-effects.png' });
await p.evaluate(() => Engine.setTime(0)); await tap(playBtn);
const tA = await p.evaluate(() => Engine.time);
await measure('playing Time Map', 3000);
log('time map play advanced', ((await p.evaluate(() => Engine.time)) - tA).toFixed(2));
await tap(p.getByRole('button', { name: 'Pause', exact: true }).first());

// Mosh on (Time Map + Mosh), wait for the proxy, play.
await p.evaluate(() => { const c = Store.selectedClip(); c.effect.mosh.on = true; Store.commit('mosh'); });
const encT = Date.now();
await p.waitForFunction(() => Mosh.status(Store.selectedClip()).state === 'ready', null, { timeout: 120000 }).catch(() => log('mosh not ready'));
log('mosh proxy (8 s clip, 4x CPU):', Date.now() - encT, 'ms');
await p.evaluate(() => Engine.setTime(0)); await tap(playBtn);
const tM = await p.evaluate(() => Engine.time);
await measure('playing Time Map + Mosh', 3000);
log('mosh play advanced', ((await p.evaluate(() => Engine.time)) - tM).toFixed(2));
await tap(p.getByRole('button', { name: 'Pause', exact: true }).first());

// Asciify (v1.8): tap its button (it replaces Time Map), pick a look, play.
await tap(p.locator('[data-panel="effects"] [data-act="fx-kind"] button, [data-panel="effects"] [data-act="fx-add"] button', { hasText: 'Asciify' }).first());
await p.waitForTimeout(300);
await p.selectOption('[data-panel="effects"] select[aria-label="Preset"]', 'terminal').catch(() => log('no Asciify preset select'));
log('effect:', await p.evaluate(() => { const c = Store.selectedClip(); return c && c.effect && c.effect.kind + ' ' + c.effect.params.charset; }));
await p.evaluate(() => Engine.setTime(0)); await tap(playBtn);
const tS = await p.evaluate(() => Engine.time);
await measure('playing Asciify', 3000);
log('asciify play advanced', ((await p.evaluate(() => Engine.time)) - tS).toFixed(2));
await p.screenshot({ path: OUT + '-asciify.png' });
await tap(p.getByRole('button', { name: 'Pause', exact: true }).first());

// Scrub with a finger along the timeline.
const tl = await p.evaluate(() => { const b = document.getElementById('timeline').getBoundingClientRect(); return { x: b.x, y: b.y, w: b.width, h: b.height }; });
await measure('scrubbing', 0, async () => { const x = tl.x + tl.w * 0.8, y0 = tl.y + tl.h * 0.8; await tp('touchStart', x, y0); for (let i = 1; i <= 40; i++) { await tp('touchMove', x, y0 - i * 4); await p.waitForTimeout(40); } await tp('touchEnd'); await p.waitForTimeout(500); });

// Rotate to landscape and back.
await p.setViewportSize({ width: 915, height: 412 }); await p.waitForTimeout(600);
await p.screenshot({ path: OUT + '-landscape.png' });
await p.setViewportSize({ width: 412, height: 915 }); await p.waitForTimeout(600);

// Export through the File panel: Download and Share.
await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
await p.evaluate(() => { Store.select(null); Drawer.setOpen('file', true); }); await p.waitForTimeout(300);
await tap(p.locator('[data-act="export"]'));
await p.waitForTimeout(300);
await p.screenshot({ path: OUT + '-exportdlg.png' });
await tap(p.locator('.job-foot button', { hasText: /^Export$/ }).last());
await p.waitForFunction(() => [...document.querySelectorAll('button')].some(b => b.textContent.trim() === 'Download' && b.offsetParent), null, { timeout: 300000 }).catch(() => log('no Download button'));
await p.screenshot({ path: OUT + '-exportdone.png' });
const dl = p.waitForEvent('download');
await tap(p.locator('button', { hasText: /^Download$/ }).last());
const d = await dl; const path = await d.path();
log('download:', d.suggestedFilename(), statSync(path).size, 'bytes');
const shareBtn = p.locator('button', { hasText: /^Share/ }).last();
if (await shareBtn.count()) { await tap(shareBtn); await p.waitForTimeout(300); log('shared:', JSON.stringify(await p.evaluate(() => window.__shared))); } else log('no Share button');
log('errors:', JSON.stringify([...new Set(errors)].slice(0, 10)));
await browser.close();
