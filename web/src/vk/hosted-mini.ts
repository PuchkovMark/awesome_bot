/** Same-origin HTTP в окне API позволяет WebView пройти первое подтверждение Tuna. */
export function hostedMiniFetch(api: URL, launch: string): typeof fetch {
  let connection: Promise<MessagePort> | undefined;
  let seq = 0;
  const pending = new Map<number, (response: Response) => void>();
  async function connect(): Promise<MessagePort> {
    const { openConnectionPanel } = await import('./ConnectionPanel');
    return new Promise((resolve, reject) => {
      let port: MessagePort | undefined;
      function stop() {
        window.removeEventListener('message', ready);
        window.clearTimeout(timer);
      }
      // Переход доступен только до передачи подписанного запуска через порт.
      const panel = openConnectionPanel(() => {
        stop();
        port?.close();
        const target = new URL('/mini', api);
        target.hash = new URLSearchParams({ vk_launch: launch }).toString();
        const local = new URLSearchParams(window.location.hash.slice(1));
        const fields = new URLSearchParams(target.hash.slice(1));
        for (const key of ['chat', 'generation', 'section'])
          if (local.has(key)) fields.set(key, local.get(key)!);
        target.hash = fields.toString();
        window.location.replace(target.href);
      });
      const { frame } = panel;
      const timer = window.setTimeout(() => {
        stop();
        port?.close();
        panel.remove();
        reject(new Error('Сервер кабинета не подтвердил подключение.'));
      }, 120000);
      function ready(e: MessageEvent) {
        if (
          e.origin !== api.origin ||
          e.source !== frame.contentWindow ||
          e.data !== 'cabinet-ready'
        )
          return;
        const channel = new MessageChannel();
        port?.close();
        port = channel.port1;
        port.onmessage = ({ data }) => {
          if (data === 'cabinet-connected') {
            stop();
            panel.hide();
            resolve(channel.port1);
            return;
          }
          if (
            !data ||
            !Number.isSafeInteger(data.id) ||
            !Number.isInteger(data.status) ||
            data.status < 200 ||
            data.status > 599 ||
            typeof data.text !== 'string'
          )
            return;
          pending.get(data.id)?.(
            new Response(data.status === 204 ? null : data.text, {
              status: data.status,
              headers: { 'Content-Type': 'application/json' },
            }),
          );
        };
        frame.contentWindow!.postMessage('cabinet-connect', api.origin, [channel.port2]);
      }
      window.addEventListener('message', ready);
      frame.src = new URL('/mini/transport', api).href;
    });
  }
  return async (input, init = {}) => {
    const url = new URL(String(input), api);
    if (url.origin !== api.origin) throw new Error('Неверный адрес кабинета.');
    const port = await (connection ??= connect().catch((error: unknown) => {
      connection = undefined;
      throw error;
    }));
    const signal = init.signal;
    signal?.throwIfAborted();
    const id = ++seq;
    return new Promise((resolve, reject) => {
      const finish = () => {
        pending.delete(id);
        window.clearTimeout(timeout);
        signal?.removeEventListener('abort', abort);
      };
      const abort = () => {
        finish();
        port.postMessage({ id, cancel: true });
        reject(new DOMException('Запрос отменён', 'AbortError'));
      };
      const timeout = window.setTimeout(() => {
        finish();
        port.postMessage({ id, cancel: true });
        reject(new Error('Нет ответа от кабинета.'));
      }, 20000);
      pending.set(id, (r) => {
        finish();
        resolve(r);
      });
      signal?.addEventListener('abort', abort, { once: true });
      port.postMessage({
        id,
        path: url.pathname,
        method: init.method ?? 'GET',
        body: init.body ?? null,
        authorization: new Headers(init.headers).get('Authorization'),
      });
    });
  };
}
