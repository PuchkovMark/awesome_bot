import { TokenPurposes } from './TokenPurposes';
import Table from '@mui/material/Table';
import TableBody from '@mui/material/TableBody';
import TableCell from '@mui/material/TableCell';
import TableContainer from '@mui/material/TableContainer';
import TableHead from '@mui/material/TableHead';
import TableRow from '@mui/material/TableRow';

import Typography from '@mui/material/Typography';

import { type CabinetSectionData } from '../../../../src/contracts/cabinet-report-section';
import { type TokenAmounts } from '../../../../src/contracts/cabinet-reports';

import { liveCount } from '../reportValues';
import { SplitTokens } from './SplitTokens';

function TokenCells({ value }: { value: TokenAmounts }) {
  const cell = (n: string, missing: string) => (
    <TableCell>
      {liveCount(n)}
      {missing !== '0' && <small>Без замера · {liveCount(missing)}</small>}
    </TableCell>
  );
  return (
    <>
      {cell(value.input, value.unknownInput)}
      {cell(value.output, value.unknownOutput)}
    </>
  );
}
export function TokenTable({ data }: { data: CabinetSectionData<'tokens'> }) {
  const t = data.total!;
  return (
    <>
      <Typography component="h3" variant="h6">
        Подтверждённый расход
      </Typography>
      <TableContainer className="report-table-frame">
        <Table size="small" className="report-table token-amounts">
          <TableHead>
            <TableRow>
              <TableCell component="th">Работа</TableCell>
              <TableCell component="th">Вход</TableCell>
              <TableCell component="th">Выход</TableCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {(
              [
                ['Все попытки', t.tokens],
                ...(data.purposes
                  ? ([] as const)
                  : ([
                      ['Основная модель', t.main.tokens],
                      ['Субагенты', t.subagents.tokens],
                      ['Из них на фоновую работу', t.background],
                      ['Самостоятельные реплики', t.initiative],
                    ] as const)),
              ] as const
            ).map(([name, v]) => (
              <TableRow key={name}>
                <TableCell component="th">{name}</TableCell>
                <TokenCells value={v} />
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </TableContainer>
      <p>Полностью доставленные самостоятельные реплики · {liveCount(t.initiativeDelivered)}</p>
      {data.purposes ? (
        <TokenPurposes report={data.purposes} />
      ) : (
        <p>Разбивка по назначениям пока недоступна.</p>
      )}
      <SplitTokens data={data} />
    </>
  );
}
