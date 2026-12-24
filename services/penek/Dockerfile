FROM node:26.13.1-bookworm-slim@sha256:0042e17d232a87a2cd485be1da7900fca4d10a4ad11b29e9285da1d2e54798c9 AS base
WORKDIR /opt/awesome-bot-app

FROM base AS toolchain
ENV ONNXRUNTIME_NODE_INSTALL_CUDA=skip npm_config_nodedir=/usr/local
RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ \
 && rm -rf /var/lib/apt/lists/*

FROM toolchain AS dependencies
COPY --chmod=0644 package.json package-lock.json ./
RUN if [ "$(npm --version)" != 11.20.0 ]; then npm install --global npm@11.20.0; fi
RUN npm ci --no-fund --no-audit

FROM dependencies AS runtime-dependencies
RUN npm prune --omit=dev --offline --ignore-scripts --no-fund --no-audit

FROM dependencies AS build
COPY tsconfig.json tsconfig.build.json ./
COPY scripts/build-esm.mjs scripts/
COPY src/ src/
RUN node scripts/build-esm.mjs \
 && find dist/gateway -type f ! -name delivery.js ! -name migrations.js ! -name transfer.js -delete \
 && chmod -R a+rX dist

FROM maven:3.9-eclipse-temurin-17@sha256:1a352420f7aba21f5ad08df31bab55f74c013fb491f1ae8ab1dd7ff9ed698584 AS reader
WORKDIR /reader
COPY workers/document-reader/pom.xml .
RUN mvn --batch-mode -q dependency:go-offline
COPY workers/document-reader/src src
RUN mvn --batch-mode -q verify

FROM eclipse-temurin:17-jre@sha256:d5ba8a33c5ed157816c148ec3010926438430d197cd435324c9ef17fd86df75f AS java

FROM toolchain AS document-sandbox
COPY workers/document-sandbox/launcher.c .
RUN gcc -O2 -Wall -Wextra -Werror -o /document-worker launcher.c && chmod 0555 /document-worker

FROM toolchain AS backup-sandbox
COPY workers/backup-sandbox/launcher.c .
RUN gcc -O2 -Wall -Wextra -Werror -o /penek-backup launcher.c && chmod 0555 /penek-backup

FROM toolchain AS admin-sandbox
COPY workers/admin-sandbox/launcher.c .
RUN gcc -O2 -Wall -Wextra -Werror -o /penek-admin-shell launcher.c && chmod 0555 /penek-admin-shell

# Отдельный процесс с собственными библиотеками. При запуске ничего не устанавливает.
FROM base AS search-build
RUN apt-get update && apt-get install -y --no-install-recommends python3-venv ca-certificates && rm -rf /var/lib/apt/lists/*
COPY workers/searxng/requirements.txt /build/
RUN python3 -m venv /build/venv && /build/venv/bin/pip install --no-cache-dir --only-binary=:all: --require-hashes \
    -r /build/requirements.txt --target=/opt/searxng --no-compile
ADD --checksum=sha256:4f9caa6245f2bf1ec0e19dd29f42b945d1f0047ce4a84248b57e33b95a7da4c3 https://codeload.github.com/searxng/searxng/tar.gz/8394d4f5bd83c6ef9487d03c2eace3f5b71047f7 /build/searx.tar.gz
RUN tar xzf /build/searx.tar.gz --strip-components=1 -C /opt/searxng \
    searxng-8394d4f5bd83c6ef9487d03c2eace3f5b71047f7/searx \
    searxng-8394d4f5bd83c6ef9487d03c2eace3f5b71047f7/LICENSE \
 && printf '%s\n' 'VERSION_STRING = VERSION_TAG = DOCKER_TAG = "2026.12.16-8394d4f5b"' \
    'GIT_URL = "https://github.com/searxng/searxng"' 'GIT_BRANCH = "8394d4f5bd83c6ef9487d03c2eace3f5b71047f7"' \
    >/opt/searxng/searx/version_frozen.py \
 && chmod -R a+rX /opt/searxng

FROM toolchain AS search-sandbox
COPY workers/searxng/launcher.c .
RUN gcc -O2 -Wall -Wextra -Werror -o /penek-search launcher.c && chmod 0555 /penek-search

FROM base AS office
RUN apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
    libreoffice-writer fonts-liberation2 fonts-dejavu-core python3-lxml python3-uno sqlite3 \
 && rm -rf /var/lib/apt/lists/*

FROM office AS documents
COPY --from=java /opt/java/openjdk /opt/java/openjdk
COPY --from=reader /reader/target/document-reader-1.0.0.jar /opt/documents/reader.jar
COPY --chmod=0444 workers/document-converter/converter.py /opt/documents/converter.py
COPY --from=document-sandbox /document-worker /usr/local/bin/document-worker

# Только для изолированной проверки разметки и содержимого готовых PDF.
FROM documents AS document-tests
RUN apt-get update && apt-get install -y --no-install-recommends poppler-utils \
 && rm -rf /var/lib/apt/lists/*
USER node

FROM documents AS penek-runtime
COPY --from=search-build /opt/searxng /opt/searxng
COPY --from=search-sandbox /penek-search /usr/local/bin/penek-search
COPY --chmod=0444 workers/searxng/settings.yml workers/searxng/server.py /opt/searxng/
RUN install -d -m 2770 -o root -g 20178 /run/awesome-bot-admin
COPY --from=backup-sandbox /penek-backup /usr/local/bin/penek-backup
COPY --from=admin-sandbox /penek-admin-shell /usr/local/bin/penek-admin-shell

FROM penek-runtime AS penek-standard
ARG BOT_BUILD_REVISION=unknown
ENV NODE_ENV=production TZ=UTC BOT_BUILD_REVISION=$BOT_BUILD_REVISION
COPY --from=build /opt/awesome-bot-app/package.json ./
COPY --from=build /opt/awesome-bot-app/dist ./dist
COPY --from=runtime-dependencies /opt/awesome-bot-app/node_modules ./node_modules
RUN install -d -m 700 -o 1000 -g 1000 /var/lib/penek/data /var/lib/penek/documents /var/lib/stack-init /run/awesome-bot-operator \
 && install -d -m 2750 -o 1000 -g 20180 /run/awesome-bot-service \
 && install -d -m 2750 -o 1000 -g 20182 /run/awesome-cabinet-bot \
 && install -d -m 2750 -o 1000 -g 20183 /run/gateway-penek
COPY --chmod=0444 ops/stack/runtime/installation.mjs \
     ops/stack/runtime/network-admission.mjs \
     ops/stack/runtime/operator.mjs \
     ops/stack/runtime/settings.mjs \
     ops/stack/runtime/start.mjs /opt/stack/
RUN chmod 0755 /opt/stack
USER node
ENTRYPOINT ["node", "/opt/stack/start.mjs", "penek"]
CMD ["node", "dist/app/bot-supervisor.js", "start"]

# Отдельная цель для испытаний речи на linux/amd64. В рабочем слое нет MCP,
# загрузчика моделей, компилятора или каталога с записями.
FROM toolchain AS speech-build
WORKDIR /build
ADD --checksum=sha256:cd702189cb5e608c8bc487f4b151db593c4455925b37cc06ef76b44861911db1 https://codeload.github.com/ggml-org/whisper.cpp/tar.gz/refs/tags/v1.8.5 whisper.tar.gz
ADD --checksum=sha256:7e143e986ce8d76510df5272ecee206bf8e259a77bb9074369767482b16021b3 https://github.com/OrihuelaConde/local-whisper-mcp/releases/download/v1.2.0/local-whisper-mcp-1.2.0-linux-x64.tar.gz libraries.tar.gz
COPY workers/speech/*.c ./
RUN test "$(uname -m)" = x86_64 \
 && tar xf whisper.tar.gz && tar xf libraries.tar.gz ./runtimes/linux-x64 ./LICENSE ./THIRD-PARTY-NOTICES.txt \
 && install -d /opt/speech/lib && cp LICENSE THIRD-PARTY-NOTICES.txt /opt/speech/ \
 && cp runtimes/linux-x64/*.so /opt/speech/lib/ \
 && (cd /opt/speech/lib && for file in libggml*.so; do ln -s "$file" "$file.0"; done && ln -s libwhisper.so libwhisper.so.1) \
 && gcc -Wall -Wextra -Werror -O2 guard.c -o /opt/speech/worker \
 && gcc -Wall -Wextra -Werror -O2 recognize.c -o /opt/speech/recognize \
    -Iwhisper.cpp-1.8.5/include -Iwhisper.cpp-1.8.5/ggml/include -L/opt/speech/lib \
    -Wl,-rpath-link,/opt/speech/lib,--disable-new-dtags,-rpath,/opt/speech/lib -lwhisper \
 && chmod -R a+rX /opt/speech
ADD --checksum=sha256:60ed5bc3dd14eea856493d334349b405782ddcaf0028d4b5df4088345fba2efe https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base.bin /opt/speech/ggml-base.bin
RUN chmod 0444 /opt/speech/ggml-base.bin

FROM penek-standard AS speech-runtime
USER root
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg libgomp1 \
 && rm -rf /var/lib/apt/lists/*
COPY --from=speech-build /opt/speech /opt/speech
USER node

# Без явного --target speech-runtime доступен только готовый текст и синтез.
FROM penek-standard
