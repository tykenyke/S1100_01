import { readdirSync } from 'node:fs';
import path from 'node:path';

export const mediaTypes = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
  '.ino': 'text/plain; charset=utf-8'
};

// Only browser entry points, public artwork and the downloadable sketch
// belong to the website. Server output and application data are never public.
export function publicFiles(root) {
  const files = new Map();
  function visit(directory, prefix) {
    for (const entry of readdirSync(directory, {withFileTypes: true})) {
      if (entry.name.startsWith('.')) continue;
      const filename = path.join(directory, entry.name);
      const pathname = prefix + '/' + entry.name;
      if (entry.isDirectory()) {
        if (prefix || entry.name === 'assets' || entry.name === 'device') visit(filename, pathname);
      } else if (entry.isFile() && Object.hasOwn(mediaTypes, path.extname(entry.name))) {
        files.set(pathname, filename);
      }
    }
  }
  visit(root, '');
  const sketch = path.resolve(root, '../firmware/makeware_faucet/makeware_faucet.ino');
  files.set('/device/makeware_faucet/makeware_faucet.ino', sketch);
  files.set('/device/faucet/faucet.ino', sketch);
  return files;
}
