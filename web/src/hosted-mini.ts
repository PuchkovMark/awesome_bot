/** Same-origin HTTP в окне API позволяет WebView пройти первое подтверждение Tuna. */
export function hostedMiniFetch(api: URL, launch: string): typeof fetch {
  let connection: Promise<MessagePort> | undefined;
  let seq = 0;
  const pending = new Map<number, (response: Response) => void>();
  function connect(): Promise<MessagePort> {
    const section = document.createElement('section');
    section.className = 'mini-connection';
    const title = document.createElement('h2');
    title.textContent = 'Подключение к кабинету';
    const text = document.createElement('p');
    text.textContent =
      'Если Tuna покажет кнопку «Посетить», нажмите её, чтобы продолжить внутри VK.';
    const frame = document.createElement('iframe');
    frame.title = 'Соединение с сервером кабинета';
    frame.referrerPolicy = 'no-referrer';
    const direct = document.createElement('button');
    direct.type = 'button';
    direct.textContent = 'Продолжить в этом окне VK';
    const hint = document.createElement('p');
    hint.textContent = 'Если кнопка «Посетить» появляется снова, продолжите в этом окне.';
    section.append(title, text, frame, hint, direct);
    return new Promise((resolve, reject) => {
      let port: MessagePort | undefined;
      function stop() {
        window.removeEventListener('message', ready);
        window.clearTimeout(timer);
      }
      // Переход доступен только до передачи подписанного запуска через порт.
      direct.onclick = () => {
        stop();
        port?.close();
        const target = new URL('/mini', api);
        target.hash = new URLSearchParams({ vk_launch: launch }).toString();
        window.location.replace(target.href);
      };
      const timer = window.setTimeout(() => {
        stop();
        port?.close();
        section.remove();
        connection = undefined;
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
            section.hidden = true;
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
      document.body.append(section);
    });
  }
  return async (input, init = {}) => {
    const url = new URL(String(input), api);
    if (url.origin !== api.origin) throw new Error('Неверный адрес кабинета.');
    const port = await (connection ??= connect());
    const id = ++seq;
    return new Promise((resolve, reject) => {
      const timeout = window.setTimeout(() => {
        pending.delete(id);
        reject(new Error('Нет ответа от кабинета.'));
      }, 20000);
      pending.set(id, (r) => {
        pending.delete(id);
        window.clearTimeout(timeout);
        resolve(r);
      });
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
