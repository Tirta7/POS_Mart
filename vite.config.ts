import react from '@vitejs/plugin-react'
import { defineConfig, type Plugin } from 'vite'
import tailwindcss from '@tailwindcss/vite'
import { pushApiMiddleware } from './server/pushApi.mjs'
// @ts-ignore
import { licenseMiddleware } from './server/license.mjs'
// @ts-ignore
import { saasApiMiddleware, manifestMiddleware } from './server/api.mjs'
// @ts-ignore
import { initSocket } from './server/socket.mjs'

/** Menyediakan endpoint /api/push/* (Web Push "Uang Masuk") langsung di dev & preview server. */
const pushApiPlugin = (): Plugin => ({
  name: 'pos-push-api',
  configureServer(server) {
    if (server.httpServer) {
      initSocket(server.httpServer);
    }
    server.middlewares.use((req, res, next) => {
      // Polyfill HTTP/2 socket & prevent res.end crash in Node 22
      if (!req.socket && (req as any).stream) {
        (req as any).socket = { destroy: () => (req as any).stream.destroy() } as any;
      }
      const origEnd = res.end;
      (res as any).end = function(...args: any[]) {
        if ((res as any).destroyed) return this;
        try { return origEnd.apply(this, args as any); } catch(e) { return this; }
      };
      next();
    });
    server.middlewares.use(licenseMiddleware())
    server.middlewares.use(pushApiMiddleware())
    server.middlewares.use(manifestMiddleware)
    server.middlewares.use((req, res, next) => {
      if (req.url?.startsWith('/api/saas') || req.url?.startsWith('/api/analytics')) {
        saasApiMiddleware(req, res, next)
      } else {
        next()
      }
    })
  },
  configurePreviewServer(server) {
    if (server.httpServer) {
      initSocket(server.httpServer);
    }
    server.middlewares.use((req, res, next) => {
      if (!req.socket && (req as any).stream) {
        (req as any).socket = { destroy: () => (req as any).stream.destroy() } as any;
      }
      const origEnd = res.end;
      (res as any).end = function(...args: any[]) {
        if ((res as any).destroyed) return this;
        try { return origEnd.apply(this, args as any); } catch(e) { return this; }
      };
      next();
    });
    server.middlewares.use(licenseMiddleware())
    server.middlewares.use(pushApiMiddleware())
    server.middlewares.use(manifestMiddleware)
    server.middlewares.use((req, res, next) => {
      if (req.url?.startsWith('/api/saas') || req.url?.startsWith('/api/analytics')) {
        saasApiMiddleware(req, res, next)
      } else {
        next()
      }
    })
  },
})

// ID unik tiap build. Dipakai klien untuk mendeteksi bahwa aplikasi sudah diperbarui (auto reload).
const BUILD_ID = Date.now().toString()

/** Menulis dist/version.json berisi BUILD_ID yang sama dengan yang ditanam di bundle klien. */
const versionFilePlugin = (): Plugin => ({
  name: 'pos-version-file',
  generateBundle() {
    this.emitFile({ type: 'asset', fileName: 'version.json', source: JSON.stringify({ id: BUILD_ID }) })
  },
})

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), tailwindcss(), pushApiPlugin(), versionFilePlugin()],
  define: {
    __APP_VERSION__: JSON.stringify(BUILD_ID),
  },
  server: {
    host: true,
    // Izinkan akses lewat tunnel (ngrok / Cloudflare Tunnel) agar iOS mendapat HTTPS valid.
    allowedHosts: true,
    // Pre-transform rute utama saat dev server menyala agar klik Back-Office langsung instan
    warmup: {
      clientFiles: [
        './src/Pos.tsx',
        './src/pages/backoffice/Layout.tsx',
        './src/pages/backoffice/StockManagement.tsx',
      ],
    },
  },
  preview: {
    host: true,
    allowedHosts: true,
  },
})
