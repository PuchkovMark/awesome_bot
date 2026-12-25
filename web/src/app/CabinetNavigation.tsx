import { CabinetSelection, createSelection } from './cabinet-selection';
import './cabinet-navigation.css';
import { createPortal } from 'react-dom';
import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { Button, Drawer, IconButton, Typography, useMediaQuery } from '@mui/material';
import { ThemeToggle } from '../shared/theme/ThemeToggle';
import { canLeaveControls } from '../chats/controls/navigation';
import { isEditor, type LocalSection, type Section, type View } from '../shared/local-route';
const SectionToolbar = createContext<HTMLDivElement | null>(null);

export function SectionAction({ children }: { children: ReactNode }) {
  const host = useContext(SectionToolbar);
  return host ? createPortal(children, host) : children;
}

const icons = {
  overview: 'M3 4h18v16H3zM3 10h18M11 10v10',
  menu: 'M4 6h16M4 12h13M4 18h16',
  collapse: 'M3 4h18v16H3zM10 4v16',
  chats: 'M3 4h18v13H9l-6 4Z M8 9h8 M8 12h5',
  me: 'M12 12a4.5 4.5 0 1 0-.01 0M4 21v-2a5 5 0 0 1 5-5h6a5 5 0 0 1 5 5v2',
  bell: 'M4 17c4-4 0-13 8-13s4 9 8 13H4ZM10 20q2 2 4 0M12 4V2',
  poll: 'M4 4v16h16 M9 8h11 M9 12h7 M9 16h9',
  pin: 'M10 4l10 10 1-1-2-4 2-3-3-3-3 2-4-2-1 1ZM11 6l-6 4 9 9 4-6M9 15l-6 6',
  people:
    'M10 11a4 4 0 1 0-.01 0M3 20v-2a4 4 0 0 1 4-4h6a4 4 0 0 1 4 4v2M17 5a3 3 0 0 1 0 6M19 14q3 1 3 5',
  chart: 'M4 19v-5M10 19V7M16 19v-9M22 19V3',
  tokens: 'M3 6a9 3 0 1 0 18 0 9 3 0 1 0-18 0ZM3 6v12a9 3 0 0 0 18 0V6M3 12a9 3 0 0 0 18 0',
  welcome: 'M9 11a4 4 0 1 0-.01 0M2 20v-2q0-4 7-4t7 4v2M19 7v6M16 10h6',
  rules: 'M5 3h14v18H5zM9 8h6M9 12h6M9 16h4',
  settings: 'M4 7h4m6 0h6M4 17h8m6 0h2M11 10a3 3 0 1 0-.01 0M15 20a3 3 0 1 0-.01 0',
  rights: 'M12 2l8 3v6q0 6-8 11-8-5-8-11V5zM9 11l2 2 4-4',
  memory: 'M4 5v5h5M4 10a9 9 0 1 1 1 7M12 7v6l4 2',
  budget: 'M3 6h18v14H3zM3 6l13-4v4M21 11h-7v4h7',
  on: 'M12 2v10M6 5a9 9 0 1 0 12 0',
  health: 'M2 12h5l3-7 4 14 3-7h5',
  plus: 'M12 4v16M4 12h16',
};

