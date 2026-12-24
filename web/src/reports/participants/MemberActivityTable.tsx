import { CabinetSession } from '../../app/CabinetNavigation';
import Button from '@mui/material/Button';
import Paper from '@mui/material/Paper';
import Skeleton from '@mui/material/Skeleton';
import { useContext, useLayoutEffect, useId, useRef, useState } from 'react';
import ButtonBase from '@mui/material/ButtonBase';
import Table from '@mui/material/Table';
import TableBody from '@mui/material/TableBody';
import TableCell from '@mui/material/TableCell';
import TableContainer from '@mui/material/TableContainer';
import TableHead from '@mui/material/TableHead';
import TablePagination from '@mui/material/TablePagination';
import TableRow from '@mui/material/TableRow';
import TableSortLabel from '@mui/material/TableSortLabel';
import type {
  MemberActivity,
  MemberReport,
  MemberPage,
  MemberSort,
} from '../../../../src/contracts/cabinet-participants';
import { Tokens } from './MemberTokens';
import { MemberAccessButton } from './MemberAccess';
import { LiveValue } from '../../shared/ui/LiveValue';

const day = new Intl.DateTimeFormat('ru-RU', {
  timeZone: 'UTC',
  day: 'numeric',
  month: 'short',
  year: 'numeric',
});
const time = new Intl.DateTimeFormat('ru-RU', {
  timeZone: 'UTC',
  hour: '2-digit',
  minute: '2-digit',
});
const number = new Intl.NumberFormat('ru-RU');

function LastMessage({ at }: { at: number | null }) {
  return at === null ? (
    <span className="member-muted">Нет данных</span>
  ) : (
    <time className="member-last" dateTime={new Date(at).toISOString()}>
      <LiveValue>{day.format(at)}</LiveValue>{' '}
      <small>
        <LiveValue>{time.format(at)}</LiveValue> UTC
      </small>
    </time>
  );
}

function MemberRow({ person }: { person: MemberActivity }) {
  const session = useContext(CabinetSession);
  const [open, setOpen] = useState(false);
  const id = useId();
  const name = person.name ?? person.user;
  const last = <LastMessage at={person.lastMessage} />;
  const model = <Tokens amount={person.model} />;
  const generator = <Tokens amount={person.generator} />;
  return (
    <>
      <TableRow>
        <TableCell component="th" scope="row" className="member-name">
          {person.form && session?.openMember ? (
            <>
              <button
                className="participant-link"
                aria-label={person.name ? person.name + ' · ' + person.user : person.user}
                data-user={person.user}
                onClick={() => session.openMember?.(person.user)}
              >
                {name}
              </button>
              {person.name && <small className="participant-id">{person.user}</small>}
              <small className={'form-state ' + person.form}>
                {person.form === 'filled'
                  ? 'Анкета заполнена'
                  : person.form === 'empty'
                    ? 'Без анкеты'
                    : 'Нет данных об анкете'}
              </small>
            </>
          ) : (
            <>
              <span className="member-wide">{name}</span>
              <ButtonBase
                className="member-toggle"
                aria-label={'Подробности об участнике ' + name}
                aria-expanded={open}
                aria-controls={open ? id : undefined}
                onClick={() => setOpen(!open)}
              >
                <i aria-hidden="true" />
                {name}
              </ButtonBase>
            </>
          )}
          <span className={person.form ? 'directory-rights' : undefined}>
            <MemberAccessButton name={name} user={person.user} />
          </span>
        </TableCell>
        <TableCell align="right">
          <LiveValue>
            {person.messages === null ? 'Нет данных' : number.format(person.messages)}
          </LiveValue>
        </TableCell>
        <TableCell align="right">
          <LiveValue>
            {person.requests === null ? 'Нет данных' : number.format(person.requests)}
          </LiveValue>
        </TableCell>
        <TableCell className="member-wide">{last}</TableCell>
        <TableCell className="member-wide" align="right">
          {model}
        </TableCell>
        <TableCell className="member-wide" align="right">
          {generator}
        </TableCell>
      </TableRow>
      {open && (
        <TableRow className="member-expanded">
          <TableCell colSpan={3} id={id}>
            <dl>
              <div>
                <dt>Последнее сообщение</dt>
                <dd>{last}</dd>
              </div>
              <div>
                <dt>Токены модели</dt>
                <dd>{model}</dd>
              </div>
              <div>
                <dt>Токены генератора</dt>
                <dd>{generator}</dd>
              </div>
            </dl>
          </TableCell>
        </TableRow>
      )}
    </>
  );
}

