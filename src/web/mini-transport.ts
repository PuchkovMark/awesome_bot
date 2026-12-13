/** Эта страница работает на сервере API. Она принимает запросы только из
 * настроенного окна размещения и обращается только к маршрутам Mini Apps. */
export function miniTransportPage(origins: readonly string[]) {
  return `<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="referrer" content="no-referrer">
<title>Соединение с кабинетом</title><p>Соединяемся с кабинетом…</p><script>
'use strict';
const hosting = ${JSON.stringify(origins)};
const routes = new Map([['/api/auth/mini','POST'],['/api/access','GET'],['/api/cabinet','POST'],['/api/logout','POST']]);
if (parent !== window) {
  window.addEventListener('message', function connect(event) {
    if (!hosting.includes(event.origin) || event.source !== parent || event.data !== 'cabinet-connect' || event.ports.length !== 1) return;
    window.removeEventListener('message', connect);
    const port = event.ports[0];
    const requests = new Map();
    port.onmessage = async ({data}) => {
      if (data?.cancel===true) { requests.get(data.id)?.abort(); return; }
      if (!data || !Number.isSafeInteger(data.id) || routes.get(data.path)!==data.method || !routes.has(data.path)) return;
      const controller = new AbortController();
      requests.set(data.id,controller);
      try {
        const headers = new Headers({Accept:'application/json'});
        if (location.hostname.endsWith('.a.tuna.free')) headers.set('tuna-skip-browser-warning','1');
        if (typeof data.authorization === 'string') headers.set('Authorization',data.authorization);
        if (data.body != null) headers.set('Content-Type','application/json');
        const response = await fetch(data.path,{method:data.method,body:data.body,headers,signal:controller.signal,cache:'no-store',credentials:'omit',redirect:'error'});
        port.postMessage({id:data.id,status:response.status,text:await response.text()});
      } catch { if (!controller.signal.aborted) port.postMessage({id:data.id,status:503,text:'{"error":"unavailable"}'}); }
      finally { requests.delete(data.id); }
    };
    port.postMessage('cabinet-connected');
  });
  for (const origin of hosting) parent.postMessage('cabinet-ready',origin);
}
</script></html>`;
}
