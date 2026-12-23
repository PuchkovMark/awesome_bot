import type { SplitAmounts } from '../../../../src/contracts/cabinet-reports';
import { LiveValue } from '../../shared/ui/LiveValue';
const number = new Intl.NumberFormat('ru-RU');
export function Tokens({ amount }: { amount: SplitAmounts | null }) {
  if (!amount) return <span className="member-muted">Нет данных</span>;
  const measured = (count: string, missing: string) =>
    missing !== '0' && missing === amount.attempts ? 'Нет данных' : number.format(BigInt(count));
  return (
    <div className="member-tokens">
      <span>
        <small>Вход</small> <LiveValue>{measured(amount.input, amount.unknownInput)}</LiveValue>
      </span>
      <span>
        <small>Выход</small> <LiveValue>{measured(amount.output, amount.unknownOutput)}</LiveValue>
      </span>
      {(amount.unknownInput !== '0' || amount.unknownOutput !== '0') && (
        <small>
          Без замера входа <LiveValue>{amount.unknownInput}</LiveValue>, выхода{' '}
          <LiveValue>{amount.unknownOutput}</LiveValue>
        </small>
      )}
    </div>
  );
}
