// Serves this folder as a website: `node runner.js`, then http://localhost:1234.
// PORT and HOST change the address.
//
// Only the kinds of file listed in TYPES are served, never this script, a dotfile
// or anything under one (.git), and never a path outside this folder.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const crypto = require('node:crypto');

const PORT = Number(process.env.PORT) || 1234;
const HOST = process.env.HOST || '127.0.0.1';
const ROOT = __dirname;

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.pdf': 'application/pdf',
  '.woff2': 'font/woff2',
};
const PRIVATE = new Set(['runner.js']);

const HEADERS = {
  'Content-Security-Policy': [
    "default-src 'none'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'", // the page uses style="" attributes
    "img-src 'self' data:",
    "font-src 'self'",
    "connect-src 'self' https://api.github.com", // `git log` in the terminal
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ].join('; '),
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=()',
  'Strict-Transport-Security': 'max-age=31536000',
};

// URL path -> file inside ROOT, or null when it may not be served.
function resolve(url) {
  let rel;
  try {
    rel = decodeURIComponent(url.split('?')[0]);
  } catch {
    return null; // broken %-escape
  }
  if (rel.endsWith('/')) rel += 'index.html';
  const parts = rel.split(/[/\\]/).filter(Boolean);
  if (rel.includes('\0') || parts.some((p) => p.startsWith('.'))) return null;
  const file = path.join(ROOT, ...parts);
  if (!TYPES[path.extname(file)] || PRIVATE.has(path.relative(ROOT, file))) return null;
  return file;
}

// Files are read and compressed once, then again only after they change.
const cache = new Map();
function load(file) {
  const stat = fs.statSync(file, { throwIfNoEntry: false });
  if (!stat?.isFile()) return null;
  const known = cache.get(file);
  if (known && known.mtime === stat.mtimeMs) return known;
  const body = fs.readFileSync(file);
  const entry = {
    mtime: stat.mtimeMs,
    body,
    type: TYPES[path.extname(file)],
    etag: `"${crypto.createHash('sha1').update(body).digest('base64url')}"`,
  };
  if (/^text|xml/.test(entry.type)) {
    entry.br = zlib.brotliCompressSync(body);
    entry.gzip = zlib.gzipSync(body, { level: 9 });
  }
  cache.set(file, entry);
  return entry;
}

const server = http.createServer((req, res) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { ...HEADERS, Allow: 'GET, HEAD' }).end();
    return;
  }
  let file = resolve(req.url);
  let entry = file && load(file);
  const status = entry ? 200 : 404;
  if (!entry) entry = load(path.join(ROOT, '404.html')) || { body: Buffer.from('Not found'), type: 'text/plain', etag: '"404"' };

  const headers = {
    ...HEADERS,
    'Content-Type': entry.type,
    ETag: entry.etag,
    Vary: 'Accept-Encoding',
    // Fonts never change under the same name; everything else is checked again
    // on each visit, which costs one short 304.
    'Cache-Control': status === 404 ? 'no-store' : entry.type.startsWith('font') ? 'public, max-age=31536000, immutable' : 'public, no-cache',
  };
  const seen = (req.headers['if-none-match'] || '').split(',').map((t) => t.trim().replace(/^W\//, ''));
  if (status === 200 && seen.includes(entry.etag)) {
    res.writeHead(304, headers).end();
    return;
  }
  const accepts = req.headers['accept-encoding'] || '';
  const encoding = entry.br && /\bbr\b/.test(accepts) ? 'br' : entry.gzip && /\bgzip\b/.test(accepts) ? 'gzip' : null;
  const body = encoding ? entry[encoding] : entry.body;
  if (encoding) headers['Content-Encoding'] = encoding;
  headers['Content-Length'] = body.length;
  res.writeHead(status, headers).end(req.method === 'HEAD' ? undefined : body);
});

server.keepAliveTimeout = 95_000; // longer than a tunnel keeps idle connections
server.headersTimeout = 100_000;
server.listen(PORT, HOST, () => console.log(`Serving ${ROOT} at http://${HOST}:${PORT}`));
for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => process.exit(0));
