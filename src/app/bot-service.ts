import { parseServiceRequest, serviceRecord, type ServiceHandler } from '../contracts/bot-service';

/** Только для приватного IPC, созданного родительским супервизором. */
export function bindProcessService(handle: ServiceHandler) {
  async function receive(message: unknown) {
    if (!serviceRecord(message) || typeof message.id !== 'string' || message.id.length > 64) return;
    const request = parseServiceRequest(message.request);
    if (!request) return;
    const reply = await Promise.resolve()
      .then(() => handle(request))
      .catch(() => ({ ok: false, error: 'unavailable' }));
    if (process.connected) process.send?.({ id: message.id, reply }, () => {});
  }
  process.on('message', receive);
  return () => {
    process.off('message', receive);
  };
}
