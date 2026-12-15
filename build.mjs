// neocut build script (dev only). Usage: node build.mjs
// Input:  src/neocut.html
// Fonts:  src/fonts (embedded, see fontCss)
// Output: dist/neocut-vX.Y.Z.html      (full, with self-tests)
//         dist/neocut-vX.Y.Z.min.html  (Tests module removed, JS/CSS/HTML minified)
//         index.html                   (exact copy of the latest min build)
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { transformSync } from 'esbuild';

const SRC = 'src/neocut.html';
const OUT = 'dist';

const src = readFileSync(SRC, 'utf8');

// Built-in fonts (§6.6): src/fonts/*.woff2 are embedded as base64 @font-face rules in place of the
// /*@FONTS@*/ marker, with each font's copyright line and a reference to its licence in a comment (user
// decision: all fonts are SIL OFL 1.1; the full text is in src/fonts/LICENSE-OFL-1.1.txt). No network.
const FONT_MARK = '/*@FONTS@*/';
const LICENCE_URL = { 'OFL-1.1': 'SIL Open Font License, Version 1.1 (https://openfontlicense.org)' };
function fontCss() {
  const man = JSON.parse(readFileSync('src/fonts/fonts.json', 'utf8'));
  let css = '/*! Built-in fonts. ' + man.source + '\n';
  for (const f of man.fonts) {
    if (!LICENCE_URL[f.license]) throw new Error(`${f.family}: licence ${f.license} needs its full text in the build`);
    css += `${f.family}: ${f.attribution.replace(/\*\//g, '* /')} Licensed under the ${LICENCE_URL[f.license]}.\n`;
  }
  css += '*/\n';
  for (const f of man.fonts) for (const x of f.files) {
    const b64 = readFileSync(`src/fonts/${x.file}`).toString('base64');
    css += `@font-face{font-family:"${f.family}";font-style:normal;font-display:block;font-weight:${f.weight};` +
      `src:url(data:font/woff2;base64,${b64}) format("woff2");unicode-range:${x.unicodeRange}}\n`;
  }
  return css;
}
function withFonts(html) {
  if (html.split(FONT_MARK).length !== 2) throw new Error('Font marker missing or repeated');
  return html.replace(FONT_MARK, () => fontCss());
}

// The mosh worker (§17.4): the neomosh H.264 codec (src/h264, as neofx carries it) and the worker of
// src/h264/mosh-worker.js, bundled into one classic script (neofx tools/build.mjs bundle()): each file
// runs in its own function scope; its exports become constants that the next files use for their imports.
// The string goes in place of "@MOSH_WORKER@" (minified in the min build). The WebAssembly kernels
// (src/h264/kernels.wasm, built from kernels.c in neomosh) go in gzip-compressed, as base64, in place of
// "@KERNELS_GZ@"; the page unpacks them with DecompressionStream the first time an effect needs them.
const H264_FILES = ['bitio', 'tables', 'transform', 'inter', 'mvpred', 'cavlc', 'intra', 'headers', 'color', 'wasm-none', 'wasm', 'decoder', 'splice', 'encoder', 'mosh-worker'];
const IMPORT_RE = /^import\s[\s\S]*?from\s+['"][^'"]+['"];?[ \t]*$/gm;
const EXPORT_RE = /^export\s+((?:async\s+)?(?:function\*?|class|const|let|var)\s+([A-Za-z0-9_$]+))/gm;
function moshWorker(minify) {
  const parts = ["'use strict';"];
  for (const f of H264_FILES) {
    let code = readFileSync(`src/h264/${f}.js`, 'utf8').replace(IMPORT_RE, '');
    const names = [];
    code = code.replace(EXPORT_RE, (m, decl, name) => { names.push(name); return decl; });
    if (/^export\s/m.test(code)) throw new Error(`src/h264/${f}.js: unsupported export form`);
    parts.push(names.length ? `const { ${names.join(', ')} } = (() => {\n${code}\nreturn { ${names.join(', ')} };\n})();` : `(() => {\n${code}\n})();`);
  }
  const js = parts.join('\n');
  return minify ? transformSync(js, { loader: 'js', minify: true, target: 'chrome110', legalComments: 'none' }).code : js;
}
function withMosh(html, minify) {
  for (const m of ['"@MOSH_WORKER@"', '"@KERNELS_GZ@"']) if (html.split(m).length !== 2) throw new Error(m + ' marker missing or repeated');
  const kernels = gzipSync(readFileSync('src/h264/kernels.wasm'), { level: 9 }).toString('base64');
  return html.replace('"@MOSH_WORKER@"', () => JSON.stringify(moshWorker(minify)).replace(/<\/script/gi, '<\\/script'))
    .replace('"@KERNELS_GZ@"', () => JSON.stringify(kernels));
}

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

// GLSL in template literals (`#version 300 es ...`): drop comments and blank lines, collapse spaces.
// Preprocessor lines (#version, #define) keep their own line.
function minifyGlsl(js) {
  return js.replace(/`(#version 300 es[^`]*)`/g, (_, src) => {
    if (src.includes('${')) return '`' + src + '`';
    const lines = src.replace(/\/\*[\s\S]*?\*\//g, '').split('\n')
      .map(l => l.replace(/\/\/.*$/, '').replace(/\s+/g, ' ').trim()).filter(Boolean);
    let out = '';
    for (const l of lines) out += l.startsWith('#') ? (out && !out.endsWith('\n') ? '\n' : '') + l + '\n' : l + ' ';
    out = out.replace(/ ?([{}();,=+\-*\/<>?:&|!]) ?/g, '$1');
    return '`' + out.trim() + '`';
  });
}

function minifyHtml(html) {
  // Minify each <style> and <script> block, then collapse whitespace in the markup.
  const blocks = [];
  const keep = s => `\u0000${blocks.push(s) - 1}\u0000`;
  html = html.replace(/<style>([\s\S]*?)<\/style>/g, (_, css) =>
    keep('<style>' + transformSync(css, { loader: 'css', minify: true }).code.trim() + '</style>'));
  html = html.replace(/<script>([\s\S]*?)<\/script>/g, (_, js) =>
    keep('<script>' + transformSync(minifyGlsl(js), { loader: 'js', minify: true, target: 'chrome110', legalComments: 'none' }).code.trim().replace(/<\/script/gi, '<\\/script') + '</script>'));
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
const fullText = withFonts(withMosh(src, false));
writeFileSync(full, fullText);
const minText = withFonts(withMosh(minifyHtml(stripModule(src, 'Tests')), true));
if (/\bTests\s*=/.test(minText)) throw new Error('Tests module left in min build');
writeFileSync(min, minText);
writeFileSync('index.html', minText);       // root copy of the latest minified build (user decision)
console.log(`neocut v${version}`);
console.log(`  ${full}  ${(fullText.length / 1024).toFixed(1)} KiB`);
console.log(`  ${min}  ${(minText.length / 1024).toFixed(1)} KiB`);
