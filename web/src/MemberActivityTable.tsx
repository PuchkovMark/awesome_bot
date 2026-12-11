import { useId, useState } from 'react';
import ButtonBase from '@mui/material/ButtonBase';
import Table from '@mui/material/Table';
import TableBody from '@mui/material/TableBody';
import TableCell from '@mui/material/TableCell';
import TableContainer from '@mui/material/TableContainer';
import TableHead from '@mui/material/TableHead';
import TablePagination from '@mui/material/TablePagination';
import TableRow from '@mui/material/TableRow';
import type { MemberActivity, MemberReport } from '../../src/contracts/cabinet-participants';
import type { SplitAmounts } from '../../src/contracts/cabinet-reports';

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

function Tokens({ amount }: { amount: SplitAmounts | null }) {
  if (!amount) return <span className="member-muted">Нет данных</span>;
  return (
    <div className="member-tokens">
      <span>
        <small>Вход</small> {number.format(BigInt(amount.input))}
      </span>
      <span>
        <small>Выход</small> {number.format(BigInt(amount.output))}
      </span>
      {(amount.unknownInput !== '0' || amount.unknownOutput !== '0') && (
        <small>
          Без замера входа {amount.unknownInput}, выхода {amount.unknownOutput}
        </small>
      )}
    </div>
  );
}
function LastMessage({ at }: { at: number | null }) {
  return at === null ? (
    <span className="member-muted">Нет данных</span>
  ) : (
    <time className="member-last" dateTime={new Date(at).toISOString()}>
      {day.format(at)} <small>{time.format(at)} UTC</small>
    </time>
  );
}

function MemberRow({ person }: { person: MemberActivity }) {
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
        </TableCell>
        <TableCell align="right">
          {person.messages === null ? 'Нет данных' : number.format(person.messages)}
        </TableCell>
        <TableCell align="right">
          {person.requests === null ? 'Нет данных' : number.format(person.requests)}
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
export default function MemberActivityTable({
  data,
  firstPage,
  page,
  size,
  onPage,
  onSize,
  titleId,
}: {
  data: MemberReport;
  firstPage: number;
  page: number;
  size: number;
  onPage: (page: number) => void;
  onSize: (size: number) => void;
  titleId: string;
}) {
  const start = (page - firstPage) * size;
  const rows = data.members.slice(start, start + size);
  const count = data.next === null ? firstPage * size + data.members.length : -1;
  if (!rows.length)
    return (
      <>
        <p>Участников для показа пока нет.</p>
        {page > 0 && (
          <button className="subtle" onClick={() => onPage(page - 1)}>
            Предыдущая страница
          </button>
        )}
      </>
    );
  return (
    <div className="member-table-frame">
      <TableContainer>
        <Table className="member-table" size="small" aria-labelledby={titleId}>
          <TableHead>
            <TableRow>
              <TableCell>Участник</TableCell>
              <TableCell align="right">Сообщения</TableCell>
              <TableCell align="right" aria-label="Обращения к боту">
                К боту
              </TableCell>
              <TableCell className="member-wide">Последнее сообщение</TableCell>
              <TableCell className="member-wide" align="right">
                Токены модели
              </TableCell>
              <TableCell className="member-wide" align="right">
                Токены генератора
              </TableCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {rows.map((person) => (
              <MemberRow key={person.user} person={person} />
            ))}
          </TableBody>
        </Table>
      </TableContainer>
      <TablePagination
        component="nav"
        aria-label="Страницы участников"
        className="member-pagination"
        count={count}
        page={page}
        rowsPerPage={size}
        rowsPerPageOptions={[10, 25, 50]}
        labelRowsPerPage={
          <>
            Строк<span className="member-pager-long"> на странице</span>
          </>
        }
        labelDisplayedRows={({ from, to }) => from + '–' + to + (count < 0 ? '' : ' из ' + count)}
        getItemAriaLabel={(type) => labels[type]}
        slotProps={{ select: { native: true, inputProps: { 'aria-label': 'Строк на странице' } } }}
        onPageChange={(_, n) => onPage(n)}
        onRowsPerPageChange={(e) => onSize(Number(e.target.value))}
      />
    </div>
  );
}
