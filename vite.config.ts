import { writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';

const root = (p: string) => fileURLToPath(new URL(p, import.meta.url));

/** Dev only: lets the tuning panel save its values back to carConfig.json. */
function saveCarConfig(): Plugin {
  let savedAt = 0;
  return {
    name: 'save-car-config',
    apply: 'serve',
    // The page already has the values it just saved, so don't reload it mid-drive.
    hotUpdate({ file }) {
      if (file.endsWith('carConfig.json') && Date.now() - savedAt < 3000) return [];
    },
    configureServer(server) {
      server.middlewares.use('/__save-car-config', (req, res) => {
        const reply = (code: number, text: string) => { res.statusCode = code; res.end(text); };
        // A JSON content type forces a CORS preflight, so other sites cannot write this file.
        if (req.method !== 'POST' || req.headers['content-type'] !== 'application/json') {
          return reply(405, 'POST JSON only');
        }
        let body = '';
        req.on('data', (c) => { body += c; if (body.length > 20_000) req.destroy(); });
        req.on('end', async () => {
          try {
            const data = JSON.parse(body);
            if (typeof data?.mass !== 'number') return reply(400, 'Not a car config');
            savedAt = Date.now();
            await writeFile(root('./src/vehicle/carConfig.json'), JSON.stringify(data, null, 2) + '\n');
            reply(200, 'saved');
          } catch (e) { reply(400, String(e)); }
        });
      });
    },
  };
}

export default defineConfig({
  plugins: [saveCarConfig()],
  server: { port: 5183, strictPort: true },
  preview: { port: 5184, strictPort: true },
  build: {
    chunkSizeWarningLimit: 4000,
    rollupOptions: { input: { main: root('./index.html'), bench: root('./bench.html') } },
  },
});
