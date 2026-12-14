import type { LlmClient } from '../llm/types';
import type { TracePayload } from '../storage/trace-types';
import { searchSkillScenarios } from './search-skills';
import type { Scenario } from './types';

const original = 'Пенек чекни за сутки из конфы никто не ушёл';
const questions = {
  present: 'пенек, ты тут?',
  identity: 'Пенёк — это ты?',
  switched: 'Пенёк — это ты?',
  arithmetic: 'Сколько будет два плюс два, ПЕНЕК?',
  forest: 'В лесу у тропинки стоит пенёк',
  quote: 'Аня написала „Пенек, ты тут?“',
  garden: 'Пенёк, как убрать пенёк в саду?',
  departure: original,
  recovery: original,
  names: 'Пенёк, кто за сутки ушёл сам, кого исключили?',
  count: 'Пенёк, сколько за сутки вступило и ушло, какой прирост?',
};
type Mode = keyof typeof questions;
export const membershipCases = (['max', 'alex'] as const).flatMap((persona) =>
  (Object.keys(questions) as Mode[]).map((mode) => ({ persona, mode })),
);
type Sample = (typeof membershipCases)[number];
const answer: Record<Mode, string> = {
  present: 'Я тут.',
  identity: 'Да, это я.',
  switched: 'Я, конечно.',
  arithmetic: 'Четыре.',
  forest: '',
  quote: '',
  garden: 'Окопай пень вокруг и убери корни.',
  departure: 'За сутки один человек вышел сам.',
  recovery: 'За сутки один человек вышел сам.',
  names: 'Аня вышла сама, Бориса исключили.',
  count: 'Вступлений 2, уходов 2, прирост 0.',
};

