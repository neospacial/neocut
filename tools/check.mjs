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
const browser = await chromium.launch({ args: ['--enable-unsafe-swiftshader', '--use-angle=swiftshader'] });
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
