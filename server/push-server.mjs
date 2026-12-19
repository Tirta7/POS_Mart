// =============================================================================
// Server produksi cepat: menyajikan hasil build (dist/) + Kompresi Brotli/Gzip
// + Long-term Cache untuk /assets/* + Push API + SaaS API + Socket.IO.
// Jalankan:  npm run build  lalu  npm run serve   (default port 4173)
// =============================================================================
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { pushApiMiddleware } from './pushApi.mjs';
import { licenseMiddleware } from './license.mjs';
import { saasApiMiddleware, manifestMiddleware } from './api.mjs';
import { initSocket } from './socket.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DIST = path.join(__dirname, '..', 'dist');
const PORT = Number(process.env.PORT) || 4173;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
};

const COMPRESSIBLE_EXT = new Set(['.html', '.js', '.mjs', '.css', '.json', '.webmanifest', '.svg']);
const NO_CACHE_FILES = new Set(['sw.js', 'index.html', 'version.json']);

const api = pushApiMiddleware();
const license = licenseMiddleware();
const saasApi = saasApiMiddleware;
const manifest = manifestMiddleware;

const server = http.createServer((req, res) => {
  const runNext = () => {
    license(req, res, () => {
      api(req, res, () => {
        manifest(req, res, () => {
          const urlPath = decodeURIComponent((req.url || '/').split('?')[0]);
          let file = path.join(DIST, urlPath);
          if (!file.startsWith(DIST) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
            file = path.join(DIST, 'index.html'); // SPA fallback
          }

          const ext = path.extname(file).toLowerCase();
          const base = path.basename(file);
          res.setHeader('Content-Type', MIME[ext] || 'application/octet-stream');

          if (NO_CACHE_FILES.has(base)) {
            res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
          } else if (urlPath.startsWith('/assets/')) {
            // File hasil build Vite punya content hash unik -> cache 1 tahun immutable
            res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
          } else {
            res.setHeader('Cache-Control', 'public, max-age=3600');
          }

          const acceptEnc = String(req.headers['accept-encoding'] || '');
          const stream = fs.createReadStream(file);

          if (COMPRESSIBLE_EXT.has(ext)) {
            res.setHeader('Vary', 'Accept-Encoding');
            if (acceptEnc.includes('br')) {
              res.setHeader('Content-Encoding', 'br');
              stream.pipe(zlib.createBrotliCompress({ params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 4 } })).pipe(res);
              return;
            }
            if (acceptEnc.includes('gzip')) {
              res.setHeader('Content-Encoding', 'gzip');
              stream.pipe(zlib.createGzip({ level: 6 })).pipe(res);
              return;
            }
          }

          stream.pipe(res);
        });
      });
    });
  };

  if (req.url?.startsWith('/api/saas') || req.url?.startsWith('/api/analytics')) {
    saasApi(req, res, runNext);
  } else {
    runNext();
  }
});

// Initialize Socket.io on this server instance
initSocket(server);

server.listen(PORT, '0.0.0.0', () => console.log(`[push-server] http://0.0.0.0:${PORT} (Brotli/Gzip + Immutable Cache ON)`));