type Icon = keyof typeof icons;
function SymbolIcon({ name }: { name: Icon }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      width="20"
      height="20"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.65"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={icons[name]} />
    </svg>
  );
}
const pages = {
  overview: ['Обзор', 'overview'],
  details: ['Подключение', 'on'],
  budget: ['Лимиты', 'budget'],
  diagnostics: ['Диагностика', 'health'],
  reminders: ['Напоминания беседы', 'bell'],
  polls: ['Опросы', 'poll'],
  pins: ['Закрепления', 'pin'],
  welcome: ['Приветствие и анкета', 'welcome'],
  passport: ['Правила и паспорт', 'rules'],
  behavior: ['Поведение Пенька', 'settings'],
  rights: ['Права и ограничения', 'rights'],
  memory: ['Память и очистка', 'memory'],
  members: ['Участники', 'people'],
  conversation: ['Сообщения и состав', 'chats'],
  activity: ['Работа Пенька', 'chart'],
  tokens: ['Расход токенов', 'tokens'],
} as const;
type Page = Exclude<Section, 'controls'>;
export const CabinetSession = createContext<{
  owner: boolean;
  member?: import('../../../src/contracts/identifiers').UserId | undefined;
  openMember?: (user?: import('../../../src/contracts/identifiers').UserId) => void;
  sidebar: [boolean, (hidden: boolean) => void];
  view: View;
  logout: () => void;
  busy: boolean;
  changeView: () => void;
  list: () => void;
  mine: () => void;
} | null>(null);
type Place = { scope?: string; title: string; role: string; back: () => void } & (
  | { view: 'local'; section: LocalSection; choose: (section: LocalSection) => void }
  | {
      view: 'owner';
      section: Section;
      choose: (section: Section) => void;
      group: boolean;
      active: boolean;
      connected: boolean;
    }
);
export function CabinetNavigation({
  place,
  view,
  children,
  status,
  personal = false,
  initialMetric,
}: {
  place?: Place;
  view: View;
  children: ReactNode;
  status?: ReactNode;
  personal?: boolean;
  initialMetric?: 'messages' | 'web' | 'images' | undefined;
}) {
  const session = useContext(CabinetSession);
  const memory = useMemo(() => {
    const selection = createSelection();
    if (initialMetric === 'messages')
      Object.assign(selection.latest, { messages: 'today', destination: 'messages' });
    else if (initialMetric)
      Object.assign(selection.latest, { metric: initialMetric, report: 'today' });
    return selection;
  }, [place?.scope, view, place?.role, initialMetric]);
  const mobile = useMediaQuery('(max-width: 899px)');
  const reduced = useMediaQuery('(prefers-reduced-motion: reduce)');
  const standalone = useState(false);
  const [collapsed, collapse] = session?.sidebar ?? standalone;
  const [open, toggle] = useState(false);
  const [tools, setTools] = useState<HTMLDivElement | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const header = useRef<HTMLElement>(null);
  const editor = useRef<HTMLElement>(null);
  const afterDrawer = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const node = header.current;
    if (!node || typeof ResizeObserver === 'undefined') return;
    const measure = () =>
      node.parentElement?.style.setProperty(
        '--cabinet-header-height',
        getComputedStyle(node).position === 'sticky' ? node.offsetHeight + 'px' : '0px',
      );
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [mobile, collapsed]);
  const section = place?.section === 'controls' ? 'welcome' : place?.section;
  const title = personal
    ? 'Мои напоминания'
    : (place?.title ?? (view === 'owner' ? 'Диалоги' : 'Мои беседы'));
  const owner = place?.view === 'owner';
  const group = !!place && (!owner || place.group);
  const active = group && (!owner || place.active);
  function show() {
    if (!mobile) {
      collapse(false);
      return;
    }
    window.history.pushState(
      { ...window.history.state, cabinetDrawer: true },
      '',
      window.location.href,
    );
    toggle(true);
  }
  function hide(target: HTMLElement | null = trigger.current) {
    afterDrawer.current = target;
    if (window.history.state?.cabinetDrawer) window.history.back();
    toggle(false);
  }
  useEffect(() => {
    if (!open) return;
    function close() {
      toggle(false);
      afterDrawer.current ??= trigger.current;
    }
    window.addEventListener('popstate', close);
    return () => window.removeEventListener('popstate', close);
  }, [open]);
  useLayoutEffect(() => {
    if (!section && !personal) return;
    editor.current = null;
    heading.current?.focus({ preventScroll: true });
    if (window.scrollY) window.scrollTo(0, 0);
    if (afterDrawer.current) afterDrawer.current = heading.current;
  }, [section, personal]);
  useLayoutEffect(() => {
    if (!mobile && collapsed && document.activeElement === document.body)
      trigger.current?.focus({ preventScroll: true });
  }, [collapsed, mobile]);
  function visit(next: () => void, existing = false) {
    if (existing) {
      if (open) hide();
      return;
    }
    if (!canLeaveControls()) {
      if (open) hide(editor.current ?? trigger.current);
      else editor.current?.focus();
      return;
    }
    if (open) afterDrawer.current = heading.current;
    toggle(false);
    next();
  }
  function choose(page: Section) {
    if (!place) return;
    if (place.view === 'owner') place.choose(page);
    else if (page !== 'budget' && page !== 'diagnostics' && page !== 'details') place.choose(page);
  }
  function links(keys: Page[], label: string) {
    return (
      <div className="nav-group">
        <div className="nav-label">{label}</div>
        {keys.map((key) => (
          <button
            key={key}
            type="button"
            id={'cabinet-section-' + key}
            aria-current={key === section ? 'page' : undefined}
            onClick={() =>
              visit(() => choose(key), key === section && !(key === 'members' && session?.member))
            }
          >
            <SymbolIcon name={pages[key][1]} />
            {pages[key][0]}
          </button>
        ))}
      </div>
    );
  }
  const listLabel = view === 'owner' ? 'Все диалоги' : 'Мои беседы';
  const navigation = (
    <nav aria-label="Разделы кабинета" className="cabinet-navigation">
      <div className="nav-brand">
        <span className="brand">
          <span className="tree-mark" aria-hidden="true" />
          Пенёк
        </span>
        <IconButton
          aria-label={mobile ? 'Закрыть меню' : 'Свернуть меню'}
          onClick={() => (mobile ? hide() : collapse(true))}
        >
          <SymbolIcon name="collapse" />
        </IconButton>
      </div>
      <div className="nav-group">
        <button
          type="button"
          aria-current={!section && !personal ? 'page' : undefined}
          onClick={() =>
            visit(() => (place ? place.back() : session?.list()), !section && !personal)
          }
        >
          <SymbolIcon name="chats" />
          {listLabel}
        </button>
        {session && (
          <button
            type="button"
            aria-current={personal ? 'page' : undefined}
            onClick={() => visit(session.mine, personal)}
          >
            <SymbolIcon name="me" />
            Мои напоминания
          </button>
        )}
      </div>
      {owner &&
        links(
          place.connected ? ['details', 'budget', 'diagnostics'] : ['details', 'diagnostics'],
          'Владельцу',
        )}
      {group && (
        <div className="nav-chat" title={title}>
          {title}
          {mobile && <small>{place.role}</small>}
        </div>
      )}
      {group &&
        links(active ? ['overview', 'members', 'rights'] : ['overview', 'members'], 'Беседа')}
      {place &&
        links(group ? ['conversation', 'activity', 'tokens'] : ['activity', 'tokens'], 'Аналитика')}
      {active && links(['reminders', 'polls', 'pins'], 'Дела беседы')}
      {active && links(['welcome', 'passport', 'behavior', 'memory'], 'Настройки')}
      {session && (
        <div className="nav-bottom">
          <Button color="secondary" disabled={session.busy} onClick={session.logout}>
            Выйти
          </Button>
        </div>
      )}
    </nav>
  );
  return (
    <div className={'cabinet-frame' + (collapsed ? ' is-collapsed' : '')}>
      {mobile ? (
        <Drawer
          open={open}
          disableRestoreFocus
          onClose={() => hide()}
          transitionDuration={reduced ? 0 : 200}
          slotProps={{
            paper: { className: 'cabinet-drawer' },
            transition: {
              onExited: () => {
                const target = afterDrawer.current;
                afterDrawer.current = null;
                if (target?.isConnected) target.focus({ preventScroll: true });
                else if (document.activeElement === document.body) trigger.current?.focus();
              },
            },
          }}
        >
          {navigation}
        </Drawer>
      ) : (
        <aside className="desktop-menu" inert={collapsed}>
          {navigation}
        </aside>
      )}
      <div className="cabinet-page">
        <header ref={header} className="cabinet-top">
          {(collapsed || mobile) && (
            <IconButton
              ref={trigger}
              aria-expanded={mobile ? open : !collapsed}
              aria-label="Открыть меню"
              onClick={show}
            >
              <SymbolIcon name={mobile ? 'menu' : 'collapse'} />
            </IconButton>
          )}
          <div className="cabinet-identity">
            {place ? (
              <strong title={title}>{title}</strong>
            ) : (
              <h1
                tabIndex={-1}
                ref={heading}
                id={view === 'owner' ? 'chats-title' : 'local-list-title'}
              >
                {title}
              </h1>
            )}
            <small>{place?.role ?? (view === 'owner' ? 'Владелец Пенька' : 'Местные права')}</small>
          </div>
          {session?.owner && (
            <Button
              className="cabinet-mode"
              variant="outlined"
              size="small"
              onClick={() => visit(session.changeView)}
            >
              {view === 'owner' ? 'Перейти к местным правам' : 'Перейти в режим владельца'}
            </Button>
          )}
          <div className="connection-status">{status}</div>
          {session && <ThemeToggle />}
        </header>
        <div
          onFocusCapture={(e) => {
            if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement)
              editor.current = e.target;
          }}
          className={'page-body ' + (personal ? 'mine' : (section ?? 'list'))}
        >
          {personal && <div className="personal-actions" ref={setTools} />}
          {section && (
            <div className="section-heading">
              <Typography
                tabIndex={-1}
                component="h1"
                variant="h4"
                ref={heading}
                id={view === 'owner' ? 'chat-detail-title' : 'local-chat-title'}
              >
                {pages[section][0]}
              </Typography>
              {isEditor(section) && <div ref={setTools} />}
            </div>
          )}
          <CabinetSelection.Provider
            value={{
              memory,
              open: (page, initial) => {
                if (!canLeaveControls()) return;
                if (initial) Object.assign(memory.latest, initial);
                choose(page);
              },
            }}
          >
            <SectionToolbar.Provider value={tools}>{children}</SectionToolbar.Provider>
          </CabinetSelection.Provider>
        </div>
      </div>
    </div>
  );
}
