import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import fs from 'fs';
import path from 'path';
import {build, defineConfig} from 'vite';
import {VitePWA} from 'vite-plugin-pwa';

const OFFLINE_MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
};

function collectRelativeFiles(dir: string, baseDir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, {withFileTypes: true})) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...collectRelativeFiles(full, baseDir));
    } else if (entry.isFile()) {
      const rel = path.relative(baseDir, full).split(path.sep).join('/');
      if (rel !== 'offline-manifest.json') {
        out.push(rel);
      }
    }
  }
  return out;
}

export default defineConfig(() => {
  let pendingBuild: Promise<void> | null = null;

  return {
    plugins: [
      react(),
      tailwindcss(),
      VitePWA({
        registerType: 'autoUpdate',
        includeAssets: [
          'icon.svg',
          'apple-touch-icon.png',
          'pwa-192x192.png',
          'pwa-512x512.png',
          'pwa-maskable-512x512.png',
        ],
        manifest: {
          id: '/',
          name: 'LedgerGrid — Accounting, Inventory & GST Suite',
          short_name: 'LedgerGrid',
          description:
            'Offline-ready multi-PC Windows accounting, inventory management, Profit & Loss, Balance Sheet, and GST return filing suite.',
          theme_color: '#0f172a',
          background_color: '#f0f9ff',
          display: 'standalone',
          start_url: '/',
          scope: '/',
          icons: [
            {
              src: '/pwa-192x192.png',
              sizes: '192x192',
              type: 'image/png',
              purpose: 'any',
            },
            {
              src: '/pwa-512x512.png',
              sizes: '512x512',
              type: 'image/png',
              purpose: 'any',
            },
            {
              src: '/pwa-maskable-512x512.png',
              sizes: '512x512',
              type: 'image/png',
              purpose: 'maskable',
            },
          ],
        },
        workbox: {
          globPatterns: ['**/*.{js,css,html,ico,png,svg,jpg,woff,woff2}'],
          maximumFileSizeToCacheInBytes: 5 * 1024 * 1024,
          runtimeCaching: [
            {
              urlPattern: /^https:\/\/fonts\.googleapis\.com\/.*/i,
              handler: 'CacheFirst',
              options: {
                cacheName: 'google-fonts-cache',
                expiration: {
                  maxEntries: 10,
                  maxAgeSeconds: 60 * 60 * 24 * 365,
                },
                cacheableResponse: {
                  statuses: [0, 200],
                },
              },
            },
            {
              urlPattern: /^https:\/\/fonts\.gstatic\.com\/.*/i,
              handler: 'CacheFirst',
              options: {
                cacheName: 'gstatic-fonts-cache',
                expiration: {
                  maxEntries: 10,
                  maxAgeSeconds: 60 * 60 * 24 * 365,
                },
                cacheableResponse: {
                  statuses: [0, 200],
                },
              },
            },
          ],
        },
        devOptions: {
          enabled: true,
          type: 'module',
        },
      }),
      // Serves compiled dist/ offline bundle during dev preview so Windows Setup Kit always includes offline app files
      {
        name: 'serve-offline-bundle',
        configureServer(server) {
          server.middlewares.use('/__offline_bundle', async (req, res, next) => {
            try {
              const distDir = path.resolve(__dirname, 'dist');
              const manifestPath = path.join(distDir, 'offline-manifest.json');
              if (!fs.existsSync(manifestPath)) {
                if (!pendingBuild) {
                  pendingBuild = build({logLevel: 'silent'}).then(() => {
                    pendingBuild = null;
                  });
                }
                await pendingBuild;
              }
              const reqPath = (req.url || '/').split('?')[0].replace(/^\/+/, '');
              if (!reqPath) {
                next();
                return;
              }
              const target = path.resolve(distDir, decodeURIComponent(reqPath));
              if (!target.startsWith(distDir) || !fs.existsSync(target) || fs.statSync(target).isDirectory()) {
                res.statusCode = 404;
                res.end('Not found');
                return;
              }
              const ext = path.extname(target).toLowerCase();
              res.setHeader('Content-Type', OFFLINE_MIME[ext] || 'application/octet-stream');
              fs.createReadStream(target).pipe(res);
            } catch {
              next();
            }
          });
        },
      },
      // Copies src/assets into dist/ so root-relative URLs like
      // "/src/assets/images/..." (e.g. generate_image output) still resolve
      // in production builds, and emits offline-manifest.json for Windows offline setup bundling.
      {
        name: 'copy-unbundled-src-assets',
        apply: 'build',
        closeBundle(error?: Error): void {
          if (error) {
            return;
          }
          const distDir = path.resolve(__dirname, 'dist');
          const srcAssets = path.resolve(__dirname, 'src/assets');
          const distAssets = path.resolve(distDir, 'src/assets');
          if (fs.existsSync(distDir) && fs.existsSync(srcAssets)) {
            fs.cpSync(srcAssets, distAssets, {recursive: true, force: true});
          }
          if (fs.existsSync(distDir)) {
            const files = collectRelativeFiles(distDir, distDir);
            fs.writeFileSync(
              path.join(distDir, 'offline-manifest.json'),
              JSON.stringify({generatedAt: new Date().toISOString(), files}, null, 2),
            );
          }
        },
      },
    ],
    resolve: {
      alias: {
        '@': path.resolve(__dirname, '.'),
      },
    },
    server: {
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modify—file watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
