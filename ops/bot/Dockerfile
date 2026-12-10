FROM node:26.13.1-bookworm-slim@sha256:0042e17d232a87a2cd485be1da7900fca4d10a4ad11b29e9285da1d2e54798c9 AS base
WORKDIR /opt/awesome-bot-app

FROM base AS build
ENV ONNXRUNTIME_NODE_INSTALL_CUDA=skip npm_config_nodedir=/usr/local
RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ \
 && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json ./
RUN if [ "$(npm --version)" != 11.20.0 ]; then npm install --global npm@11.20.0; fi
RUN npm ci --no-fund --no-audit
COPY tsconfig.json tsconfig.build.json ./
COPY scripts/build-esm.mjs scripts/
COPY src/ src/
RUN node scripts/build-esm.mjs && npm prune --omit=dev --no-fund --no-audit

FROM base
ARG BOT_BUILD_REVISION=unknown
ENV NODE_ENV=production TZ=UTC BOT_BUILD_REVISION=$BOT_BUILD_REVISION
COPY --from=build /opt/awesome-bot-app/package.json ./
COPY --from=build /opt/awesome-bot-app/dist ./dist
COPY --from=build /opt/awesome-bot-app/node_modules ./node_modules
USER node
ENTRYPOINT ["node", "dist/app/cli.js"]
CMD ["start"]
