import { useEffect, useState } from 'react';

export function Cabinet() {
  const [message, setMessage] = useState('Проверяем вход…');
  useEffect(() => {
    const controller = new AbortController();
    fetch('/api/owner', { signal: controller.signal, cache: 'no-store' })
      .then((response) => {
        if (!controller.signal.aborted)
          setMessage(
            response.status === 401
              ? 'Для доступа нужен аккаунт владельца бота.'
              : 'Не удалось проверить доступ.',
          );
      })
      .catch(() => {
        if (!controller.signal.aborted) setMessage('Не удалось соединиться с сервером кабинета.');
      });
    return () => controller.abort();
  }, []);
  return (
    <main className="cabinet">
      <header className="brand">
        <span className="tree-mark" aria-hidden="true" />
        Пенёк
      </header>
      <section className="panel" aria-labelledby="cabinet-title">
        <h1 id="cabinet-title">Кабинет владельца</h1>
        <p role="status">{message}</p>
      </section>
    </main>
  );
}
