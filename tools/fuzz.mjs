// Randomized edit fuzzer: random edits (move, trim, split, duplicate, delete, speed, reverse, detach,
// transitions, fades, keyframes, text, Grid generators, effects, presets, Mosh, effect keys, undo/redo,
// preview renders), project invariants checked after each step, exact undo/redo round trips, and a
// project-file round trip at the end. Run from the repo root:
//   node tools/fuzz.mjs dist/neocut-vX.Y.Z.html [steps=3000] [seed=1]
import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright');
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
const STEPS = +(process.argv[3] || 3000), SEED = +(process.argv[4] || 1);
const browser = await chromium.launch({ args: ['--enable-unsafe-swiftshader', '--use-angle=swiftshader', '--autoplay-policy=no-user-gesture-required'] });
const p = await (await browser.newContext({ viewport: { width: 1280, height: 720 } })).newPage();
const errs = []; p.on('pageerror', e => errs.push(e.message)); p.on('console', m => { if (m.type() === 'error') errs.push(m.text().slice(0, 200)); });
// '#test' keeps Autosave off; it also runs the self-tests, which edit the project. Wait for them to finish,
// then start from a new project, so the fuzz is the only thing changing it.
await p.goto('file://' + resolve(process.argv[2]) + '#test');
await p.waitForFunction(() => window.__neocutTests, null, { timeout: 120000 });
await p.evaluate(() => { document.querySelector('#test-overlay, .test-overlay')?.remove(); Store.reset(); Media.clear(); Engine.setTime(0); });
await p.addScriptTag({ content: readFileSync(resolve('tools/testmedia.js'), 'utf8') });
const res = await p.evaluate(async ({ STEPS, SEED }) => {
  let s = SEED; const rnd = () => (s = (s * 1103515245 + 12345) % 2147483648) / 2147483648;
  const pick = a => a[Math.floor(rnd() * a.length)];
  const v1 = await __gen({ secs: 4 }), v2 = await __gen({ secs: 3, audio: false });
  const oc = new OffscreenCanvas(64, 36); oc.getContext('2d').fillRect(0, 0, 9, 9);
  const png = new File([await oc.convertToBlob()], 'g.png', { type: 'image/png' });
  const R = 48000, L = R * 2, pcm = new Int16Array(L); for (let i = 0; i < L; i++) pcm[i] = 3000 * Math.sin(i / 9);
  const h = new DataView(new ArrayBuffer(44)), W = (o, x) => [...x].forEach((c, i) => h.setUint8(o + i, c.charCodeAt(0)));
  W(0, 'RIFF'); h.setUint32(4, 36 + L * 2, true); W(8, 'WAVE'); W(12, 'fmt '); h.setUint32(16, 16, true); h.setUint16(20, 1, true); h.setUint16(22, 1, true); h.setUint32(24, R, true); h.setUint32(28, R * 2, true); h.setUint16(32, 2, true); h.setUint16(34, 16, true); W(36, 'data'); h.setUint32(40, L * 2, true);
  const wav = new File([h.buffer, pcm.buffer], 't.wav', { type: 'audio/wav' });
  await Timeline.importFiles([v1, v2, png, wav]); await Media.whenPeaksDone();
  const O = Timeline.ops, P = () => Store.project, fps = () => P().settings.fps, EPS = 1e-6;
  const fails = [], counts = {}, seen = new Set();
  const clipsOf = () => P().clips;
  const check = (label) => {
    const p = P(), f = fps(), bad = m => { const k = m.replace(/ c\d+.*/, '').replace(/[\d.]+/g, '#'); if (seen.has(k)) return; seen.add(k); fails.push(label + ': ' + m + ' ' + JSON.stringify(p.clips.map(c => [c.id, c.trackId, c.type, +c.start.toFixed(4), +c.inPoint.toFixed(4), +c.outPoint.toFixed(4), c.speed]))); };
    const tracks = new Map(p.tracks.map(t => [t.id, t]));
    const aud = p.tracks.filter(t => t.kind === 'audio');
    aud.forEach((t, i) => { if (t.id !== 'A' + (i + 1)) bad('audio track id ' + t.id); if (!p.clips.some(c => c.trackId === t.id)) bad('empty audio track ' + t.id); });
    if (aud.length > 4) bad('more than 4 audio tracks');
    for (const c of p.clips) {
      const t = tracks.get(c.trackId); if (!t) { bad('no track ' + c.id); continue; }
      if ((c.type === 'audio') !== (t.kind === 'audio')) bad('kind/track ' + c.id);
      if (!(c.outPoint > c.inPoint)) bad('out<=in ' + c.id);
      const len = Store.clipEnd(c) - c.start;
      if (len < 1 / f - EPS) bad('too short ' + c.id + ' ' + len);
      if (Math.abs(c.start * f - Math.round(c.start * f)) > 1e-4) bad('start off grid ' + c.id + ' ' + c.start);
      if (c.start < -EPS) bad('negative start ' + c.id);
      if (c.speed < 0.25 - EPS || c.speed > 4 + EPS) bad('speed ' + c.id);
      if (c.type === 'video' || c.type === 'audio') { const m = Media.get(c.mediaId); if (c.inPoint < -1e-4 || c.outPoint > m.duration + 1e-4) bad(`source range ${c.id} [${c.inPoint}, ${c.outPoint}] of ${m.duration}`); }
      if (c.effect) {
        if (!Fx.appliesTo(c)) bad('effect on ' + c.type + ' ' + c.id);
        if (!['timemap', 'slitscan', 'datamosh', 'asciify'].includes(c.effect.kind)) bad('effect kind ' + c.id);
        if (!c.effect.params) bad('effect params ' + c.id);
      }
      for (const k of Object.keys(c.keys || {})) if (k.startsWith('fx.') && (!c.effect || !Fx.keyedFor(c.effect.kind).includes(k.slice(3)))) bad('stray fx key ' + k + ' ' + c.id);
      if (c.fadeIn < 0 || c.fadeOut < 0 || c.fadeIn + c.fadeOut > len + 1e-4) bad('fades ' + c.id);
    }
    const byTrack = {}; for (const c of p.clips) (byTrack[c.trackId] = byTrack[c.trackId] || []).push(c);
    for (const [id, list] of Object.entries(byTrack)) {
      list.sort((a, b) => a.start - b.start);
      if (id === 'V1') { let t = 0; for (const c of list) { if (Math.abs(c.start - t) > 1e-4) bad('V1 gap/overlap at ' + c.id); t = Store.clipEnd(c); } }
      else for (let i = 1; i < list.length; i++) if (list[i].start < Store.clipEnd(list[i - 1]) - 1e-4) bad('overlap on ' + id + ' ' + list[i - 1].id + '/' + list[i].id);
    }
    for (const tr of p.transitions) {
      const l = p.clips.find(c => c.id === tr.leftClipId), r = p.clips.find(c => c.id === tr.rightClipId);
      if (!l || !r) { bad('transition dangling'); continue; }
      if (Fx.isMosh(r)) bad('transition into a Datamosh clip');
      if (Math.abs(Store.clipEnd(l) - r.start) > 1e-4) bad('transition not at cut');
      const max = O.maxTransition(p, l, r);
      if (tr.duration > max + 1e-6 || tr.duration < O.minTransition(p) - 1e-6) bad(`transition duration ${tr.duration} max ${max}`);
    }
    if (p.selection && !(p.selection.kind === 'transition' ? p.transitions : p.clips).some(x => x.id === p.selection.id)) bad('dangling selection');
    for (let k = 0; k < 3; k++) { const L = Engine.layersAt(rnd() * (Store.projectEnd() + 1)); if (L !== 'wait' && !Array.isArray(L)) bad('layers'); }
  };
  const randClip = (pred = () => true) => { const l = clipsOf().filter(pred); return l.length ? pick(l) : null; };
  const randT = () => Math.round(rnd() * (Math.min(Store.projectEnd(), 60) + 2) * 30) / 30;
  const acts = {
    move: () => { const c = randClip(); if (!c) return; if (c.type === 'audio') { const tr = pick(P().tracks.filter(t => t.kind === 'audio')); const r = O.resolveFree(O.onTrack(P(), tr.id, c.id), randT(), O.dur(c), fps(), Infinity); O.move(P(), c.id, { trackId: tr.id, start: r.start }); } else if (rnd() < 0.5) O.move(P(), c.id, { trackId: 'V1', index: Math.floor(rnd() * 5) }); else { const r = O.resolveFree(O.onTrack(P(), 'V2', c.id), randT(), O.dur(c), fps(), Infinity); O.move(P(), c.id, { trackId: 'V2', start: r.start }); } },
    trimS: () => { const c = randClip(); c && O.trim(P(), c.id, 'start', c.start + Math.round((rnd() * 12 - 6) * 30) / 30); },
    trimE: () => { const c = randClip(); c && O.trim(P(), c.id, 'end', Store.clipEnd(c) + Math.round((rnd() * 12 - 6) * 30) / 30); },
    split: () => { const c = randClip(); c && O.split(P(), c.id, c.start + rnd() * O.dur(c)); },
    dup: () => { const c = randClip(); c && O.duplicate(P(), c.id); },
    del: () => { if (clipsOf().length > 3) { const c = randClip(); c && O.remove(P(), c.id, rnd() < 0.5); } },
    speed: () => { const c = randClip(c => c.type === 'video' || c.type === 'audio'); c && O.setSpeed(P(), c.id, 0.25 + rnd() * 3.75); },
    reverse: () => { const c = randClip(c => c.type === 'video' || c.type === 'audio'); if (c) c.reversed = !c.reversed; },
    detach: () => { const c = randClip(c => c.type === 'video'); c && O.detachAudio(P(), c.id); },
    trans: () => { const c = randClip(c => c.trackId === 'V1'); c && O.addTransition(P(), c.id, rnd() < 0.5 ? 'start' : 'end', pick(['crossfade', 'wipeLeft', 'dipBlack'])); },
    trDur: () => { const t = P().transitions.length && pick(P().transitions); t && O.setTransitionDuration(P(), t.id, rnd() * 4); },
    fade: () => { const c = randClip(c => c.type !== 'text' && c.type !== 'image'); if (c) { const len = Store.clipEnd(c) - c.start; c.fadeIn = rnd() * len / 2; c.fadeOut = rnd() * len / 2; } },
    key: () => { const c = randClip(); if (c) { (c.keys.opacity = c.keys.opacity || []).push({ t: Math.round(rnd() * O.dur(c) * 30) / 30, v: rnd() }); c.keys.opacity.sort((a, b) => a.t - b.t); } },
    text: () => { Engine.setTime(randT()); Timeline.actions.addText(pick(['here', 'end'])); },
    gen: () => { Engine.setTime(randT()); Timeline.actions.addGenerator('grid', rnd() < 0.3 ? { trackId: 'V1', time: randT() } : null); },
    fx: () => { const c = randClip(Fx.appliesTo); if (!c) return; for (const k of Object.keys(c.keys || {})) if (Fx.isKey(k)) delete c.keys[k]; const kind = pick(['timemap', 'slitscan', 'datamosh', 'asciify', null]); c.effect = kind ? Fx.make(kind, Store.nextId('fx')) : null; },
    preset: () => { const c = randClip(c => c.effect && c.effect.kind !== 'datamosh'); if (c) Fx.applyPreset(c.effect, pick(Fx.presetsFor(c.effect.kind)).id); },
    fxOn: () => { const c = randClip(c => c.effect); if (c) c.effect.on = !c.effect.on; },
    mosh: () => { const c = randClip(c => c.effect && c.effect.mosh); if (c) { c.effect.mosh.on = !c.effect.mosh.on; if (rnd() < 0.3) c.effect.mosh.size = pick([360, 480, 720]); } },
    fxParam: () => { const c = randClip(c => c.effect && c.effect.kind !== 'datamosh'); if (!c) return; if (c.effect.kind === 'asciify') { const q = pick(Fx.ASCII_SPECS); c.effect.params[q.key] = q.type === 'range' ? q.min + rnd() * (q.max - q.min) : q.type === 'toggle' ? rnd() < 0.5 : q.type === 'select' ? pick(typeof q.opts === 'function' ? q.opts(c.effect.params) : q.opts)[0] : q.def; } else if (c.effect.kind === 'timemap') { c.effect.params.maxDelay = Math.round(rnd() * 120); c.effect.params.map.source = pick(['builtin', 'builtin', 'video']); } else { c.effect.params.rate = rnd() * 8; c.effect.params.time = rnd() < 0.7; } },
    fxKey: () => { const c = randClip(c => c.effect && Fx.keyedFor(c.effect.kind).length); if (c) { const k = 'fx.' + pick(Fx.keyedFor(c.effect.kind)); (c.keys[k] = c.keys[k] || []).push({ t: Math.round(rnd() * O.dur(c) * 30) / 30, v: rnd() * 50 }); c.keys[k].sort((a, b) => a.t - b.t); } },
    render: async () => { Engine.setTime(randT()); await new Promise(r => setTimeout(r, 40)); },
    undo: () => Store.undo(), redo: () => Store.redo(),
  };
  const names = Object.keys(acts);
  for (let i = 0; i < STEPS && fails.length < 30; i++) {
    const n = pick(names); counts[n] = (counts[n] || 0) + 1;
    try {
      await acts[n]();
      if (n !== 'undo' && n !== 'redo' && n !== 'text' && n !== 'gen' && n !== 'render') Store.commit('fuzz ' + n);
      check(`#${i} ${n}`);
      // Undo/redo round trip must be exact.
      if (i % 25 === 0 && Store.canUndo) { const sel = P().selection; P().selection = null; const a = JSON.stringify(P()); P().selection = sel; Store.undo(); Store.redo(); const s2 = P().selection; P().selection = null; const b2 = JSON.stringify(P()); P().selection = s2; if (b2 !== a) { let k = 0; while (a[k] === b2[k]) k++; fails.push(`#${i} undo/redo not identical: ${a.slice(Math.max(0, k - 80), k + 60)} VS ${b2.slice(Math.max(0, k - 80), k + 60)}`); } }
    } catch (e) { fails.push(`#${i} ${n} threw: ${e.message} ${(e.stack || '').split('\n')[1]}`); }
  }
  // Project file round trip of the final state.
  const keep = JSON.stringify(P());
  const { manifest, blobs } = await ProjectIO.read(new File([ProjectIO.build(P(), true)], 'x.neocut'));
  await ProjectIO.apply(manifest.project, manifest.media, blobs);
  const a = JSON.parse(keep), b = JSON.parse(JSON.stringify(P())); delete a.selection; delete b.selection;
  { const srt = o => Array.isArray(o) ? o.map(srt) : o && typeof o === 'object' ? Object.fromEntries(Object.keys(o).sort().map(k => [k, srt(o[k])])) : o; const A = JSON.stringify(srt(a)), B = JSON.stringify(srt(b)); if (A !== B) { let k = 0; while (A[k] === B[k]) k++; fails.push('project file round trip differs: ' + A.slice(Math.max(0, k - 200), k + 80) + ' VS ' + B.slice(k, k + 80)); } }
  return { fails, counts, clips: P().clips.length, transitions: P().transitions.length, tracks: P().tracks.map(t => t.id).join(',') };
}, { STEPS, SEED });
console.log(JSON.stringify({ seed: SEED, clips: res.clips, tracks: res.tracks, counts: res.counts, fails: res.fails.map(f => f.slice(0, 900)), errors: errs.slice(0, 5) }));

await browser.close();
