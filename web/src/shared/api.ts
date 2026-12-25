import { isMemberUpdate } from '../../../src/contracts/cabinet-participants';
import {
  validRefresh,
  validPanel,
  type PanelMetrics,
} from '../../../src/contracts/cabinet-refresh';
import { validMemberResponse } from '../../../src/contracts/member-response';
import { validSchedule, type CabinetSchedule } from '../../../src/contracts/cabinet-reminders';
import { validReportReply } from '../../../src/contracts/cabinet-report-response';
import { validListReply } from '../../../src/contracts/cabinet-list-response';
import { localRoute, localHash, invalidLocalRoute } from './local-route';
import {
  validResetCard,
  validBudget,
  type CabinetChats,
  type CabinetQuery,
  type CabinetDiagnostics,
  type CabinetSettings,
  type CabinetBudget,
  type CabinetChange,
  type ResetQuery,
  type ResetCard,
  type CommandProgress,
  type CommandWrite,
} from '../../../src/contracts/cabinet-bot';
import type {
  MemberChat,
  MemberChatList,
  MemberReport,
} from '../../../src/contracts/cabinet-participants';
import type { CabinetLiveSnapshot } from '../../../src/contracts/cabinet-live';
import type { CabinetReport } from '../../../src/contracts/cabinet-reports';
import type { CabinetSectionResult } from '../../../src/contracts/cabinet-report-section';

import {
  validOutcome,
  controlWrite,
  controlReceipt,
  controlRead,
  type ControlOutcome,
  validControls,
  type ControlState,
} from '../../../src/contracts/cabinet-controls';
type DetailQuery = Exclude<CabinetQuery, { operation: 'chats' }>;
type Details = Record<CabinetChange['operation'], CommandWrite> & {
  command_status: CommandProgress;
} & Record<ResetQuery['operation'], ResetCard> & {
    settings: CabinetSettings;
    diagnostics: CabinetDiagnostics;
    budget: CabinetBudget;
    my_reminders: CabinetSchedule;
    group_reminders: CabinetSchedule;
    owner_controls: ControlState;
    owner_change: ControlOutcome;
    owner_prepare: ControlOutcome;
    owner_receipt: ControlOutcome;
    local_change: ControlOutcome;
    local_prepare: ControlOutcome;
    local_receipt: ControlOutcome;
    local_controls: ControlState;
    local_chat: { chat: MemberChat };
    member_chats: MemberChatList;
    members: MemberReport;
    panel_metrics: PanelMetrics;
    member_check: import('../../../src/contracts/cabinet-participants').MemberPermission;
    member_gallery: import('../../../src/contracts/cabinet-participants').MemberDrawings;
    member_stats: import('../../../src/contracts/cabinet-participants').MemberMetrics;
    member_card: import('../../../src/contracts/cabinet-participants').MemberCardData;
    member_image: import('../../../src/contracts/cabinet-participants').MemberImageData;
    watch: CabinetLiveSnapshot;
    report: CabinetReport;
    local_report: CabinetSectionResult;
  };
export class CabinetError extends Error {
  readonly reason: string;
  constructor(reason: string, message: string) {
    super(message);
    this.reason = reason;
  }
}
export type Screen =
  | 'loading'
  | 'signin'
  | 'local'
  | 'owner'
  | 'denied'
  | 'error'
  | 'setup'
  | 'wrong_origin'
  | 'mini_setup'
  | 'mini_clock'
  | 'reopen'
  | 'unverified';
