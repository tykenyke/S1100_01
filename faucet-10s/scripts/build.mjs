import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mediaTypes, publicFiles } from './public-files.mjs';

const project = fileURLToPath(new URL('../', import.meta.url));
const root = path.join(project, 'dist');
const assets = Object.create(null);
for (const [url, filename] of publicFiles(root)) {
  const bytes = readFileSync(filename);
  assets[url] = {
    body: bytes.toString('base64'),
    type: mediaTypes[path.extname(filename)],
    etag: '"' + createHash('sha256').update(bytes).digest('hex') + '"'
  };
}
const api = readFileSync(path.join(project, 'server/api.mjs'), 'utf8');
const runtime = readFileSync(path.join(project, 'server/worker.mjs'), 'utf8');
const target = path.join(root, 'server');
mkdirSync(target, {recursive: true});
writeFileSync(path.join(target, 'index.js'), api + '\nconst publicAssets = ' + JSON.stringify(assets) + ';\n' + runtime);
console.log('Built school faucet Worker with ' + Object.keys(assets).length + ' public files.');
