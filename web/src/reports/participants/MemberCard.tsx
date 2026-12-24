import { MemberStatistics } from './MemberStatistics';
import { MemberGallery, MemberPicture } from './MemberGallery';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Alert, Button, Paper } from '@mui/material';
import type { MemberSelection } from '../../../../src/contracts/cabinet-participants';
import type { CabinetTarget } from '../../../../src/contracts/cabinet-bot';
import { CabinetError, type CabinetClient } from '../../shared/api';
import { useLiveRead } from '../../shared/live/useLiveRead';
import { useLiveStamp } from '../../shared/live/LiveChanges';
import { PeriodButtons, RefreshReport, ReportUpdate } from '../ReportControls';
import { LiveValuePeriod } from '../../shared/ui/LiveValue';
import { MemberAccessButton } from './MemberAccess';

type Props = {
  client: CabinetClient;
  chat: CabinetTarget & { title?: string | null };
  view: MemberSelection['view'];
  user: MemberSelection['user'];
  initialPeriod: MemberSelection['period'];
  back: () => void;
  denied?: (e: CabinetError) => void;
};

export function MemberCard(props: Props) {
  const [visible, setVisible] = useState(!document.hidden);
  const focus = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => focus.current?.focus({ preventScroll: true }), []);
  useEffect(() => {
    const hide = () => setVisible(false);
    const sync = () => setVisible(!document.hidden);
    document.addEventListener('visibilitychange', sync);
    window.addEventListener('pagehide', hide);
    window.addEventListener('pageshow', sync);
    return () => {
      document.removeEventListener('visibilitychange', sync);
      window.removeEventListener('pagehide', hide);
      window.removeEventListener('pageshow', sync);
    };
  }, []);
  const [period, change] = useState(props.initialPeriod);
  return (
    <article className="person-card" aria-label="Карточка участника">
      <Button ref={focus} onClick={props.back}>
        ← К участникам
      </Button>
      {visible && <CardContents {...props} period={period} change={change} />}
    </article>
  );
}
function CardContents({
  client,
  denied,
  chat,
  view,
  user,
  period,
  change,
}: Props &
  Pick<MemberSelection, 'period'> & { change: (period: MemberSelection['period']) => void }) {
  const stamp = useLiveStamp('participants');
  const [expanded, expand] = useState(false);
  const [offset, setOffset] = useState(0);
  const [revision, reload] = useState(0);
  // Недоступный ключ может означать и замену фото, и отзыв прав.
  // До повторной проверки карточки прячем все поля и закрываем просмотр.
  const [rejected, setRejected] = useState<ReadonlySet<string>>(() => new Set());
  const scope = [view, chat.chatId, chat.generation, user].join('/');
  const query = {
    operation: 'member_card',
    chatId: chat.chatId,
    generation: chat.generation,
    view,
    user,
    period,
    offset,
  } as const;
  const result = useLiveRead(
    scope + '/' + period + '/' + offset,
    stamp === undefined ? undefined : stamp + '/' + revision,
    (_, signal) => client.detail(query, signal),
    scope + '/' + rejected.size,
  );
  function reject(key: string) {
    setRejected((previous) => new Set(previous).add(key));
  }
  const data = result?.data;
  const error = result?.error;
  useLayoutEffect(() => {
    if (
      error instanceof CabinetError &&
      ['forbidden', 'sign_in_required', 'stale_request'].includes(error.reason)
    )
      denied?.(error);
  }, [error, denied]);
  useEffect(() => {
    if (!data || error) return;
    const expiration = Math.min(...data.gallery.items.map((item) => item.expires));
    const timeout = setTimeout(
      () => reload((n) => n + 1),
      Math.max(50, Math.min(30000, expiration - data.through)),
    );
    return () => clearTimeout(timeout);
  }, [data, error]);
  const profileData = data ?? result?.previous;
  const refresh = () => reload((n) => n + 1);
  if (error) {
    const reason = error instanceof CabinetError ? error.reason : '';
    if (reason === 'invalid_request')
      return <Alert severity="info">Карточки участников пока недоступны.</Alert>;
    if (
      [
        'forbidden',
        'stale_request',
        'unauthorized',
        'sign_in_required',
        'denied',
        'signin',
        'reopen',
      ].includes(reason)
    )
      return (
        <Alert severity="warning">
          Нет доступа к карточке. Проверьте состав беседы и свои права.
        </Alert>
      );
    if (!profileData)
      return (
        <Alert severity="error" action={<Button onClick={refresh}>Повторить</Button>}>
          Не удалось загрузить карточку.
        </Alert>
      );
  }
  if (!profileData || stamp === undefined) return <p role="status">Открываем карточку…</p>;
  const { profile, activity } = profileData;
  const name = activity.name ?? user;
  return (
    <>
      <Paper variant="outlined" className="member-report-block">
        <header className="person-heading">
          <div>
            <h2>{name}</h2>
            <span>
              {activity.name && user + ' · '}
              {chat.title ?? chat.chatId} ·{' '}
              {profileData.role === 'admin'
                ? 'Администратор VK'
                : profileData.role === 'member'
                  ? 'Участник'
                  : 'Роль уточняется'}
            </span>
          </div>
          <MemberAccessButton name={name} user={user} />
        </header>
        <h3>
          Анкета{profile.status === 'filled' && profile.pairs.length > 0 ? ' · Заполнена' : ''}
        </h3>
        <div className="person-profile">
          {profile.picture && !profile.restricted && (
            <MemberPicture
              key={profile.picture}
              rejected={rejected}
              reject={reject}
              client={client}
              target={{ ...query, period: 'today' }}
              imageKey={'profile-' + profile.picture}
              title="Фото анкеты"
            />
          )}
          {profile.status === 'empty' ? (
            <p>Анкета не заполнена.</p>
          ) : profile.status === 'unknown' ? (
            <p>Статус анкеты неизвестен.</p>
          ) : profile.restricted ? (
            <p>Эти ответы видны только участникам беседы.</p>
          ) : (
            <>
              {!profile.pairs.length ? (
                <p>Анкета заполнена. Публичных ответов нет.</p>
              ) : (
                <div>
                  <dl className="person-fields">
                    {profile.pairs
                      .slice(0, expanded ? undefined : 4)
                      .map(({ question, answer }, i) => (
                        <div key={i}>
                          <dt>{question}</dt>
                          <dd>{answer}</dd>
                        </div>
                      ))}
                  </dl>
                  {profile.pairs.length > 4 && (
                    <Button aria-expanded={expanded} onClick={() => expand(!expanded)}>
                      {expanded ? 'Свернуть' : 'Все ответы'}
                    </Button>
                  )}
                </div>
              )}
            </>
          )}
        </div>
      </Paper>
      <Paper variant="outlined" className="member-report-block">
        <h3>Активность</h3>
        <div className="member-toolbar">
          <PeriodButtons
            period={period}
            label="Период активности участника"
            change={(value) => {
              setOffset(0);
              change(value);
            }}
          />
          <RefreshReport label="Обновить карточку" onClick={refresh} />
        </div>
        <div aria-busy={!error && (!data || !!result?.refreshing)}>
          <ReportUpdate
            pending={!data || !!result?.refreshing}
            previous
            error={error}
            retry={refresh}
          />
          <LiveValuePeriod value={profileData.period}>
            <MemberStatistics data={profileData}>
              <div inert={!data}>
                <MemberGallery
                  rejected={rejected}
                  reject={reject}
                  data={profileData}
                  client={client}
                  change={setOffset}
                />
              </div>
            </MemberStatistics>
          </LiveValuePeriod>
        </div>
      </Paper>
    </>
  );
}
