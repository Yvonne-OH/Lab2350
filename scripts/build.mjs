/**
 * Build Lab2350 into:
 *  1) src/app.bundle.js (for local dev & panel preview of src/index.html)
 *  2) dist/Lab2350/ web app folder (bundled JS + CSS + HTML + icon)
 *  3) dist/Lab2350-standalone.html (single-file offline double-click build)
 */
import * as esbuild from 'esbuild';
import { mkdirSync, readFileSync, writeFileSync, cpSync, rmSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const srcDir = resolve(root, 'src');
const distDir = resolve(root, 'dist');

const result = await esbuild.build({
  entryPoints: [resolve(srcDir, 'js/main.js')],
  bundle: true,
  format: 'iife',
  target: ['es2022', 'chrome100', 'edge100', 'safari15'],
  write: false,
  minify: true,
  sourcemap: false,
  legalComments: 'none',
  outfile: 'app.bundle.js',
});

const bundleJs = result.outputFiles[0].text;
writeFileSync(resolve(srcDir, 'app.bundle.js'), bundleJs);

// Build clean web app folder
const appOut = resolve(distDir, 'Lab2350');
rmSync(appOut, { recursive: true, force: true });
mkdirSync(appOut, { recursive: true });
cpSync(resolve(srcDir, 'index.html'), resolve(appOut, 'index.html'));
cpSync(resolve(srcDir, 'styles'), resolve(appOut, 'styles'), { recursive: true });
cpSync(resolve(srcDir, 'assets'), resolve(appOut, 'assets'), { recursive: true });
cpSync(resolve(srcDir, 'app.bundle.js'), resolve(appOut, 'app.bundle.js'));

// Standalone single-file HTML (works offline via file://, simulator mode works everywhere)
const tokensCss = readFileSync(resolve(srcDir, 'styles/tokens.css'), 'utf8');
const appCss = readFileSync(resolve(srcDir, 'styles/app.css'), 'utf8');
const iconSvg = readFileSync(resolve(srcDir, 'assets/icon.svg'), 'utf8');
const iconDataUri = 'data:image/svg+xml,' + encodeURIComponent(iconSvg.replace(/\n/g, ' '));

let html = readFileSync(resolve(srcDir, 'index.html'), 'utf8');
html = html
  .replace('<link rel="icon" href="assets/icon.svg" type="image/svg+xml" />', `<link rel="icon" href="${iconDataUri}" type="image/svg+xml" />`)
  .replace('<link rel="stylesheet" href="styles/tokens.css" />', () => `<style>\n${tokensCss}\n</style>`)
  .replace('<link rel="stylesheet" href="styles/app.css" />', () => `<style>\n${appCss}\n</style>`)
  .replace('<script src="app.bundle.js"></script>', () => `<script>\n${bundleJs.replace(/<\/script/gi, '<\\/script')}\n</script>`);

mkdirSync(distDir, { recursive: true });
writeFileSync(resolve(distDir, 'Lab2350-standalone.html'), html);
console.log(`Build OK: bundle ${(bundleJs.length / 1024).toFixed(1)} KB, standalone ${(html.length / 1024).toFixed(1)} KB`);
