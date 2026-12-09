import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
export default defineConfig({
  base: './',
  plugins: [react(), {
    name: 'offline-worker',
    generateBundle(_, bundle) {
      const files = ['./', './index.html', ...Object.keys(bundle).map(x => './' + x)];
      const version = JSON.stringify(files);
      this.emitFile({ type: 'asset', fileName: 'sw.js', source: `const CACHE = 'label-editor-' + ${JSON.stringify(Buffer.from(version).toString('base64'))};\nconst FILES = ${JSON.stringify(files)};\nself.addEventListener('install', e => e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES))));\nself.addEventListener('activate', e => e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k.startsWith('label-editor-') && k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())));\nself.addEventListener('fetch', e => { if(e.request.method === 'GET' && new URL(e.request.url).origin === self.location.origin) e.respondWith(fetch(e.request).catch(() => caches.match(e.request))); });` });
    }
  }],
  server: { host: '0.0.0.0', allowedHosts: true },
  preview: { host: '0.0.0.0', allowedHosts: true }
});
