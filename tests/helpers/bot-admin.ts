import { connect } from 'node:net';
import { createInterface } from 'node:readline';
import type { ServiceReply } from '../../src/contracts/bot-service';

export async function adminClient(path: string) {
  const socket = connect(path);
  socket.on('error', () => socket.destroy());
  const lines = createInterface({ input: socket });
  const input = lines[Symbol.asyncIterator]();
  async function next() {
    const line = await input.next();
    if (line.done) throw Error('admin_closed');
    return JSON.parse(line.value) as { nonce: string; reply: ServiceReply };
  }
  let nonce = (await next()).nonce;
  function send(request: object) {
    socket.write(JSON.stringify({ nonce, ...request }) + '\n');
  }
  return {
    socket,
    send,
    input,
    firstNonce: nonce,
    async call(operation: string, instance?: string) {
      send({ operation, instance });
      const packet = await next();
      nonce = packet.nonce;
      return packet.reply;
    },
  };
}
