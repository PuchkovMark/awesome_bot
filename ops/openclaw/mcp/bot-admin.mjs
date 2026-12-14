// Этот клиент не регистрируется в vkbot. Ему нужен отдельный пользователь
// закрытой консоли. Установку и цель команды изменить нельзя.
import { connect } from 'node:net';
import { once } from 'node:events';

const socketPath = '/run/awesome-bot-admin/control.sock';
const operations = ['status', 'logs', 'stop', 'start', 'restart', 'force_restart', 'terminal'];

function response(socket) {
  return new Promise((resolve, reject) => {
    let input = Buffer.alloc(0);
    function close() {
      cleanup();
      reject(Error('disconnected'));
    }
    function cleanup() {
      socket.pause();
      socket.off('data', receive);
      socket.off('close', close);
    }
    function receive(chunk) {
      input = Buffer.concat([input, chunk]);
      if (input.length > 256 * 1024) return close();
      const end = input.indexOf(10);
      if (end < 0) return;
      cleanup();
      // В том же чтении может оказаться начало приглашения терминала.
      if (end + 1 < input.length) socket.unshift(input.subarray(end + 1));
      try {
        const packet = JSON.parse(input.subarray(0, end).toString('utf8'));
        if (typeof packet.nonce !== 'string') throw Error('invalid_response');
        resolve(packet);
      } catch {
        reject(Error('invalid_response'));
      }
    }
    socket.once('close', close);
    socket.on('data', receive);
    socket.resume();
  });
}

export async function connectBotAdmin() {
  if (process.getuid?.() !== 20178 || process.getgid?.() !== 20178) throw Error('forbidden');
  const socket = connect(socketPath);
  socket.on('error', () => socket.destroy());
  let packet;
  let instance;
  async function call(operation) {
    if (!packet || socket.destroyed) throw Error('disconnected');
    const request = { operation, nonce: packet.nonce };
    if (['stop', 'restart', 'force_restart'].includes(operation)) {
      if (!instance) return { ok: false, error: 'stopped' };
      request.instance = instance;
    }
    packet = undefined;
    socket.write(JSON.stringify(request) + '\n');
    packet = await response(socket);
    const { reply } = packet;
    if (reply.ok && Object.hasOwn(reply.value, 'instance')) instance = reply.value.instance;
    return reply;
  }
  try {
    packet = await response(socket);
    const initial = await call('open');
    if (!initial.ok) throw Error('unavailable');
    return {
      initial,
      operations,
      async execute(operation) {
        if (!operations.includes(operation)) throw Error('invalid_operation');
        return call(operation);
      },
      async terminal() {
        const input = process.stdin;
        const output = process.stdout;
        const closed = once(socket, 'close');
        input.setRawMode(true);
        try {
          input.pipe(socket);
          socket.setEncoding('utf8');
          // Данные из документа не должны управлять внешним терминалом владельца.
          socket.on('data', (chunk) => {
            const text = chunk.replace(/\p{Cc}/gu, (char) =>
              '\b\t\r\n'.includes(char) ? char : '',
            );
            if (!output.write(text)) {
              socket.pause();
              output.once('drain', () => socket.resume());
            }
          });
          socket.resume();
          await closed;
        } finally {
          input.unpipe(socket);
          input.setRawMode(false);
          input.pause();
        }
      },
      onClose(callback) {
        if (socket.destroyed) callback();
        else socket.once('close', callback);
      },
      close() {
        socket.destroy();
      },
    };
  } catch (error) {
    socket.destroy();
    throw error;
  }
}
