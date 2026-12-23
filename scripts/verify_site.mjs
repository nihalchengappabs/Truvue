import fs from 'node:fs';
import { execFileSync } from 'node:child_process';

execFileSync('node', ['--check', 'app.js'], { stdio: 'inherit' });

const html = fs.readFileSync('index.html', 'utf8');
const js = fs.readFileSync('app.js', 'utf8');

const htmlIds = new Set([...html.matchAll(/\bid=["']([^"']+)["']/g)].map(m => m[1]));
const qsIds = new Set([...js.matchAll(/querySelector\(["']#([a-zA-Z0-9_-]+)/g)].map(m => m[1]));
const geIds = new Set([...js.matchAll(/getElementById\(["']([a-zA-Z0-9_-]+)["']\)/g)].map(m => m[1]));
const missingIds = [...new Set([...qsIds, ...geIds])].filter(id => !htmlIds.has(id));

if (missingIds.length) {
  console.error('Missing DOM IDs in index.html:', missingIds);
  process.exit(1);
}

const requiredFiles = [
  'manifest.webmanifest',
  'sw.js',
  'truvue-mark.png',
  'icons/icon-192.png',
  'icons/icon-512.png',
  'icons/icon-maskable-512.png',
  'vendor/three/three.module.js',
];

for (const file of requiredFiles) {
  if (!fs.existsSync(file)) {
    console.error('Missing required asset:', file);
    process.exit(1);
  }
}

console.log('TruVue pre-deployment checks passed (syntax, DOM IDs, and PWA/3D assets).');
