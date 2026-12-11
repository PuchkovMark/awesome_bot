import { LocalChats } from './ChatParticipants';
import { ChatList } from './ChatList';
import { useEffect, useState } from 'react';
import { Button } from '@vkontakte/vkui';
import type { CabinetClient, Screen } from './api';

const messages: Record<Screen, string> = {
  loading: 'Проверяем вход…',
  signin: 'Войдите с аккаунтом VK, которому доступна аналитика бесед.',
  local: 'Вы вошли с правами своей беседы.',
  owner: 'Вы вошли как владелец бота.',
  denied: 'Для этого аккаунта нет доступных бесед.',
  error: 'Не удалось соединиться с сервисом входа. Попробуйте ещё раз.',
  setup: 'Вход через VK ID пока не настроен.',
  wrong_origin:
    'Откройте кабинет по адресу из WEB_ORIGIN. Для локального входа через VK ID это http://localhost.',
  mini_setup: 'Для этого мини-приложения ещё не настроен защищённый ключ.',
  mini_clock:
    'Часы сервера кабинета отстают от времени VK. Для входа нужна синхронизация времени на сервере.',
  reopen: 'Чтобы войти, закройте и снова откройте мини-приложение в VK.',
  unverified: 'VK не подтвердил связь с профилем ВКонтакте. Доступ закрыт.',
};

export function Cabinet({ client }: { client: CabinetClient }) {
  const [screen, setScreen] = useState<Screen>('loading');
  const [localView, setLocalView] = useState(false);
  const signedIn = screen === 'owner' || screen === 'local';
  const [busy, setBusy] = useState(false);
  const [logoutError, setLogoutError] = useState(false);
  useEffect(() => {
    let active = true;
    void client.load().then((value) => {
      if (active) setScreen(value);
    });
    const restored = (event: PageTransitionEvent) => {
      if (event.persisted)
        void client
          .read()
          .catch(() => 'error' as const)
          .then((value) => {
            if (active) setScreen(value);
          });
    };
    window.addEventListener('pageshow', restored);
    return () => {
      active = false;
      window.removeEventListener('pageshow', restored);
    };
  }, [client]);
  async function click() {
    setBusy(true);
    setLogoutError(false);
    try {
      setScreen(await (signedIn ? client.logout() : client.signIn()));
    } catch {
      if (signedIn) setLogoutError(true);
      else setScreen('error');
    } finally {
      setBusy(false);
    }
  }
  const message =
    screen === 'wrong_origin' && client.mini
      ? `Адрес кабинета внутри VK — ${window.location.origin}. Сверьте его с полем «URL для разработки» в настройках мини-приложения и с WEB_ORIGIN на сервере.`
      : messages[screen];
  return (
    <main className="cabinet">
      <header className="brand">
        <span className="tree-mark" aria-hidden="true" />
        Пенёк
      </header>
      {signedIn && (
        <div className="session-bar">
          <span>{messages[screen]}</span>
          {screen === 'owner' && (
            <button className="subtle" onClick={() => setLocalView((v) => !v)}>
              {localView ? 'Общий кабинет' : 'Мои локальные права'}
            </button>
          )}
          <button className="subtle" disabled={busy} onClick={click}>
            Выйти
          </button>
          {logoutError && <span role="alert">Не удалось завершить сессию. Повторите выход.</span>}
        </div>
      )}
      {screen === 'local' || (screen === 'owner' && localView) ? (
        <LocalChats client={client} />
      ) : screen === 'owner' ? (
        <ChatList client={client} access={setScreen} />
      ) : (
        <section className="panel" aria-labelledby="cabinet-title">
          <h1 id="cabinet-title">Кабинет владельца</h1>
          <p role="status">
            {logoutError ? 'Не удалось завершить сессию. Повторите выход.' : message}
          </p>
          {screen !== 'loading' && !client.mini && (
            <Button
              className="action"
              size="l"
              mode="primary"
              loading={busy}
              disabled={busy}
              onClick={click}
            >
              Войти через VK ID
            </Button>
          )}
        </section>
      )}
    </main>
  );
}
