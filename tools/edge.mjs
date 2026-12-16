// Effect edge cases, each in a fresh page: tiny Datamosh/Mosh clips, reversed and sped-up clips with Mosh,
// effects on generators, text and images, removing media / undo / new project / Mosh size change while a
// proxy encodes, export after reopening a saved project. Run from the repo root:
//   node tools/edge.mjs dist/neocut-vX.Y.Z.html [case1,case2,...]
import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright');
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
const browser = await chromium.launch({ args: ['--enable-unsafe-swiftshader', '--use-angle=swiftshader', '--autoplay-policy=no-user-gesture-required'] });

const PRE = `
  Object.assign(Store.project.settings, { width: 640, height: 360 }); Store.commit('x');
  const v = await __gen({ secs: 3 });
  await Timeline.importFiles([v]);
  const P = () => Store.project, wait = ms => new Promise(r => setTimeout(r, ms));
  const C = () => P().clips.find(c => c.type === 'video');
  const exportCheck = async () => { const res = await Export.run({ cancelled: false, progress() {} }, { bitrate: 2e6 }); const a = await __analyze(res.blob); return { n: a.video && a.video.n, expect: Math.round(Store.projectEnd() * Store.fps()), audio: !!a.audio, err: a.err || null }; };
`;
const cases = {
  oneFrameMosh: `const c = C(); Timeline.ops.trim(P(), c.id, 'end', c.start + 1 / 30); c.effect = Fx.make('datamosh', 'a'); Store.commit('t'); await Mosh.ready(c); return exportCheck();`,
  oneFrameSplice: `const c = C(); Timeline.ops.trim(P(), c.id, 'end', c.start + 2 / 30); c.effect = Fx.make('timemap', 'a'); c.effect.mosh.on = true; Store.commit('t'); return exportCheck();`,
  revSpeedSplice: `const c = C(); c.reversed = true; Timeline.ops.setSpeed(P(), c.id, 2); c.effect = Fx.make('timemap', 'b'); c.effect.mosh.on = true; Store.commit('t'); return exportCheck();`,
  slowSlitSplice: `const c = C(); Timeline.ops.setSpeed(P(), c.id, 0.5); c.effect = Fx.make('slitscan', 'b'); c.effect.mosh.on = true; Store.commit('t'); return exportCheck();`,
  genTextFx: `const g = Timeline.actions.addGenerator('grid', { trackId: 'V1', time: 99 }); const gc = P().clips.find(c => c.id === g); gc.effect = Fx.make('datamosh', 'c'); Engine.setTime(0.5); Timeline.actions.addText('here'); const tc = P().clips.find(c => c.type === 'text'); tc.effect = Fx.make('slitscan', 'd'); Store.commit('t'); return exportCheck();`,
  imageTimemapMosh: `const oc = new OffscreenCanvas(320, 180); const g = oc.getContext('2d'); g.fillStyle = '#f80'; g.fillRect(40, 40, 100, 60); await Timeline.importFiles([new File([await oc.convertToBlob()], 'i.png', { type: 'image/png' })]); const ic = P().clips.find(c => c.type === 'image'); ic.effect = Fx.make('timemap', 'i'); ic.effect.mosh.on = true; Store.commit('t'); return exportCheck();`,
  removeWhileEncoding: `const c = C(); c.effect = Fx.make('datamosh', 'e'); Store.commit('t'); Mosh.proxy(c); await wait(50); const st = Mosh.status(c).state; Timeline.ops.remove(P(), c.id, true); Store.commit('del'); Media.remove(c.mediaId); await wait(800); return { st, proxies: Mosh.proxies.size };`,
  undoWhileEncoding: `const c = C(); c.effect = Fx.make('datamosh', 'e'); Store.commit('t'); Mosh.proxy(c); await wait(50); Store.undo(); await wait(800); const c2 = C(); return { effect: !!c2.effect, proxies: [...Mosh.proxies.values()].map(p => p.done ? 'done' : p.job ? 'job' : 'x') };`,
  sizeChange: `const c = C(); c.effect = Fx.make('datamosh', 'f'); Store.commit('t'); Mosh.proxy(c); await wait(30); c.effect.params.size = 360; Store.commit('t2'); const p2 = await Mosh.ready(c); await wait(300); return { w: p2.w, h: p2.h, n: p2.n, proxies: Mosh.proxies.size };`,
  resetWhileEncoding: `const c = C(); c.effect = Fx.make('datamosh', 'g'); Store.commit('t'); Mosh.proxy(c); await wait(30); Store.reset(); Media.clear(); Engine.setTime(0); await wait(800); return { proxies: Mosh.proxies.size, clips: P().clips.length };`,
  asciifyEverywhere: `const c = C(); c.reversed = true; Timeline.ops.setSpeed(P(), c.id, 2); c.effect = Fx.make('asciify', 'j'); Fx.applyPreset(c.effect, 'braille-fine'); Engine.setTime(0.5); Timeline.actions.addText('here'); const tc = P().clips.find(c => c.type === 'text'); tc.effect = Fx.make('asciify', 'k'); tc.effect.params.mode = 'emoji'; const g = Timeline.actions.addGenerator('grid', { trackId: 'V1', time: 99 }); const gc = P().clips.find(x => x.id === g); gc.effect = Fx.make('asciify', 'l'); Object.assign(gc.effect.params, { bgMode: 'none', kal: 'quad', cols: 360 }); Store.commit('t'); return exportCheck();`,
  asciifyTinyKeyed: `const c = C(); Timeline.ops.trim(P(), c.id, 'end', c.start + 1 / 30); c.effect = Fx.make('asciify', 'm'); Keys.set(c, 'fx.cols', 0, 12, 30); Keys.set(c, 'fx.hue', 0, 200, 30); Store.commit('t'); return exportCheck();`,
  slitThenMosh: `const a = C(); a.outPoint = 1.5; a.effect = Fx.make('slitscan', 's'); const b = Store.makeClip({ type: 'video', mediaId: a.mediaId, trackId: 'V1', start: 1.5, inPoint: 1.5, outPoint: 3 }); b.effect = Fx.make('datamosh', 't'); P().clips.push(b); Store.commit('t'); const r = await exportCheck(); return { ...r, refs: Mosh.refs.size };`,
  moshedTmThenMosh: `const a = C(); a.outPoint = 1.5; a.effect = Fx.make('timemap', 'u'); a.effect.mosh.on = true; const b = Store.makeClip({ type: 'video', mediaId: a.mediaId, trackId: 'V1', start: 1.5, inPoint: 1.5, outPoint: 3 }); b.effect = Fx.make('datamosh', 'v'); P().clips.push(b); Store.commit('t'); const r = await exportCheck(); return { ...r, refs: Mosh.refs.size };`,
  chainFillTransitions: `const a = C(); a.outPoint = 1; const mk = (st, ip) => { const x = Store.makeClip({ type: 'video', mediaId: a.mediaId, trackId: 'V1', start: st, inPoint: ip, outPoint: ip + 1 }); P().clips.push(x); return x; }; const b = mk(1, 1), c = mk(2, 1.5); a.effect = Fx.make('asciify', 'w'); b.effect = Fx.make('timemap', 'x'); b.effect.params.maxDelay = 30; c.effect = Fx.make('slitscan', 'y'); c.effect.params.maxAge = 30; Store.commit('t'); Timeline.ops.addTransition(P(), b.id, 'start'); Timeline.ops.addTransition(P(), c.id, 'start'); Store.commit('tr'); const r = await exportCheck(); Engine.setTime(0.8); Engine.play(); await wait(2500); Engine.pause(); return { ...r, transitions: P().transitions.length, t: +Engine.time.toFixed(2) };`,
  reopenExport: `const c = C(); c.effect = Fx.make('timemap', 'h'); c.effect.mosh.on = true; Engine.setTime(0.5); Timeline.actions.addText('here'); Timeline.actions.addGenerator('grid', { trackId: 'V1', time: 99 }); Store.commit('t'); const { manifest, blobs } = await ProjectIO.read(new File([ProjectIO.build(P(), true)], 'x.neocut')); await ProjectIO.apply(manifest.project, manifest.media, blobs); return exportCheck();`,
};
const only = process.argv[3] ? process.argv[3].split(',') : Object.keys(cases);
for (const name of only) {
  const p = await (await browser.newContext({ viewport: { width: 1280, height: 800 } })).newPage();
  const errs = []; p.on('pageerror', e => errs.push('PAGE ' + e.message)); p.on('console', m => { if ((m.type() === 'error' || m.type() === 'warning') && !/GPU stall|willReadFrequently|OTS parsing/.test(m.text())) errs.push(m.type() + ' ' + m.text().slice(0, 200)); });
  await p.goto('file://' + resolve(process.argv[2])); await p.waitForTimeout(300);
  await p.addScriptTag({ content: readFileSync(resolve('tools/testmedia.js'), 'utf8') });
  const t0 = Date.now();
  let r; try { r = await p.evaluate(`(async () => { ${PRE} ${cases[name]} })()`); } catch (e) { r = 'THREW ' + e.message.slice(0, 300); }
  console.log(name, Date.now() - t0 + 'ms', JSON.stringify(r), errs.length ? [...new Set(errs)].slice(0, 6) : '');
  await p.context().close();
}
await browser.close();
