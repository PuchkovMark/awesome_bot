FROM node:26.13.1-bookworm-slim@sha256:0042e17d232a87a2cd485be1da7900fca4d10a4ad11b29e9285da1d2e54798c9 AS base
WORKDIR /opt/awesome-bot-app

FROM base AS dependencies
ENV ONNXRUNTIME_NODE_INSTALL_CUDA=skip npm_config_nodedir=/usr/local
RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ \
 && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json ./
RUN if [ "$(npm --version)" != 11.20.0 ]; then npm install --global npm@11.20.0; fi
RUN npm ci --no-fund --no-audit

FROM dependencies AS build
COPY tsconfig.json ./
COPY src/ src/
COPY web/ web/
RUN npm run web:build && ./node_modules/.bin/vite build --ssr src/web/cli.ts --outDir cabinet-api

FROM dependencies AS runtime-dependencies
# Веб-клиент собран в статику. Сервер использует две зависимости из общего lock-файла.
RUN node --input-type=module <<'JS'
import { readFileSync, writeFileSync } from 'node:fs';
const { dependencies } = JSON.parse(readFileSync('package.json', 'utf8'));
const runtime = {
  name: 'awesome-cabinet',
  private: true,
  type: 'module',
  dependencies: { pino: dependencies.pino, 'better-sqlite3': dependencies['better-sqlite3'] },
};
writeFileSync('package.json', JSON.stringify(runtime));
JS
RUN npm prune --omit=dev --offline --ignore-scripts --no-fund --no-audit

FROM base
ENV NODE_ENV=production TZ=UTC
COPY --from=runtime-dependencies /opt/awesome-bot-app/package.json ./
COPY --from=build /opt/awesome-bot-app/cabinet-api ./cabinet-api
COPY --from=build /opt/awesome-bot-app/web/dist ./web/dist
COPY --from=build /opt/awesome-bot-app/web/src/fonts/OFL.txt ./licenses/Roboto-OFL.txt
COPY --from=runtime-dependencies /opt/awesome-bot-app/node_modules ./node_modules
USER node
EXPOSE 5174
ENTRYPOINT ["node", "cabinet-api/cli.js"]
CMD ["--serve-site"]
