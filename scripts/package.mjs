/**
 * Package release archives and compute SHA-256 checksums.
 * Outputs:
 *   dist/release/Lab2350-<version>-web.zip          — full web app bundle (unzip & serve on localhost)
 *   dist/release/Lab2350-<version>-standalone.html  — single-file offline build
 *   dist/release/Lab2350-<version>-firmware-ref.zip — C protocol reference + RP2350 integration skeleton + spec
 *   dist/release/SHA256SUMS.txt
 */
import { readFileSync, writeFileSync, mkdirSync, copyFileSync, existsSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const version = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8')).version;
const distDir = resolve(root, 'dist');
const relDir = resolve(distDir, 'release');
mkdirSync(relDir, { recursive: true });

// Standalone HTML copy
const standaloneName = `Lab2350-${version}-standalone.html`;
copyFileSync(resolve(distDir, 'Lab2350-standalone.html'), resolve(relDir, standaloneName));

function zipFrom(stagingItems, zipName) {
  // stagingItems: [{src, destInZip}]
  const tmp = `/tmp/lab2350-pkg-${process.pid}`;
  execFileSync('rm', ['-rf', tmp]);
  execFileSync('mkdir', ['-p', tmp]);
  for (const item of stagingItems) {
    const dest = `${tmp}/${item.dest}`;
    execFileSync('mkdir', ['-p', dirname(dest)]);
    execFileSync('cp', ['-R', item.src, dest]);
  }
  const out = resolve(relDir, zipName);
  if (existsSync(out)) execFileSync('rm', ['-f', out]);
  execFileSync('zip', ['-r', '-q', out, '.'], { cwd: tmp });
  execFileSync('rm', ['-rf', tmp]);
  return out;
}

const webZip = zipFrom([
  { src: resolve(distDir, 'Lab2350/index.html'), dest: 'Lab2350/index.html' },
  { src: resolve(distDir, 'Lab2350/app.bundle.js'), dest: 'Lab2350/app.bundle.js' },
  { src: resolve(distDir, 'Lab2350/styles'), dest: 'Lab2350/styles' },
  { src: resolve(distDir, 'Lab2350/assets'), dest: 'Lab2350/assets' },
  { src: resolve(root, 'docs/PROTOCOL.md'), dest: 'docs/PROTOCOL.md' },
], `Lab2350-${version}-web.zip`);

const fwZip = zipFrom([
  { src: resolve(root, 'firmware'), dest: 'firmware' },
  { src: resolve(root, 'docs/PROTOCOL.md'), dest: 'docs/PROTOCOL.md' },
  { src: resolve(root, 'tests/firmware_vectors.c'), dest: 'tests/firmware_vectors.c' },
], `Lab2350-${version}-firmware-ref.zip`);

const files = [
  standaloneName,
  `Lab2350-${version}-web.zip`,
  `Lab2350-${version}-firmware-ref.zip`,
];
const sums = files.map(f => {
  const h = createHash('sha256').update(readFileSync(resolve(relDir, f))).digest('hex');
  return `${h}  ${f}`;
}).join('\n') + '\n';
writeFileSync(resolve(relDir, 'SHA256SUMS.txt'), sums);
console.log('Packaged release files:\n' + sums);
