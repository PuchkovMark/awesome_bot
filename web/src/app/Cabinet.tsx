import { clearControlReceipts } from '../chats/controls/control-receipts';
import { MyReminders } from '../chats/MyReminders';
import { CabinetSession } from './CabinetNavigation';
import { SectionErrorBoundary } from '../shared/ui/SectionErrorBoundary';
import { LocalChats } from '../chats/LocalChats';
import { ChatList } from '../chats/ChatList';
import { localRoute, localHash, invalidLocalRoute, type Location } from '../shared/local-route';
import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { canLeaveControls, hasControlDraft } from '../chats/controls/navigation';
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
  const sidebar = useState(false);
  useEffect(() => {
    const mode = history.scrollRestoration;
    history.scrollRestoration = 'manual';
    return () => {
      history.scrollRestoration = mode;
    };
  }, []);
  const [screen, setScreen] = useState<Screen>('loading');
  const [badRoute, setBadRoute] = useState(client.invalidRoute);
  const [route, setRoute] = useState(client.initialRoute);
  const localView =
    screen === 'local' || (!!route && (!('view' in route) || route.view === 'local')) || badRoute;
  const view = localView ? 'local' : 'owner';
  const entry = useRef<number>(history.state?.cabinetEntry ?? 0);
  function goLocal(next?: Location, replace = false) {
    setBadRoute(false);
    const path = window.location.pathname + localHash(next);
    if (window.location.hash !== localHash(next)) {
      const state = { cabinetEntry: ++entry.current };
      if (replace || window.history.state?.cabinetDrawer)
        window.history.replaceState(state, '', path);
      else window.history.pushState(state, '', path);
    }
    setRoute(next);
  }
  const restoreRoute = useEffectEvent(() => {
    if (window.location.hash !== localHash(route) && !canLeaveControls()) {
      window.history.pushState(
        { cabinetEntry: ++entry.current },
        '',
        window.location.pathname + localHash(route),
      );
      return;
    }
    const next = localRoute(window.location.hash);
    setRoute(next);
    const invalid = invalidLocalRoute(window.location.hash);
    setBadRoute(invalid);
  });
  useEffect(() => {
    const restore = () => restoreRoute();
    const beforeUnload = (e: BeforeUnloadEvent) => {
      if (hasControlDraft()) e.preventDefault();
    };
    window.addEventListener('beforeunload', beforeUnload);
    window.addEventListener('hashchange', restore);
    window.addEventListener('popstate', restore);
    return () => {
      window.removeEventListener('beforeunload', beforeUnload);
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
    if (signedIn && !canLeaveControls()) return;
    changeSession().catch(() => setScreen('error'));
  }
  async function changeSession() {
    if (changing.current) return;
    changing.current = true;
    const change = ++version.current;
    setBusy(true);
    setLogoutError(false);
    try {
      const next = await (signedIn
        ? client.logout()
        : client.mini
          ? client.retryEntry()
          : client.signIn());
      if (version.current !== change) return;
      setScreen(next);
      if (signedIn) {
        clearControlReceipts();
        goLocal(undefined, true);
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
      {!signedIn && (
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
              </div>
            </Toolbar>
          </Container>
        </AppBar>
      )}
      <CabinetSession.Provider
        value={{
          sidebar,
          member: route?.section === 'members' ? route.member : undefined,
          openMember: (user) => {
            if (!route || !('chatId' in route)) return;
            if (route.section !== 'members') {
              if (user && canLeaveControls())
                goLocal({ ...route, section: 'members', member: user });
              return;
            }
            if (user) {
              goLocal({ ...route, member: user });
              history.replaceState(
                { ...history.state, memberFromList: true, memberScroll: window.scrollY },
                '',
              );
            } else if (history.state?.memberFromList) history.back();
            else {
              const next = { ...route };
              delete next.member;
              goLocal(next, true);
            }
          },
          owner: screen === 'owner',
          view,
          logout: click,
          busy,
          changeView: () => goLocal({ view: localView ? 'owner' : 'local', section: 'list' }),
          list: () => goLocal({ view, section: 'list' }),
          mine: () => goLocal({ view, section: 'mine' }),
        }}
      >
        <Container
          component="main"
          disableGutters={signedIn}
          maxWidth={signedIn ? false : 'lg'}
          className={signedIn ? 'signed-workspace' : 'cabinet-content'}
        >
          {signedIn && badRoute && (
            <Alert severity="info">
              Ссылка на раздел беседы неполная или устарела. Выберите беседу из списка.
            </Alert>
          )}
          {logoutError && (
            <Alert severity="error">Не удалось завершить сессию. Повторите выход.</Alert>
          )}
          {checking && (
            <>
              <LinearProgress aria-label="Проверка входа" />
              {signedIn && (
                <Button disabled={busy} onClick={click}>
                  Выйти
                </Button>
              )}
            </>
          )}
          <div
            style={{ display: 'contents', visibility: checking ? 'hidden' : undefined }}
            inert={checking}
            aria-hidden={checking}
          >
            {signedIn && route?.section === 'mine' ? (
              <SectionErrorBoundary
                key={view + '-mine'}
                section="мои напоминания"
                navigation={
                  <Button onClick={() => goLocal({ view, section: 'list' })}>К списку</Button>
                }
              >
                <MyReminders
                  client={client}
                  view={view}
                  denied={(error) => {
                    if (error.reason === 'sign_in_required')
                      setScreen(client.mini ? 'reopen' : 'signin');
                    else goLocal({ view, section: 'list' }, true);
                  }}
                />
              </SectionErrorBoundary>
            ) : signedIn && localView ? (
              <SectionErrorBoundary
                key={screen + '-local'}
                resetKey={localHash(route)}
                section="раздел бесед"
                navigation={
                  route && (
                    <Button onClick={() => goLocal({ view: 'local', section: 'list' }, true)}>
                      К списку моих бесед
                    </Button>
                  )
                }
              >
                <LocalChats
                  client={client}
                  access={setScreen}
                  route={route && 'chatId' in route && !('view' in route) ? route : undefined}
                  navigate={(next, replace) =>
                    goLocal(next ?? { view: 'local', section: 'list' }, replace)
                  }
                />
              </SectionErrorBoundary>
            ) : screen === 'owner' ? (
              <SectionErrorBoundary key="owner" section="список диалогов">
                <ChatList
                  client={client}
                  access={setScreen}
                  route={route && 'chatId' in route && 'view' in route ? route : undefined}
                  navigate={(next, replace) =>
                    goLocal(next ?? { view: 'owner', section: 'list' }, replace)
                  }
                />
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
                {screen === 'error' && client.mini && (
                  <Button variant="contained" loading={busy} disabled={busy} onClick={click}>
                    Повторить вход
                  </Button>
                )}
                {screen !== 'loading' && !client.mini && (
                  <Button variant="contained" loading={busy} disabled={busy} onClick={click}>
                    Войти через VK ID
                  </Button>
                )}
              </Paper>
            )}
          </div>
        </Container>
      </CabinetSession.Provider>
    </Box>
  );
}
