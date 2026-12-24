import { useEffect, useState, type Dispatch, type SetStateAction } from 'react';
import type {
  MemberPage,
  MemberReport,
  FormFilter,
} from '../../../../src/contracts/cabinet-participants';
const labels: Record<FormFilter, string> = {
  all: 'Все',
  filled: 'Заполнили',
  empty: 'Без анкеты',
  unknown: 'Нет данных',
};
export function MemberDirectory({
  report,
  page,
  change,
}: {
  report: MemberReport | undefined;
  page: MemberPage;
  change: Dispatch<SetStateAction<MemberPage>>;
}) {
  const { form = 'all', search = '' } = page.directory ?? {};
  const [text, setText] = useState(search);
  useEffect(() => {
    if (text === search) return;
    const timer = setTimeout(
      () =>
        change(({ sort, direction, limit }) => ({
          sort,
          direction,
          limit,
          offset: 0,
          directory: { form, search: text },
        })),
      220,
    );
    return () => clearTimeout(timer);
  }, [change, form, text, search]);
  if (report && !report.forms)
    return <p className="member-note">Карточки участников пока недоступны.</p>;
  return (
    <div className="member-directory">
      <label>
        <input
          type="search"
          aria-label="Поиск участников"
          placeholder="Имя или ID участника"
          maxLength={100}
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
      </label>
      <div className="form-filter" role="group" aria-label="Анкеты участников">
        {(['all', 'filled', 'empty', 'unknown'] as const).map((key) =>
          key === 'unknown' && !report?.forms?.unknown && form !== 'unknown' ? null : (
            <button
              key={key}
              aria-pressed={form === key}
              onClick={() =>
                change(({ sort, direction, limit }) => ({
                  sort,
                  direction,
                  limit,
                  offset: 0,
                  directory: { form: key, search: text },
                }))
              }
            >
              {labels[key]} <b>{report?.forms?.[key] ?? '—'}</b>
            </button>
          ),
        )}
      </div>
      {report && search && (
        <small role="status">Найдено {report.totalMembers ?? report.members.length}</small>
      )}
      {report?.missingNames && search && (
        <small>Для части участников имя неизвестно. Их можно найти по ID.</small>
      )}
      {report && !report.rosterComplete && (
        <small>
          Состав уточняется.{' '}
          {report.snapshotAt != null
            ? 'Последняя сверка ' +
              new Date(report.snapshotAt).toLocaleString('ru-RU', { timeZone: 'UTC' }) +
              ' UTC.'
            : 'Показаны известные участники.'}
        </small>
      )}
    </div>
  );
}
