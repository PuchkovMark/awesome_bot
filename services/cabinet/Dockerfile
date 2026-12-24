FROM node:26.13.1-bookworm-slim@sha256:0042e17d232a87a2cd485be1da7900fca4d10a4ad11b29e9285da1d2e54798c9 AS base
WORKDIR /opt/awesome-bot-app

FROM base AS dependencies
ENV ONNXRUNTIME_NODE_INSTALL_CUDA=skip npm_config_nodedir=/usr/local
RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ \
 && rm -rf /var/lib/apt/lists/*
COPY --chmod=0644 package.json package-lock.json ./
RUN if [ "$(npm --version)" != 11.20.0 ]; then npm install --global npm@11.20.0; fi
RUN npm ci --no-fund --no-audit

FROM dependencies AS build
COPY tsconfig.json ./
COPY src/ src/
COPY backend/ backend/
COPY web/ web/
RUN npm run web:build && npm run backend:build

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
COPY --from=build /opt/awesome-bot-app/backend/dist ./cabinet-api
COPY --from=build /opt/awesome-bot-app/web/dist ./web/dist
COPY --from=build --chmod=0444 /opt/awesome-bot-app/web/src/fonts/OFL.txt ./licenses/Roboto-OFL.txt
COPY --from=runtime-dependencies /opt/awesome-bot-app/node_modules ./node_modules
RUN chmod -R a+rX ./web/dist ./cabinet-api
RUN install -d -m 700 -o 1000 -g 1000 /var/lib/penek-cabinet /var/lib/stack-init \
 && install -d -m 2750 -o 1000 -g 20182 /run/awesome-cabinet-bot
COPY --chmod=0444 ops/stack/runtime/installation.mjs \
     ops/stack/runtime/network-admission.mjs \
     ops/stack/runtime/operator.mjs \
     ops/stack/runtime/settings.mjs \
     ops/stack/runtime/start.mjs /opt/stack/
RUN chmod 0755 /opt/stack
USER node
EXPOSE 5174
ENTRYPOINT ["node", "/opt/stack/start.mjs", "cabinet"]
CMD ["node", "cabinet-api/cli.js", "--serve-site"]
