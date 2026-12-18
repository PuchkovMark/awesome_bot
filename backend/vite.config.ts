import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

const root = fileURLToPath(new URL('./', import.meta.url));
export default defineConfig({
  root,
  publicDir: false,
  build: {
    ssr: true,
    target: 'node26',
    rolldownOptions: {
      input: {
        cli: root + 'src/cli.ts',
        server: root + 'src/server.ts',
        'web-auth-store': root + 'src/web-auth-store.ts',
      },
    },
  },
});
