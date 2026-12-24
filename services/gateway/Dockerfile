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
RUN ./node_modules/.bin/vite build --ssr src/gateway/cli.ts --outDir gateway
RUN ./node_modules/.bin/vite build --ssr src/gateway/transfer.ts --outDir transfer

FROM dependencies AS runtime-dependencies
RUN node --input-type=module <<'JS'
import { readFileSync, writeFileSync } from 'node:fs';
const { dependencies } = JSON.parse(readFileSync('package.json', 'utf8'));
writeFileSync('package.json',JSON.stringify({
 name:'awesome-gateway',private:true,type:'module',
 dependencies:{'better-sqlite3':dependencies['better-sqlite3'],'vk-io':dependencies['vk-io']}
}));
JS
RUN npm prune --omit=dev --offline --ignore-scripts --no-fund --no-audit

FROM base
ENV NODE_ENV=production TZ=UTC
RUN install -d -m 700 -o 1000 -g 1000 /var/lib/gateway/data /var/lib/stack-init /run/gateway-operator /run/awesome-owner-codex \
 && install -d -m 2750 -o 1000 -g 20183 /run/gateway-penek \
 && install -d -m 2750 -o 1000 -g 20184 /run/gateway-openclaw
COPY --from=runtime-dependencies /opt/awesome-bot-app/package.json ./
COPY --from=runtime-dependencies /opt/awesome-bot-app/node_modules ./node_modules
COPY --from=build /opt/awesome-bot-app/gateway ./dist/gateway
COPY --from=build /opt/awesome-bot-app/transfer/transfer.js ./dist/gateway/transfer.js
COPY --chmod=0444 ops/stack/runtime/installation.mjs \
     ops/stack/runtime/network-admission.mjs \
     ops/stack/runtime/operator.mjs \
     ops/stack/runtime/settings.mjs \
     ops/stack/runtime/start.mjs /opt/stack/
RUN chmod 0755 /opt/stack
USER node
ENTRYPOINT ["node","/opt/stack/start.mjs","gateway"]
CMD ["node","dist/gateway/cli.js","start"]
