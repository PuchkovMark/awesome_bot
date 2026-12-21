import { SectionErrorBoundary } from '../shared/ui/SectionErrorBoundary';
import { LocalChats } from '../chats/LocalChats';
import { ChatList } from '../chats/ChatList';
import { localRoute, localHash, invalidLocalRoute, type LocalRoute } from '../shared/local-route';
import { useEffect, useRef, useState } from 'react';
import Alert from '@mui/material/Alert';
import AppBar from '@mui/material/AppBar';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Container from '@mui/material/Container';
import LinearProgress from '@mui/material/LinearProgress';
import Paper from '@mui/material/Paper';
import Toolbar from '@mui/material/Toolbar';
import Typography from '@mui/material/Typography';
import type { CabinetClient, Screen } from '../shared/api';
import { ThemeToggle } from '../shared/theme/ThemeToggle';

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
  const [localView, setLocalView] = useState(client.invalidRoute);
  const [badRoute, setBadRoute] = useState(client.invalidRoute);
  const [route, setRoute] = useState(client.initialRoute);
  function goLocal(next?: LocalRoute, replace = false) {
    setBadRoute(false);
    const path = window.location.pathname + localHash(next);
    if (window.location.hash !== localHash(next)) {
      if (replace) window.history.replaceState(null, '', path);
      else window.history.pushState(null, '', path);
    }
    setRoute(next);
    setLocalView(true);
  }
  useEffect(() => {
    const restore = () => {
      const next = localRoute(window.location.hash);
      setRoute(next);
      const invalid = invalidLocalRoute(window.location.hash);
      setBadRoute(invalid);
      if (next || invalid) setLocalView(true);
    };
    window.addEventListener('hashchange', restore);
    window.addEventListener('popstate', restore);
    return () => {
      window.removeEventListener('hashchange', restore);
      window.removeEventListener('popstate', restore);
    };
  }, []);
  const signedIn = screen === 'owner' || screen === 'local';
  const [checking, setChecking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [logoutError, setLogoutError] = useState(false);
  const version = useRef(0);
  const changing = useRef(false);
  useEffect(() => {
    function update(request: Promise<Screen>) {
      const read = ++version.current;
      request.then(
        (value) => {
          if (version.current === read) {
            setChecking(false);
            setScreen(value);
          }
        },
        () => {
          if (version.current === read) {
            setChecking(false);
            setScreen('error');
          }
        },
      );
    }
    update(client.load());
    const restored = (event: PageTransitionEvent) => {
      if (event.persisted && !changing.current) {
        setChecking(true);
        update(client.read());
      }
    };
    window.addEventListener('pageshow', restored);
    return () => {
      version.current++;
      changing.current = false;
      window.removeEventListener('pageshow', restored);
    };
  }, [client]);
  function click() {
    changeSession().catch(() => setScreen('error'));
  }
  async function changeSession() {
    if (changing.current) return;
    changing.current = true;
    const change = ++version.current;
    setBusy(true);
    setLogoutError(false);
    try {
      const next = await (signedIn ? client.logout() : client.signIn());
      if (version.current !== change) return;
      setScreen(next);
      if (signedIn) {
        goLocal(undefined, true);
        setLocalView(false);
      }
    } catch {
      if (version.current !== change) return;
      if (signedIn) setLogoutError(true);
      else setScreen('error');
    } finally {
      if (version.current === change) {
        changing.current = false;
        setChecking(false);
        setBusy(false);
      }
    }
  }
  const message =
    screen === 'wrong_origin' && client.mini
      ? `Адрес кабинета внутри VK — ${window.location.origin}. Сверьте его с полем «URL для разработки» в настройках мини-приложения и с WEB_ORIGIN на сервере.`
      : messages[screen];
  return (
    <Box className="cabinet">
      <AppBar
        component="header"
        position="static"
        color="transparent"
        elevation={0}
        className="app-header"
      >
        <Container maxWidth="lg">
          <Toolbar disableGutters className="app-toolbar">
            <Typography component="div" variant="h6" className="brand">
              <span className="tree-mark" aria-hidden="true" /> Пенёк
            </Typography>
            <div className="session-bar">
              <ThemeToggle />
              {signedIn && (
                <>
                  {screen === 'owner' && !localView && !route && (
                    <Typography variant="caption" color="text.secondary" className="session-role">
                      {messages.owner}
                    </Typography>
                  )}
                  {screen === 'owner' && (
                    <Button
                      size="small"
                      onClick={() => {
                        const next = !localView && !route;
                        goLocal(undefined, true);
                        setLocalView(next);
                      }}
                    >
                      {localView || route ? 'Общий кабинет' : 'Мои локальные права'}
                    </Button>
                  )}
                  <Button size="small" color="secondary" disabled={busy} onClick={click}>
                    Выйти
                  </Button>
                </>
              )}
            </div>
          </Toolbar>
        </Container>
      </AppBar>
      <Container component="main" maxWidth="lg" className="cabinet-content">
        {signedIn && badRoute && (
          <Alert severity="info">
            Ссылка на раздел беседы неполная или устарела. Выберите беседу из списка.
          </Alert>
        )}
        {logoutError && (
          <Alert severity="error">Не удалось завершить сессию. Повторите выход.</Alert>
        )}
        {checking ? (
          <LinearProgress aria-label="Проверка входа" />
        ) : screen === 'local' || (screen === 'owner' && (localView || route)) ? (
          <SectionErrorBoundary
            key={screen + '-local'}
            resetKey={localHash(route)}
            section="раздел бесед"
            navigation={
              route && <Button onClick={() => goLocal(undefined, true)}>К списку моих бесед</Button>
            }
          >
            <LocalChats client={client} access={setScreen} route={route} navigate={goLocal} />
          </SectionErrorBoundary>
        ) : screen === 'owner' ? (
          <SectionErrorBoundary key="owner" section="список диалогов">
            <ChatList client={client} access={setScreen} />
          </SectionErrorBoundary>
        ) : (
          <Paper
            component="section"
            variant="outlined"
            className="signin-panel"
            aria-labelledby="cabinet-title"
          >
            <Typography component="h1" variant="h4" id="cabinet-title">
              Кабинет бесед
            </Typography>
            <Typography role="status" color="text.secondary">
              {message}
            </Typography>
            {screen === 'loading' && <LinearProgress aria-label="Проверка входа" />}
            {screen !== 'loading' && !client.mini && (
              <Button variant="contained" loading={busy} disabled={busy} onClick={click}>
                Войти через VK ID
              </Button>
            )}
          </Paper>
        )}
      </Container>
    </Box>
  );
}
