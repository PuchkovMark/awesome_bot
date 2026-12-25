import { MemberStatistics } from './MemberStatistics';
import { ConcealImages, MemberGallery, MemberPicture } from './MemberGallery';
import { useLayoutEffect, useRef, useState } from 'react';
import { Alert, Button, Paper } from '@mui/material';
import type { MemberSelection } from '../../../../src/contracts/cabinet-participants';
import type { CabinetTarget } from '../../../../src/contracts/cabinet-bot';
import { CabinetError, type CabinetClient } from '../../shared/api';
import { useMemberSnapshot } from './useMemberSnapshot';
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
  const focus = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => focus.current?.focus({ preventScroll: true }), []);
  const [period, change] = useState(props.initialPeriod);
  return (
    <article className="person-card" aria-label="Карточка участника">
      <Button ref={focus} onClick={props.back}>
        ← К участникам
      </Button>
      <CardContents
        key={[props.view, props.chat.chatId, props.chat.generation, props.user].join('/')}
        {...props}
        period={period}
        change={change}
      />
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
  const [expanded, expand] = useState(false);
  const [offset, setOffset] = useState(0);
  const query = { chatId: chat.chatId, generation: chat.generation, view, user, period, offset };
  const {
    data: profileData,
    area,
    blocked,
    changed,
    pending,
    error,
    refresh,
    retry,
    rejected,
    reject,
  } = useMemberSnapshot(client, query);
  useLayoutEffect(() => {
    if (
      error instanceof CabinetError &&
      ['forbidden', 'sign_in_required', 'stale_request'].includes(error.reason)
    )
      denied?.(error);
  }, [error, denied]);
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
    if (!profileData || blocked)
      return (
        <Alert severity="error" action={<Button onClick={refresh}>Повторить</Button>}>
          Не удалось загрузить карточку.
        </Alert>
      );
  }
  if (!profileData)
    return <p role="status">{blocked ? 'Проверяем доступ…' : 'Открываем карточку…'}</p>;
  const { profile, activity } = profileData;
  const name = activity.name ?? user;
  return (
    <>
      {blocked && (
        <span role="status" className="member-verification">
          Проверяем доступ…
        </span>
      )}
      <ConcealImages.Provider value={blocked}>
        <div
          className="person-contents"
          ref={area}
          aria-hidden={blocked}
          inert={blocked}
          style={{ visibility: blocked ? 'hidden' : 'visible' }}
        >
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
              <span className="person-label">Анкета</span>
              {profile.status === 'filled' && profile.pairs.length > 0 ? ' · Заполнена' : ''}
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
              {changed ? (
                <Alert
                  severity="info"
                  action={<Button onClick={refresh}>Обновить карточку</Button>}
                >
                  Анкета изменилась
                </Alert>
              ) : profile.status === 'empty' ? (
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
            <h3 className="person-label">Активность</h3>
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
            <div aria-busy={!error && pending}>
              <ReportUpdate pending={pending} previous error={error} retry={retry} />
              <LiveValuePeriod value={profileData.period}>
                <MemberStatistics data={profileData}>
                  <div inert={pending}>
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
        </div>
      </ConcealImages.Provider>
    </>
  );
}