const labels = {
  first: 'Первая страница',
  previous: 'Предыдущая страница',
  next: 'Следующая страница',
  last: 'Последняя страница',
};
function LoadingRows({ count }: { count: number }) {
  return Array.from({ length: count }, (_, index) => (
    <TableRow key={index} aria-hidden="true" className="member-skeleton-row">
      <TableCell>
        <Skeleton width="72%" />
      </TableCell>
      <TableCell align="right">
        <Skeleton width="36%" />
      </TableCell>
      <TableCell align="right">
        <Skeleton width="36%" />
      </TableCell>
      <TableCell className="member-wide">
        <Skeleton width="70%" />
      </TableCell>
      <TableCell className="member-wide" align="right">
        <Skeleton width="55%" />
      </TableCell>
      <TableCell className="member-wide" align="right">
        <Skeleton width="55%" />
      </TableCell>
    </TableRow>
  ));
}
export default function MemberActivityTable({
  data,
  loading,
  error,
  page,
  onPage,
  onSize,
  onSort,
  titleId,
  periodLabel,
  restore,
}: {
  data: MemberReport | undefined;
  loading: boolean;
  error: string | undefined;
  page: MemberPage;
  onPage: (page: number) => void;
  onSize: (size: MemberPage['limit']) => void;
  onSort: (field: MemberSort) => void;
  titleId: string;
  periodLabel: string;
  restore: (table: HTMLElement) => void;
}) {
  const body = useRef<HTMLTableSectionElement>(null);
  useLayoutEffect(() => {
    if (body.current && data && !loading && !error) restore(body.current);
  }, [data, loading, error, restore]);
  const rows = data?.members ?? [];
  const count = data?.totalMembers ?? rows.length;
  const current = Math.floor(page.offset / page.limit);
  const loadingCount = data ? Math.max(1, Math.min(page.limit, count - page.offset)) : page.limit;
  useLayoutEffect(() => {
    const node = body.current;
    if (!node || !rows.length || loading || error) return;
    function measure() {
      if (!node) return;
      const height = node.getBoundingClientRect().height / rows.length;
      if (height > 0) node.style.setProperty('--member-row-height', height + 'px');
    }
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [rows, loading, error]);
  function heading(field: MemberSort, title: string, wide = false) {
    return (
      <TableCell
        className={wide ? 'member-wide' : undefined}
        align={wide ? 'left' : 'right'}
        sortDirection={page.sort === field ? page.direction : false}
      >
        <TableSortLabel
          active={field === page.sort}
          direction={field === page.sort ? page.direction : 'desc'}
          aria-label={title + (field === 'lastMessage' ? '' : ' ' + periodLabel)}
          onClick={() => onSort(field)}
        >
          <span>
            {field === 'requests' ? (
              <>
                <span className="member-request-full">Обращения к боту</span>
                <span className="member-request-short">К боту</span>
              </>
            ) : (
              title
            )}
            {field !== 'lastMessage' && (
              <small className="member-column-period">{periodLabel}</small>
            )}
          </span>
        </TableSortLabel>
      </TableCell>
    );
  }
  return (
    <Paper variant="outlined" className="member-table-frame">
      <div className="member-sort">
        <label>
          Сортировка
          <select value={page.sort} onChange={(event) => onSort(event.target.value as MemberSort)}>
            <option value="messages">Сообщения</option>
            <option value="requests">Обращения к боту</option>
            <option value="lastMessage">Последнее сообщение</option>
          </select>
        </label>
        <Button onClick={() => onSort(page.sort)}>
          <span className="member-direction">
            {page.direction === 'desc' ? 'По убыванию' : 'По возрастанию'}
          </span>
          <span aria-hidden="true">{page.direction === 'desc' ? '↓' : '↑'}</span>
        </Button>
      </div>
      {loading && (
        <span className="visually-hidden" role="status">
          Загружаем строки таблицы…
        </span>
      )}
      <TableContainer>
        <Table
          className="member-table"
          data-sort={page.sort}
          size="small"
          aria-labelledby={titleId}
        >
          <TableHead>
            <TableRow>
              <TableCell>Участник</TableCell>
              {heading('messages', 'Сообщения')}
              {heading('requests', 'Обращения к боту')}
              {heading('lastMessage', 'Последнее сообщение', true)}
              <TableCell className="member-wide" align="right">
                Токены модели
              </TableCell>
              <TableCell className="member-wide" align="right">
                Токены генератора
              </TableCell>
            </TableRow>
          </TableHead>
          <TableBody ref={body} aria-busy={loading}>
            {loading ? (
              <LoadingRows count={loadingCount} />
            ) : error || !rows.length ? (
              <TableRow>
                <TableCell colSpan={6}>
                  <span role="status">
                    {error ??
                      (page.directory?.search ||
                      (page.directory?.form && page.directory.form !== 'all')
                        ? 'По этим условиям участников нет.'
                        : 'Участников для показа пока нет.')}
                  </span>
                  {!error && current > 0 && (
                    <Button onClick={() => onPage(0)}>К первой странице</Button>
                  )}
                </TableCell>
              </TableRow>
            ) : (
              rows.map((person) => <MemberRow key={person.user} person={person} />)
            )}
          </TableBody>
        </Table>
      </TableContainer>
      {page.offset < count && (
        <TablePagination
          component="nav"
          aria-label="Страницы участников"
          className="member-pagination"
          count={count}
          page={current}
          rowsPerPage={page.limit}
          rowsPerPageOptions={[10, 25, 50]}
          labelRowsPerPage={
            <>
              Строк<span className="member-pager-long"> на странице</span>
            </>
          }
          labelDisplayedRows={({ from, to }) => from + '–' + to + (count < 0 ? '' : ' из ' + count)}
          getItemAriaLabel={(type) => labels[type]}
          slotProps={{
            select: { native: true, inputProps: { 'aria-label': 'Строк на странице' } },
          }}
          onPageChange={(_, n) => onPage(n)}
          onRowsPerPageChange={(e) => onSize(Number(e.target.value) as MemberPage['limit'])}
        />
      )}
    </Paper>
  );
}
