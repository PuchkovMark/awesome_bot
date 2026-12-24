import Table from '@mui/material/Table';
import TableBody from '@mui/material/TableBody';
import TableCell from '@mui/material/TableCell';
import TableContainer from '@mui/material/TableContainer';
import TableHead from '@mui/material/TableHead';
import TableRow from '@mui/material/TableRow';

import Typography from '@mui/material/Typography';

import { type CabinetSectionData } from '../../../../src/contracts/cabinet-report-section';
import { type SplitAmounts } from '../../../../src/contracts/cabinet-reports';

import { liveCount, boundary, startCovered } from '../reportValues';

export function SplitTokens({ data }: { data: CabinetSectionData<'tokens'> }) {
  const split = data.split;
  const cell = (t: SplitAmounts, key: 'input' | 'output') => {
    const missing = key === 'input' ? t.unknownInput : t.unknownOutput;
    if (missing !== '0' && missing === t.attempts) return <TableCell>Нет данных</TableCell>;
    return (
      <TableCell>
        {liveCount(t[key])}
        {missing !== '0' && <small>Без замера · {liveCount(missing)}</small>}
      </TableCell>
    );
  };
  return (
    <>
      <Typography component="h3" variant="h6">
        Картинки и веб-поиск
      </Typography>
      <p>{boundary(split.startedAt, data.from, data.through)}</p>
      {startCovered(split.startedAt, data.through) && (
        <>
          <TableContainer className="report-table-frame">
            <Table size="small" className="report-table token-amounts">
              <TableHead>
                <TableRow>
                  <TableCell component="th">Попытки модели</TableCell>
                  <TableCell component="th">Вход</TableCell>
                  <TableCell component="th">Выход</TableCell>
                </TableRow>
              </TableHead>
              <TableBody>
                {(
                  [
                    ['Только картинки', split.image],
                    ['Только веб-поиск', split.web],
                    ['Картинки и веб-поиск', split.both],
                  ] as const
                ).map(([name, v]) => (
                  <TableRow key={name}>
                    <TableCell component="th">{name}</TableCell>
                    {cell(v, 'input')}
                    {cell(v, 'output')}
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </TableContainer>
          <Typography component="h3" variant="h6">
            Внешний генератор изображений
          </Typography>
          <p>Расход генератора учитывается отдельно от модели.</p>
          <TableContainer className="report-table-frame">
            <Table
              size="small"
              className="report-table token-amounts"
              aria-label="Попытки внешнего генератора"
            >
              <TableHead>
                <TableRow>
                  <TableCell component="th">Попытки</TableCell>
                  <TableCell component="th">Вход</TableCell>
                  <TableCell component="th">Выход</TableCell>
                </TableRow>
              </TableHead>
              <TableBody>
                <TableRow>
                  <TableCell>{liveCount(split.generator.attempts)}</TableCell>
                  {cell(split.generator, 'input')}
                  {cell(split.generator, 'output')}
                </TableRow>
              </TableBody>
            </Table>
          </TableContainer>
        </>
      )}
    </>
  );
}
