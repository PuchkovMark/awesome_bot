/// <reference lib="esnext.temporal" />
import type { AuthorizationContext } from '../contracts/index';
import { containsQuote, type Material } from '../core/agent-loop/delegation-result';
import { toolAuthorization } from './authorization';
import type { RuntimeTool } from './registry';

interface Operand {
  ref: string;
  quote: string;
  value: string;
  unit: string;
}
const operations = [
  'add',
  'subtract',
  'multiply',
  'divide',
  'percent',
  'hours_between',
  'days_between',
] as const;
interface Calculation {
  operation: (typeof operations)[number];
  left: Operand;
  right: Operand;
  precision?: number;
}
const operand = {
  type: 'object',
  additionalProperties: false,
  required: ['ref', 'quote', 'value', 'unit'],
  properties: {
    ref: { type: 'string', maxLength: 256 },
    quote: { type: 'string', minLength: 1, maxLength: 512 },
    value: { type: 'string', minLength: 1, maxLength: 48 },
    unit: { type: 'string', maxLength: 16 },
  },
} as const;

function decimal(value: string) {
  if (!/^-?\d{1,15}(?:[.,]\d{1,8})?$/u.test(value)) return;
  const [integer, fraction = ''] = value.split(/[.,]/u);
  return { numerator: BigInt(integer! + fraction), denominator: 10n ** BigInt(fraction.length) };
}
function instant(value: string, zone: string) {
  if (!/^\d{4}-\d\d-\d\d(?:[ T]\d\d:\d\d(?::\d\d)?(?:Z|[+-]\d\d:\d\d)?)?$/u.test(value))
    throw Error();
  const iso = value.replace(' ', 'T');
  return /(?:Z|[+-]\d\d:\d\d)$/u.test(iso)
    ? Temporal.Instant.from(iso)
    : Temporal.PlainDateTime.from(iso)
        .toZonedDateTime(zone, { disambiguation: 'reject' })
        .toInstant();
}
function rounded(n: bigint, d: bigint, precision: number) {
  const negative = n < 0n !== d < 0n;
  const digits = 10n ** BigInt(precision);
  const scaled = (n < 0n ? -n : n) * digits;
  const divisor = d < 0n ? -d : d;
  const absolute = scaled / divisor + ((scaled % divisor) * 2n >= divisor ? 1n : 0n);
  const decimal = precision ? '.' + String(absolute % digits).padStart(precision, '0') : '';
  return (negative && absolute ? '-' : '') + String(absolute / digits) + decimal;
}
function present(operand: Operand, materials: ReadonlyMap<string, Material>) {
  const material = materials.get(operand.ref);
  if (!material || !operand.value || !containsQuote(material.text, operand.quote)) return false;
  const quote = operand.quote.replaceAll(',', '.');
  const value = operand.value.replaceAll(',', '.');
  const index = quote.indexOf(value);
  if (
    index < 0 ||
    /[\d.,+-]/u.test(quote[index - 1] ?? '') ||
    /^\d|^[.,]\d/u.test(quote.slice(index + value.length))
  )
    return false;
  return (
    !operand.unit ||
    quote
      .slice(index + value.length)
      .trimStart()
      .startsWith(operand.unit)
  );
}

/** Рациональные операции до единственного округления. Произвольных выражений нет. */
export function calculate(
  input: Calculation,
  materials: ReadonlyMap<string, Material>,
  timezone = 'UTC',
) {
  const { operation, left, right, precision = 2 } = input;
  if (
    !Number.isSafeInteger(precision) ||
    precision < 0 ||
    precision > 8 ||
    !present(left, materials) ||
    !present(right, materials)
  )
    return;
  let n: bigint,
    d: bigint,
    unit = left.unit;
  if (operation === 'hours_between' || operation === 'days_between') {
    if (left.unit || right.unit) return;
    try {
      const start = instant(left.value, timezone),
        end = instant(right.value, timezone);
      if (operation === 'days_between') {
        const date = (v: Temporal.Instant) => v.toZonedDateTimeISO(timezone).toPlainDate();
        n = BigInt(date(start).until(date(end)).days);
        d = 1n;
        unit = 'дней';
      } else {
        n = end.epochNanoseconds - start.epochNanoseconds;
        d = 3_600_000_000_000n;
        unit = 'ч';
      }
    } catch {
      return;
    }
  } else {
    const a = decimal(left.value),
      b = decimal(right.value);
    if (!a || !b) return;
    d = a.denominator * b.denominator;
    switch (operation) {
      case 'add':
      case 'subtract':
        if (left.unit !== right.unit) return;
        n =
          a.numerator * b.denominator +
          (operation === 'add' ? 1n : -1n) * b.numerator * a.denominator;
        break;
      case 'percent':
        if (right.unit !== '%') return;
        n = a.numerator * b.numerator;
        d *= 100n;
        break;
      case 'multiply':
        n = a.numerator * b.numerator;
        if (!['', 'шт', 'чел', 'билета', 'билетов', 'человека', 'человек'].includes(right.unit))
          unit = [left.unit, right.unit].filter(Boolean).join('·');
        break;
      case 'divide':
        if (!b.numerator) return;
        n = a.numerator * b.denominator;
        d = a.denominator * b.numerator;
        if (right.unit) unit = left.unit === right.unit ? '' : left.unit + '/' + right.unit;
        break;
      default:
        return;
    }
  }
  return {
    operation,
    left,
    right,
    precision,
    rounding: 'half_away_from_zero',
    value: rounded(n, d, precision),
    unit,
    ...(operation.endsWith('_between') && { timezone }),
  };
}

export function calculationTool(
  principal: AuthorizationContext,
  materials: ReadonlyMap<string, Material>,
  timezone: string,
): RuntimeTool {
  return {
    name: 'calculate',
    access: 'read',
    description:
      'Вычислить по двум точным выдержкам из ref. value — строка, unit — единица из цитаты или пустая строка. Для дат ISO с зоной или в местном времени. precision — знаки после запятой.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['operation', 'left', 'right'],
      properties: {
        operation: { type: 'string', enum: operations },
        left: operand,
        right: operand,
        precision: { type: 'integer', minimum: 0, maximum: 8 },
      },
    },
    async execute(args, context) {
      const auth = toolAuthorization(context);
      const result =
        auth.allowed &&
        auth.value === principal &&
        calculate(args as unknown as Calculation, materials, timezone);
      if (!result) return { text: '{"status":"unverified_values"}', outcome: 'denied' };
      return {
        text: JSON.stringify(result),
        sourceIds: [
          ...new Set([result.left, result.right].flatMap((v) => materials.get(v.ref)!.messageIds)),
        ],
      };
    },
  };
}
