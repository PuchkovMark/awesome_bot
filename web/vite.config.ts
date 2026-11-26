import { fileURLToPath } from 'node:url';
import { createLogger, defineConfig, loadEnv } from 'vite';

const root = fileURLToPath(new URL('./', import.meta.url));
const project = fileURLToPath(new URL('../', import.meta.url));
const dependencies = fileURLToPath(new URL('../node_modules/', import.meta.url));

export default defineConfig(({ mode, command }) => {
  const origin = loadEnv(mode, project, 'WEB_ORIGIN').WEB_ORIGIN || 'http://localhost';
  const logger = createLogger();
  // Ошибка прокси Vite может содержать адрес возврата или подписанные параметры запуска.
  if (command === 'serve')
    logger.error = () => process.stderr.write('Ошибка сервера интерфейса кабинета.\n');
  const local = {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
    allowedHosts: [new URL(origin).hostname],
    headers: {
      'Referrer-Policy': 'no-referrer',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    },
    proxy: { '/api': 'http://127.0.0.1:5174' },
  };
  return {
    root,
    customLogger: logger,
    publicDir: false,
    build: {
      rolldownOptions: {
        onLog(level, log, forward) {
          // VKUI помечает компоненты для React Server Components. Кабинет выполняется в браузере.
          if (log.code === 'MODULE_LEVEL_DIRECTIVE' && log.message.includes('"use client"')) return;
          forward(level, log);
        },
      },
    },
    server: {
      ...local,
      fs: {
        strict: true,
        allow: [root, dependencies],
        deny: [
          '**/.*/**',
          '**/.*',
          '**/tests/**',
          '**/vite.config.*',
          '**/tsconfig.json',
          '**/*.sqlite*',
          '**/*.{pem,crt,key}',
        ],
      },
    },
    preview: local,
  };
});
