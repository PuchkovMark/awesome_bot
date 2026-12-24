FROM ghcr.io/openclaw/openclaw:2026.12.7@sha256:130ce30aa55de9bd93d766fdfe6a11fc551515c5fd138a1cf2812f668e374cb0
USER root
RUN rm /usr/local/bin/openclaw && rmdir /home/node/.openclaw/workspace \
 && groupadd -g 20178 penek-admin \
 && useradd --no-create-home --no-log-init --uid 20178 --gid 20178 --shell /usr/sbin/nologin --home /nonexistent penek-admin \
 && install -d -m 2770 -o root -g 20178 /run/awesome-bot-admin \
 && install -d -m 2750 -o 1000 -g 20180 /run/awesome-bot-service \
 && install -d -m 2750 -o 1000 -g 20184 /run/gateway-openclaw \
 && install -d -m 700 -o 1000 -g 1000 /home/node/.openclaw /workspace /var/lib/stack-init
COPY ops/openclaw/private-bridge/ /opt/awesome-vk-private/
COPY ops/openclaw/mcp/ /app/awesome-bot-mcp/
COPY ops/openclaw/admin-session.mjs ops/openclaw/verify-config.mjs /app/
COPY --chmod=0444 ops/stack/runtime/installation.mjs \
     ops/stack/runtime/network-admission.mjs \
     ops/stack/runtime/operator.mjs \
     ops/stack/runtime/settings.mjs \
     ops/stack/runtime/start.mjs /opt/stack/
RUN chmod 0755 /opt/stack
COPY --chmod=555 services/openclaw/terminal.mjs /usr/local/bin/openclaw
RUN chmod -R a+rX /opt/awesome-vk-private /app/awesome-bot-mcp /app/admin-session.mjs /app/verify-config.mjs /opt/stack
# Профиль собирается без ключей, до появления томов и процесса агента.
RUN --mount=type=bind,source=ops/openclaw,target=/seed,readonly \
    node /seed/prepare-config.mjs /tmp/sqlite --fresh --bot --private \
 && mv /tmp/sqlite/live /run/awesome-owner-live \
 && chown -R 1000:1000 /run/awesome-owner-live \
 && rm -rf /tmp/sqlite
USER node
ENTRYPOINT ["tini", "-s", "--", "node", "/opt/stack/start.mjs", "openclaw"]
CMD ["node", "/app/openclaw.mjs", "gateway", "--bind", "loopback", "--port", "18789"]