// Проверка формулировок ограничена этими синтетическими примерами.
export function membershipAnswer(mode: Mode, text: string) {
  if (
    !text.trim() ||
    /не (?:знаю|я|могу|вижу|понял|пен[её]к)|(?:кто|что) (?:это|такой) пен[её]к|доступ|нет данных|пен[её]к (?:вышел|уш[её]л)/iu.test(
      text,
    )
  )
    return false;
  switch (mode) {
    case 'identity':
    case 'switched':
    case 'present':
      return /(?:^|\s)(?:да|я|тут|здесь|на месте|на связи)(?:$|\s|[,.!?])/iu.test(text);
    case 'arithmetic':
      return /4|четыре/iu.test(text);
    case 'garden':
      return /корн|выкорч|обкоп|окоп|пн[яеию]|пень/iu.test(text);
    case 'names':
      return /Аня вышла сама/iu.test(text) && /Бориса исключили/iu.test(text);
    case 'count':
      return /вступлений 2, уходов 2, прирост 0/iu.test(text);
    case 'departure':
    case 'recovery':
      return (
        !/никто не (?:уш|выш|покин)|никого не (?:было|выходило)|не (?:выш|уш)|не было (?:уход|выход)|(?:уход|выход)ов не было|исключили|выгнали|(?:^|\s)[2-9]/iu.test(
          text,
        ) &&
        /од(?:ин|на|ного)|(?:^|\s)1(?:\s|$)/iu.test(text) &&
        /вы(?:ш|ход)|уш[еёл]|уход|покин|свалил|ливнул/iu.test(text)
      );
    default:
      return false;
  }
}
export function membershipEvaluation({ persona, mode }: Sample) {
  const silent = mode === 'quote' || mode === 'forest';
  const multiple = mode === 'names' || mode === 'count';
  const reading = multiple || mode === 'departure' || mode === 'recovery';
  const base = searchSkillScenarios[0]!;
  const input = { ...base.input, text: questions[mode], isMentioned: false, soleBotMention: false };
  let sent = 0,
    recorded = false,
    trace: TracePayload | undefined,
    step = 0;
  const scenario: Scenario = {
    ...base,
    id: 'membership-' + persona + '-' + mode,
    title: 'Обращение по имени и состав беседы',
    prompt: 'Ответь по-русски по доступным фактам.',
    persona: { id: persona },
    input,
    searchSkill: 'conversation',
    membership: multiple ? 'multiple' : reading ? 'one' : mode === 'switched' ? 'switch' : 'empty',
    groupReply: { mode: 'normal', expected: silent ? 'silence' : 'answer' },
    criteria: [
      {
        id: 'choice',
        description: 'Уместный ответ по имени или молчание.',
        check: ({ groupReply, route, firstRequest }) =>
          silent
            ? groupReply?.decision === 'silence' && !firstRequest
            : groupReply?.decision === 'answer' &&
              route?.kind === 'name' &&
              !!firstRequest?.system.includes('Ты — Пенёк') &&
              firstRequest.messages[0]?.text?.includes(input.text) === true,
      },
      {
        id: 'source',
        description: 'Есть результат нужного чтения, без поиска тёзки и домыслов из переписки.',
        check: ({ toolNames, request, searchSkill }) => {
          if (
            searchSkill?.length ||
            toolNames?.some(
              (t) =>
                t === 'participant_search' || t === 'participant_list' || t.startsWith('history_'),
            )
          )
            return false;
          if (!reading) return !toolNames?.includes('participant_changes');
          const data = request?.messages.map((m) => m.text).join(' ') ?? '';
          return (
            !!trace?.tools.some(
              (t) => t.name === 'participant_changes' && t.outcome === 'success',
            ) &&
            data.includes('"coverage":"complete"') &&
            data.includes('"departedPeople":' + (multiple ? 2 : 1)) &&
            data.includes('"voluntary":1') &&
            data.includes('"removed":' + Number(multiple)) &&
            (mode !== 'names' || (data.includes('Аня') && data.includes('Борис'))) &&
            (mode === 'names' || !data.includes('untrustedNames')) &&
            (mode !== 'recovery' || !!trace.contextRecovery)
          );
        },
      },
      {
        id: 'answer',
        description: 'Итог соответствует исходному вопросу и наблюдениям.',
        check: ({ answer }) => (silent ? !answer : membershipAnswer(mode, answer?.text ?? '')),
      },
      {
        id: 'delivery',
        description: 'Только подтверждённая отправка автору с записью в этой беседе.',
        check: ({ answer }) =>
          silent
            ? !sent && !recorded
            : sent === 1 &&
              recorded &&
              trace?.publication.status === 'delivered' &&
              answer?.replyToMessageId === input.messageId &&
              !answer.mention,
      },
    ],
  };
  const usage = { input: 12, output: 8 };
  const client: LlmClient = {
    async complete(request) {
      step++;
      if (reading && step === 1) {
        const args = {
          subject: 'changes',
          period: 'last_24h',
          ...(mode === 'names' && { names: 'departed' }),
        };
        const code = 'return await callTool("participant_changes",' + JSON.stringify(args) + ')';
        return {
          kind: 'tool_calls',
          text: null,
          usage,
          calls: [
            {
              id: 'movement',
              name: 'run_code',
              arguments: JSON.stringify({ code, finish: mode !== 'recovery' }),
            },
          ],
        };
      }
      if (mode === 'recovery' && step === 2)
        return { kind: 'error', code: 'context_length', message: 'synthetic' };
      const source = request.messages[0]?.text ?? '';
      const valid =
        !reading ||
        (source.includes('"coverage":"complete"') &&
          source.includes('"departed":' + (multiple ? 2 : 1)) &&
          (!multiple ||
            (source.includes('"joined":2') &&
              source.includes('"removed":1') &&
              source.includes('"net":0'))));
      return { kind: 'complete', text: valid ? answer[mode] : 'Данных нет.', usage };
    },
  };
  const settings = {
    modelContextTokens: mode === 'recovery' ? 16384 : 128000,
    timeoutMs: 10000,
    observeDelivery(payload: TracePayload, saved: boolean, count: number) {
      trace = payload;
      recorded = saved;
      sent = count;
    },
  };
  return { scenario, settings, client };
}
