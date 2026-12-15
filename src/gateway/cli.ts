import { readFileSync, writeFileSync, rmSync, statSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { gatewayExtensions } from '../channels/vk/gateway-protocol';
import { runGateway } from './service';
const statusFile = '/tmp/vk-gateway-status.json';

function required(name: string) {
  const value = process.env[name]?.trim();
  if (!value) throw Error(name);
  return value;
}
function location(name: string) {
  const value = required(name);
  if (!isAbsolute(value)) throw Error(name);
  return value;
}
async function main() {
  const command = process.argv[2];
  if (command === 'status') {
    const status = JSON.parse(readFileSync(statusFile, 'utf8')) as {
      connected: boolean;
      penek: boolean;
    };
    console.log(
      JSON.stringify({ connected: status.connected === true, penek: status.penek === true }),
    );
    if (!status.connected || Date.now() - statSync(statusFile).mtimeMs > 65000)
      process.exitCode = 1;
    return;
  }
  if (command !== 'start') throw Error('start');
  process.umask(0o077);
  const stop = new AbortController();
  process.once('SIGINT', () => stop.abort());
  process.once('SIGTERM', () => stop.abort());
  const community = Number(required('VK_GROUP_ID'));
  const owner = Number(required('BOT_OWNER_ID').replace(/^vk:/u, ''));
  if (!Number.isSafeInteger(community) || community < 1) throw Error('VK_GROUP_ID');
  if (!Number.isSafeInteger(owner) || owner < 1 || owner >= 2000000000) throw Error('BOT_OWNER_ID');
  try {
    await runGateway(
      {
        token: required('VK_TOKEN'),
        personal: (['privatePhoto', 'privateVoice'] as const).filter((name) =>
          process.env.VK_GATEWAY_ACTIONS?.split(',')
            .map((s) => s.trim())
            .includes(name),
        ),
        ...gatewayExtensions(process.env.VK_GATEWAY_ACTIONS),
        community,
        owner,
        database: location('DATABASE_PATH'),
        socket: location('VK_GATEWAY_SOCKET'),
        ...(process.env.BOT_PRIVATE_BRIDGE_SOCKET && {
          bridgeSocket: location('BOT_PRIVATE_BRIDGE_SOCKET'),
        }),
        ...(process.env.BOT_CODEX_SOCKET && { codexSocket: location('BOT_CODEX_SOCKET') }),
        ...(process.env.VK_GATEWAY_OPERATOR_SOCKET && {
          operatorSocket: location('VK_GATEWAY_OPERATOR_SOCKET'),
        }),
        status(connected, penek) {
          writeFileSync(statusFile, JSON.stringify({ connected, penek }), { mode: 0o600 });
        },
      },
      stop.signal,
    );
  } finally {
    rmSync(statusFile, { force: true });
  }
}
void main().catch((error: unknown) => {
  const reason =
    error instanceof Error && /^(?:[A-Z_]+|gateway_[a-z_]+)$/u.test(error.message)
      ? error.message
      : 'unavailable';
  console.error('gateway: ' + reason);
  process.exitCode = 1;
});
