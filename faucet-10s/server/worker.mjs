// scripts/build.mjs includes handleApi and the browser asset table in this Worker module.
export default {
  async fetch(request, env) {
    const pathname = new URL(request.url).pathname;
    if (pathname.startsWith('/api/')) return handleApi(request, env);
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return new Response(null, {status: 405, headers: {Allow: 'GET, HEAD'}});
    }
    const key = pathname === '/' ? '/index.html' : pathname;
    if (!Object.hasOwn(publicAssets, key)) return new Response('Not found', {status: 404});
    const asset = publicAssets[key];
    const headers = {'Content-Type': asset.type, ETag: asset.etag, 'Cache-Control': 'no-cache',
      'X-Content-Type-Options': 'nosniff'};
    if (request.headers.get('If-None-Match') === asset.etag) return new Response(null, {status: 304, headers});
    if (request.method === 'HEAD') return new Response(null, {headers});
    const binary = atob(asset.body);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return new Response(bytes, {headers});
  }
};
