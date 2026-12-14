FROM ghcr.io/openclaw/openclaw:2026.12.7@sha256:130ce30aa55de9bd93d766fdfe6a11fc551515c5fd138a1cf2812f668e374cb0 AS base
USER root
RUN apt-get update \
 && apt-get install -y --no-install-recommends jq postgresql-client python-is-python3 \
 && rm -rf /var/lib/apt/lists/* \
 && install -d -m 700 -o node -g node /home/node/.openclaw \
 && rm /usr/local/bin/openclaw
RUN install -d -m 755 /etc/awesome-personal \
 && install -d -m 750 -o node -g node /run/awesome-owner-config /run/awesome-owner-live /run/awesome-owner-runner
COPY private-bridge/ /opt/awesome-vk-private/
COPY mcp/ /app/awesome-bot-mcp/
ENTRYPOINT ["tini", "-s", "--"]
CMD ["openclaw", "gateway", "--bind", "loopback", "--port", "18789"]

FROM base AS legacy
COPY --chmod=444 openclaw-postgres.json /etc/awesome-personal/openclaw.json
COPY owner-work/ /app/awesome-owner-work/
COPY --chmod=755 start-postgres.sh /usr/local/bin/openclaw
USER node

FROM base AS sqlite
RUN groupadd -g 20178 penek-admin \
 && useradd --no-create-home --no-log-init --uid 20178 --gid 20178 --shell /usr/sbin/nologin --home /nonexistent penek-admin \
 && install -d -m 2770 -o root -g 20178 /run/awesome-bot-admin
COPY --chmod=555 admin-session.mjs /app/admin-session.mjs
COPY --chmod=444 openclaw.json /etc/awesome-personal/openclaw.json
COPY --chmod=555 verify-config.mjs /app/verify-config.mjs
COPY --chmod=755 start.sh /usr/local/bin/openclaw
USER node
