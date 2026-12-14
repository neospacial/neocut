// neocut build script (dev only). Usage: node build.mjs
// Input:  src/neocut.html
// Output: dist/neocut-vX.Y.Z.html      (full, with self-tests)
//         dist/neocut-vX.Y.Z.min.html  (Tests module removed, JS/CSS/HTML minified)
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { transformSync } from 'esbuild';

const SRC = 'src/neocut.html';
const OUT = 'dist';

const src = readFileSync(SRC, 'utf8');

const vm = /const\s+APP_VERSION\s*=\s*'(\d+\.\d+\.\d+)'/.exec(src);
if (!vm) throw new Error('APP_VERSION not found in ' + SRC);
const version = vm[1];

// Remove a module between its markers (markers included).
function stripModule(text, name) {
  const re = new RegExp(`/\\* ===== MODULE: ${name} ===== \\*/[\\s\\S]*?/\\* ===== END MODULE: ${name} ===== \\*/\\n?`, 'g');
  const out = text.replace(re, '');
  if (out === text) throw new Error(`Module ${name} not found`);
  return out;
}

function minifyHtml(html) {
  // Minify each <style> and <script> block, then collapse whitespace in the markup.
  const blocks = [];
  const keep = s => `\u0000${blocks.push(s) - 1}\u0000`;
  html = html.replace(/<style>([\s\S]*?)<\/style>/g, (_, css) =>
    keep('<style>' + transformSync(css, { loader: 'css', minify: true }).code.trim() + '</style>'));
  html = html.replace(/<script>([\s\S]*?)<\/script>/g, (_, js) =>
    keep('<script>' + transformSync(js, { loader: 'js', minify: true, target: 'chrome110', legalComments: 'none' }).code.trim().replace(/<\/script/gi, '<\\/script') + '</script>'));
  html = html
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/>\s+</g, '><')
    .replace(/\s{2,}/g, ' ')
    .trim();
  return html.replace(/\u0000(\d+)\u0000/g, (_, i) => blocks[+i]);
}

mkdirSync(OUT, { recursive: true });
const full = `${OUT}/neocut-v${version}.html`;
const min = `${OUT}/neocut-v${version}.min.html`;
writeFileSync(full, src);
const minText = minifyHtml(stripModule(src, 'Tests'));
if (/\bTests\s*=/.test(minText)) throw new Error('Tests module left in min build');
writeFileSync(min, minText);
console.log(`neocut v${version}`);
console.log(`  ${full}  ${(src.length / 1024).toFixed(1)} KiB`);
console.log(`  ${min}  ${(minText.length / 1024).toFixed(1)} KiB`);
