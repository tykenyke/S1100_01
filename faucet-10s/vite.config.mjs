import { defineConfig } from 'vite';
import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { handleApi } from './server/api.mjs';
import { openLocalDatabase } from './server/local-db.mjs';
import { mediaTypes, publicFiles } from './scripts/public-files.mjs';

const project = fileURLToPath(new URL('.', import.meta.url));
const root = path.join(project, 'dist');
const dataDir = process.env.FAUCET_LOCAL_DIR || path.join(project, '.local');

function principalKey() {
  if (process.env.PRINCIPAL_KEY) return process.env.PRINCIPAL_KEY;
  const keyFile = path.join(dataDir, 'principal-key.txt');
  try {
    writeFileSync(keyFile, randomBytes(24).toString('base64url') + '\n', {flag: 'wx', mode: 0o600});
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
  }
  const key = readFileSync(keyFile, 'utf8').trim();
  if (!key) throw new Error('교장용 키 파일이 비어 있습니다.');
  return key;
}

async function localApi(req, res, url, env) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 65536) { res.writeHead(413).end(); return; }
    chunks.push(chunk);
  }
  const request = new Request(url, {
    method: req.method, headers: req.headers,
    body: chunks.length ? Buffer.concat(chunks) : undefined
  });
  const reply = await handleApi(request, env);
  res.writeHead(reply.status, Object.fromEntries(reply.headers));
  res.end(Buffer.from(await reply.arrayBuffer()));
}

export default defineConfig({
  root,
  publicDir: false,
  server: {
    host: '127.0.0.1',
    open: process.env.FAUCET_NO_OPEN !== '1',
    fs: {strict: true, allow: [root], deny: ['**/.local/**', '**/.openai/**', '**/server/**', '**/.git/**']}
  },
  plugins: [{
    name: 'school-faucet-api',
    configureServer(server) {
      const relativeData = path.relative(root, path.resolve(dataDir));
      if (!relativeData.startsWith('..' + path.sep) && !path.isAbsolute(relativeData)) {
        throw new Error('데이터 저장 폴더를 공개 웹 폴더 밖에 지정하세요.');
      }
      mkdirSync(dataDir, {recursive: true, mode: 0o700});
      const env = {
        PRINCIPAL_KEY: principalKey(),
        DB: openLocalDatabase(path.join(dataDir, 'school.sqlite'), path.join(project, 'drizzle'))
      };
      server.httpServer?.once('close', () => env.DB.close());
      let files = publicFiles(root);
      for (const event of ['add', 'unlink']) server.watcher.on(event, () => { files = publicFiles(root); });
      server.middlewares.use(async (req, res, next) => {
        try {
          const url = new URL(req.url, 'http://' + req.headers.host);
          const file = files.get(url.pathname);
          if (url.pathname.startsWith('/api/')) {
            await localApi(req, res, url, env);
          } else if (file && path.extname(file) === '.ino') {
            if (req.method !== 'GET' && req.method !== 'HEAD') {
              res.writeHead(405, {Allow: 'GET, HEAD'}).end();
              return;
            }
            const bytes = readFileSync(file);
            res.writeHead(200, {'Content-Type': mediaTypes['.ino'], 'Content-Length': bytes.length, 'Cache-Control': 'no-cache'});
            res.end(req.method === 'HEAD' ? undefined : bytes);
          } else if (url.pathname === '/' || file ||
                     url.pathname === '/@vite/client' || url.pathname === '/@vite/env') {
            next();
          } else {
            res.writeHead(404).end();
          }
        } catch (error) {
          console.error('사이트 요청 처리 오류:', error.message);
          if (!res.headersSent) res.writeHead(500, {'Content-Type': 'application/json; charset=utf-8'});
          res.end(JSON.stringify({error: '요청을 처리하지 못했습니다.'}));
        }
      });
    }
  }]
});
