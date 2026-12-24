import type { Database } from 'better-sqlite3';
import type { ConnectionScope } from '../contracts/lifecycle';
import { timestamp } from './validation';

type BudgetScope = Pick<ConnectionScope, 'chatId' | 'generation'>;

export const tokenBudgetWindowMs = 86_400_000;
const privateTokenLimit = 2_500_000n;
const baseGroupTokenLimit = 2_500_000n;
const groupSummaryTokenLimit = 1_500_000n;
const peoplePerStep = 20n;
const tokensPerStep = 300_000n;
export function tokenBudgetDefaults(group: boolean, people: number | null) {
  return {
    total: group
      ? baseGroupTokenLimit + (BigInt(people ?? 0) / peoplePerStep) * tokensPerStep
      : privateTokenLimit,
    initiative: 10_000n,
  };
}

export interface TokenReservation {
  readonly detail?: import('../contracts/token-breakdown').AttemptDetail;
  readonly key: string;
  readonly purpose:
    'direct' | 'initiative' | 'profile_update' | 'summary' | 'gate_name' | 'gate_initiative';
  readonly input: number;
  readonly output: number;
}
interface Spending {
  confirmed: bigint;
  reserved: bigint;
  incompleteAttempts: number;
}
interface Limits {
  readonly total: number | null;
  readonly initiative: number | null;
  readonly people: number | null;
}
type Attempt = {
  readonly purpose: TokenReservation['purpose'];
  readonly inputReserve: number;
  readonly outputReserve: number;
  readonly inputTokens: number | null;
  readonly outputTokens: number | null;
};

export function limits(db: Database, scope: BudgetScope): Limits {
  return (
    (db
      .prepare(
        'SELECT total_limit AS total,initiative_limit AS initiative,people FROM chat_token_budgets WHERE chat_id=? AND generation=?',
      )
      .get(scope.chatId, scope.generation) as Limits | undefined) ?? {
      total: null,
      initiative: null,
      people: null,
    }
  );
}

function addUsage(spending: Spending, attempt: Attempt) {
  for (const [tokens, reserve] of [
    [attempt.inputTokens, attempt.inputReserve],
    [attempt.outputTokens, attempt.outputReserve],
  ] as const) {
    if (tokens === null) spending.reserved += BigInt(reserve);
    else spending.confirmed += BigInt(tokens);
  }
  if (attempt.inputTokens === null || attempt.outputTokens === null) spending.incompleteAttempts++;
}

function tokenAmount(value: bigint) {
  return value <= Number.MAX_SAFE_INTEGER ? Number(value) : value;
}

function balance(limit: bigint, spending: Spending) {
  const remaining = limit - spending.confirmed - spending.reserved;
  return {
    limit: tokenAmount(limit),
    remaining: tokenAmount(remaining > 0n ? remaining : 0n),
    ...spending,
  };
}

export function runningHolds(db: Database, scope: BudgetScope) {
  return db
    .prepare(
      `SELECT id,initiative_cause IS NOT NULL OR group_reply_assessment IS 'initiative' AS initiative,final_budget FROM queue_jobs
    WHERE chat_id=? AND generation=? AND state='running' AND final_budget>0 ORDER BY id`,
    )
    .iterate(scope.chatId, scope.generation) as Iterable<{
    id: number;
    initiative: number;
    final_budget: number;
  }>;
}

export function readBudget(
  db: Database,
  scope: BudgetScope,
  group: boolean,
  now: number,
  omitJob?: number,
) {
  timestamp(now);
  const settings = limits(db, scope);
  const total: Spending = { confirmed: 0n, reserved: 0n, incompleteAttempts: 0 };
  const summary: Spending = { ...total };
  const initiative: Spending = { ...total };
  const profileUpdate: Spending = { ...total };
  for (const attempt of db
    .prepare(
      `SELECT purpose,input_reserve AS inputReserve,output_reserve AS outputReserve,
            input_tokens AS inputTokens,output_tokens AS outputTokens
       FROM token_budget_attempts WHERE chat_id=? AND generation=? AND admitted_at>? AND admitted_at<=?`,
    )
    .iterate(scope.chatId, scope.generation, now - tokenBudgetWindowMs, now) as Iterable<Attempt>) {
    addUsage(group && attempt.purpose === 'summary' ? summary : total, attempt);
    if (attempt.purpose === 'initiative' || attempt.purpose === 'gate_initiative')
      addUsage(initiative, attempt);
    if (attempt.purpose === 'profile_update') addUsage(profileUpdate, attempt);
  }
  for (const hold of runningHolds(db, scope)) {
    if (hold.id === omitJob) continue;
    total.reserved += BigInt(hold.final_budget);
    if (hold.initiative === 1) initiative.reserved += BigInt(hold.final_budget);
  }
  const people = group ? settings.people : null;
  const defaults = tokenBudgetDefaults(group, people);
  const totalLimit = settings.total === null ? defaults.total : BigInt(settings.total);
  return {
    period: { from: now - tokenBudgetWindowMs, through: now },
    people,
    total: balance(totalLimit, total),
    summary: group ? balance(groupSummaryTokenLimit, summary) : null,
    profileUpdate: balance(
      !group && settings.total === null ? 25_000n : totalLimit / 20n,
      profileUpdate,
    ),
    initiative: group
      ? balance(BigInt(settings.initiative ?? defaults.initiative), initiative)
      : null,
  };
}