export function createCabinetClient(
  address: URL,
  replace: (path: string) => void,
  navigate: (url: string) => void,
  fetcher = fetch,
  embedded = false,
  hostedApi?: string,
) {
  let initial: Promise<Screen> | undefined;
  // При переходе с VK Hosting на сервер фрагмент остаётся в WebView и удаляется до обмена.
  const forwarded =
    !hostedApi && address.pathname === '/mini' && !address.search
      ? new URLSearchParams(address.hash.slice(1)).get('vk_launch')
      : null;
  const launch = address.search || forwarded || '';
  const params = new URLSearchParams(launch);
  const mini =
    !!hostedApi ||
    embedded ||
    address.pathname === '/mini' ||
    params.has('sign') ||
    [...params.keys()].some((k) => k.startsWith('vk_'));
  const callback =
    !mini &&
    (address.pathname === '/auth/return' ||
      (address.pathname === '/' && (params.has('code') || params.has('error'))));
  let token: string | undefined;
  let retryLaunch = false;
  const remote = mini && hostedApi ? new URL(hostedApi) : undefined;
  const endpoint = (path: string) => (remote ? new URL(path, remote).href : path);
  let route = localRoute(address.hash);
  if (callback) {
    try {
      route ??= localRoute(sessionStorage.getItem('cabinet-return-route') ?? '');
      sessionStorage.removeItem('cabinet-return-route');
    } catch {
      /* Хранилище WebView может быть выключено. */
    }
    replace('/' + localHash(route));
  }
  if (mini) replace((remote ? address.pathname : '/mini') + localHash(route));

  function apiHeaders() {
    const headers = new Headers({ Accept: 'application/json' });
    // Mini Apps обращается к API без cookie первого посещения туннеля.
    const apiAddress = remote ?? address;
    if (apiAddress.protocol === 'https:' && apiAddress.hostname.endsWith('.a.tuna.free'))
      headers.set('tuna-skip-browser-warning', '1');
    if (mini && token) headers.set('Authorization', 'Bearer ' + token);
    return headers;
  }
  function post(path: string, body?: object, signal?: AbortSignal) {
    const headers = apiHeaders();
    const options: RequestInit = {
      method: 'POST',
      ...(signal && { signal }),
      cache: 'no-store',
      credentials: mini ? 'omit' : 'same-origin',
      headers,
    };
    if (body) {
      headers.set('Content-Type', 'application/json');
      options.body = JSON.stringify(body);
    }
    return fetcher(endpoint(path), options);
  }
  async function access(response: Response): Promise<Screen> {
    if (response.status === 200) {
      const { role } = await response.json();
      return role === 'owner' || role === 'local' ? role : 'error';
    }
    const result = await response.json().catch(() => ({}));
    if (response.status === 401) {
      if (mini && result.detail === 'server_clock') return 'mini_clock';
      return mini ? 'reopen' : 'signin';
    }
    if (result.error === 'wrong_origin') return 'wrong_origin';
    if (response.status === 403) return 'denied';
    if (result.error === 'vk_id_not_configured') return 'setup';
    if (result.error === 'mini_not_configured') return 'mini_setup';
    if (result.error === 'profile_unverified') return 'unverified';
    return 'error';
  }
  async function read(): Promise<Screen> {
    if (mini && !token) return 'reopen';
    return access(
      await fetcher(endpoint('/api/access'), {
        cache: 'no-store',
        credentials: mini ? 'omit' : 'same-origin',
        headers: apiHeaders(),
      }),
    );
  }
  async function initialize(): Promise<Screen> {
    if (mini) {
      if (!params.has('sign')) return 'reopen';
      retryLaunch = false;
      const result = await post('/api/auth/mini', { launch });
      retryLaunch = result.status === 503;
      if (!result.ok) return access(result);
      const session = await result.json();
      if (typeof session.token !== 'string' || !session.token) return 'error';
      token = session.token;
      return read();
    }
    if (!callback) return read();
    if (params.has('error')) return 'signin';
    const result = await post('/api/auth/vk-id/finish', {
      state: params.get('state'),
      code: params.get('code'),
      device_id: params.get('device_id'),
    });
    return result.ok ? read() : access(result);
  }
  return {
    mini,
    async detail<Q extends DetailQuery>(
      query: Q,
      signal?: AbortSignal,
    ): Promise<Details[Q['operation']]> {
      const response = await post('/api/cabinet', query, signal);
      if (!response.ok) {
        const reason =
          response.status === 401
            ? 'sign_in_required'
            : response.status === 403
              ? 'forbidden'
              : response.status === 409
                ? 'stale_request'
                : ((await response.json().catch(() => ({}))).error ?? 'unavailable');
        const message =
          response.status === 409
            ? 'Подключение изменилось. Обновите список.'
            : response.status === 401 || response.status === 403
              ? 'Доступ к этим данным закрыт.'
              : reason === 'not_sent'
                ? 'Команда не отправлена.'
                : reason === 'invalid_request'
                  ? 'Действие недоступно.'
                  : 'Данные бота временно недоступны';
        throw new CabinetError(reason, message);
      }
      const value: unknown = await response.json();
      if (query.operation === 'panel_metrics' && !validPanel(query, value))
        throw new CabinetError('unavailable', 'Показатели временно недоступны.');
      if (
        query.operation === 'watch' &&
        query.topic &&
        !validRefresh(query.topic, value, query.guard)
      )
        throw new CabinetError('unavailable', 'Не удалось сверить показатели.');
      if (
        (query.operation === 'member_card' ||
          query.operation === 'member_image' ||
          isMemberUpdate(query)) &&
        !validMemberResponse(query, value)
      )
        throw new CabinetError('unavailable', 'Не удалось проверить данные участника.');
      if (
        (controlWrite(query.operation) || controlReceipt(query.operation)) &&
        !validOutcome(value)
      )
        throw new CabinetError('unavailable', 'Результат неизвестен');
      if (
        (query.operation === 'my_reminders' || query.operation === 'group_reminders') &&
        !validSchedule(query, value)
      )
        throw new CabinetError('unavailable', 'Не удалось проверить расписание.');
      if (query.operation === 'budget' && !validBudget(value))
        throw new CabinetError('unavailable', 'Не удалось проверить остаток токенов.');
      if (controlRead(query.operation) && !validControls(value))
        throw new CabinetError('unavailable', 'Настройки временно недоступны');
      if (
        (query.operation === 'member_chats' || query.operation === 'local_chat') &&
        !validListReply(query, value)
      )
        throw new CabinetError('unavailable', 'Данные бота временно недоступны');
      if (
        (query.operation === 'report' || query.operation === 'local_report') &&
        !validReportReply(query, value)
      )
        throw new CabinetError('unavailable', 'Данные бота временно недоступны');
      if (
        'revision' in query &&
        query.operation !== 'continue_chat' &&
        !validResetCard(query, value)
      )
        throw new CabinetError('unavailable', 'Данные бота временно недоступны');
      return value as Details[Q['operation']];
    },
    async chats(
      after: CabinetChats['next'],
      signal?: AbortSignal,
    ): Promise<CabinetChats | 'error' | 'denied' | 'signin' | 'reopen'> {
      const response = await post(
        '/api/cabinet',
        after ? { operation: 'chats', after } : { operation: 'chats' },
        signal,
      );
      if (response.status === 401) return mini ? 'reopen' : 'signin';
      if (response.status === 403) return 'denied';
      if (!response.ok) return 'error';
      const page = await response.json();
      return validListReply({ operation: 'chats' }, page) ? page : 'error';
    },
    initialRoute: route,
    invalidRoute: invalidLocalRoute(address.hash),
    load() {
      return (initial ??= initialize().catch(() => 'error' as const));
    },
    read,
    async retryEntry(): Promise<Screen> {
      if (!mini || token) return read();
      if (!retryLaunch) return 'reopen';
      initial = initialize().catch(() => 'error' as const);
      return initial;
    },
    async signIn(): Promise<Screen> {
      if (mini) return 'reopen';
      const response = await post('/api/auth/vk-id/start');
      if (!response.ok) return access(response);
      const result = await response.json();
      if (typeof result.url !== 'string' || new URL(result.url).origin !== 'https://id.vk.ru')
        return 'error';
      try {
        const hash = localHash(localRoute(window.location.hash) ?? route);
        if (hash) sessionStorage.setItem('cabinet-return-route', hash);
        else sessionStorage.removeItem('cabinet-return-route');
      } catch {
        /* Вход работает и без сохранения закладки. */
      }
      navigate(result.url);
      return 'loading';
    },
    async logout(): Promise<Screen> {
      const result = await post('/api/logout');
      if (result.status !== 204) throw new Error('logout_failed');
      token = undefined;
      const next = mini ? 'reopen' : 'signin';
      initial = Promise.resolve(next);
      return next;
    },
  };
}
export type CabinetClient = ReturnType<typeof createCabinetClient>;
