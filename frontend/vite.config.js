import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const isPlayerDev = process.env.PLAYER_DEV === '1';

function playerDevRewritePlugin() {
  return {
    name: 'player-dev-rewrite',
    configureServer(server) {
      if (!isPlayerDev) return;
      server.middlewares.use((req, _res, next) => {
        if (req.url === '/' || req.url?.startsWith('/?')) {
          const queryIdx = req.url.indexOf('?');
          const suffix = queryIdx >= 0 ? req.url.slice(queryIdx) : '';
          req.url = `/player.html${suffix}`;
        }
        next();
      });
    },
  };
}

export default defineConfig({
  plugins: [react(), playerDevRewritePlugin()],
  server: {
    host: '0.0.0.0',
    port: isPlayerDev ? 5174 : 5173,
    proxy: {
      '/api': {
        target: 'http://localhost:8000',
        changeOrigin: true,
      },
    },
  },
  build: {
    outDir: 'dist',
    assetsDir: 'assets',
    sourcemap: false,
    emptyOutDir: true,
    rollupOptions: {
      input: {
        main: fileURLToPath(new URL('./index.html', import.meta.url)),
        player: fileURLToPath(new URL('./player.html', import.meta.url)),
      },
      output: {
        manualChunks(id) {
          if (!id.includes('node_modules')) return undefined;
          if (id.includes('@applemusic-like-lyrics')) return 'amll';
          if (id.includes('/mdui/')) return 'mdui';
          if (
            id.includes('/react/') ||
            id.includes('/react-dom/') ||
            id.includes('/scheduler/') ||
            id.includes('/jotai/')
          ) {
            return 'react-vendor';
          }
          return undefined;
        },
      },
    },
  },
});
