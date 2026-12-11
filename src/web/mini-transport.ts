/** Эта страница работает на сервере API. Она принимает запросы только из
 * настроенного окна размещения и обращается только к маршрутам Mini Apps. */
export function miniTransportPage(origin: string) {
  return `<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="referrer" content="no-referrer">
<title>Соединение с кабинетом</title><p>Соединяемся с кабинетом…</p><script>
'use strict';
const hosting = ${JSON.stringify(origin)};
const routes = new Map([['/api/auth/mini','POST'],['/api/access','GET'],['/api/cabinet','POST'],['/api/logout','POST']]);
if (parent !== window) {
  window.addEventListener('message', function connect(event) {
    if (event.origin !== hosting || event.source !== parent || event.data !== 'cabinet-connect' || event.ports.length !== 1) return;
    window.removeEventListener('message', connect);
    const port = event.ports[0];
    port.onmessage = async ({data}) => {
      if (!data || !Number.isSafeInteger(data.id) || routes.get(data.path)!==data.method || !routes.has(data.path)) return;
      try {
        const headers = new Headers({Accept:'application/json'});
        if (location.hostname.endsWith('.a.tuna.free')) headers.set('tuna-skip-browser-warning','1');
        if (typeof data.authorization === 'string') headers.set('Authorization',data.authorization);
        if (data.body != null) headers.set('Content-Type','application/json');
        const response = await fetch(data.path,{method:data.method,body:data.body,headers,cache:'no-store',credentials:'omit',redirect:'error'});
        port.postMessage({id:data.id,status:response.status,text:await response.text()});
      } catch { port.postMessage({id:data.id,status:503,text:'{"error":"unavailable"}'}); }
    };
    port.postMessage('cabinet-connected');
  });
  parent.postMessage('cabinet-ready',hosting);
}
</script></html>`;
}
