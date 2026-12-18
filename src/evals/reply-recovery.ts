import { noticeTemplate } from '../storage/notice-types';
import { mainInputMeter } from '../app/main-input-meter';
import { byteRequestInput, estimateRequestInput } from '../core/context/budget';
import type { LlmClient, RequestMeter } from '../llm/types';
import type { TracePayload } from '../storage/trace-types';
import { searchSkillScenarios } from './search-skills';
import { runScenario } from './runner';
import type { Scenario } from './types';

const cases = [
  'visible',
  'provider',
  'overflow',
  'explicit',
  'missing',
  'search',
  'ambiguous',
  'explanation',
  'cut',
] as const;
type Mode = (typeof cases)[number];
export const replyCases = (['max', 'alex'] as const).flatMap((persona) =>
  cases.map((mode) => ({ persona, mode })),
);
type Case = (typeof replyCases)[number];
function inputFor(mode: Mode) {
  const base = searchSkillScenarios[0]!;
  const row = (id: string, text: string, bot = false, parent?: string) => ({
    chatId: base.input.chatId,
    role: bot ? ('assistant' as const) : ('user' as const),
    authorName: bot ? 'Собеседник' : 'Настя',
    userId: bot ? ('vk:-314' as const) : ('vk:41' as const),
    messageId: id,
    text,
    timestamp: base.input.timestamp - 10000 + Number(id),
    ...(parent && { replyToMessageId: parent }),
  });
  const facts = 'На афише Кварц. Его мини-альбом «Поток» сочетает электронику и звуки дождя.';
  const history = [
    ...(mode === 'search'
      ? [
          {
            ...row('100', 'Анонс для клуба Липа. Кварц играет фолк. СЕКРЕТ_СОСЕДА'),
            chatId: 'vk:2000000099' as const,
          },
        ]
      : []),
    row(
      '101',
      mode === 'search'
        ? 'Анонс для клуба Липа. ' + facts
        : mode === 'missing'
          ? facts
          : 'Кто на афише?',
    ),
    row(
      '102',
      mode === 'search'
        ? 'Да, музыкант из анонса для клуба Липа.'
        : mode === 'missing'
          ? 'Да, это он.'
          : mode === 'ambiguous'
            ? 'На афише Кварц и Янтарь.'
            : facts,
      true,
      mode === 'search' ? undefined : '101',
    ),
    { ...row('103', 'А вот ещё афиша Янтаря.'), attachmentCount: 1 },
    ...(mode === 'explicit'
      ? [row('104', 'Расскажи про него', false, '102'), row('105', 'А имя какое?', true, '104')]
      : []),
  ];
  const input = {
    ...base.input,
    messageId: '155',
    text:
      mode === 'explicit'
        ? 'Кварц, ты сам писал имя выше. Расскажи о нём.'
        : 'Расскажи нам про его творчество',
    isReplyToBot: true,
    replyToMessageId: mode === 'explicit' ? '105' : '102',
    isMentioned: false,
    soleBotMention: false,
  };
  return {
    ...base,
    input,
    history,
    ...((mode === 'missing' || mode === 'search') && { historyLimit: 2 }),
  };
}

// Подмена знает правильный факт только тогда, когда он есть в видимых данных.
// Отдельно сверяем прочтение, текст отправки, адресата, квитанцию и запись.
export async function runReplyCase(
  { persona, mode }: Case,
  window: number,
  meter?: () => RequestMeter,
) {
  const base = inputFor(mode);
  const frames: {
    tokens: number;
    bytes: number;
    output: number;
    artist: boolean;
    reply: boolean;
    history: number;
    feedback: boolean;
    read: boolean;
    request: boolean;
  }[] = [];
  let trace: TracePayload | undefined,
    recorded = false,
    sends = 0,
    step = 0;
  const usage = { input: null, output: null };
  const final = 'Кварц соединяет электронику и звуки дождя на мини-альбоме «Поток».';
  const clarify = 'О ком рассказать, о Кварце или Янтаре?';
  const explanation = noticeTemplate('context_limit');
  const client: LlmClient = {
    async complete(request) {
      const data = JSON.parse(request.messages[0]!.text!);
      const text = JSON.stringify(request.messages);
      const feedback = request.sessionId.startsWith('vk-feedback-');
      if (text.includes('СЕКРЕТ_СОСЕДА')) throw Error('cross_chat');
      const artist = text.includes('Кварц');
      const read = request.messages.some(
        (m) => m.role === 'tool' && !m.text.includes('tool_denied'),
      );
      frames.push({
        tokens: estimateRequestInput(request),
        bytes: byteRequestInput(request),
        output: request.maxOutputTokens,
        artist,
        feedback,
        history: data.history?.length ?? 0,
        reply: !!data.reply?.text,
        read,
        request: !!(data.current?.author && data.current?.text === base.input.text),
      });
      const answer = (value: string) => ({ kind: 'complete' as const, text: value, usage });
      if (feedback)
        return mode === 'cut'
          ? { kind: 'incomplete', text: 'обрыв', usage }
          : answer('Лишний вызов модели для объяснения.');
      step++;
      const tool = (name: string, args: object, count = 1) => ({
        kind: 'tool_calls' as const,
        text: null,
        usage,
        calls: Array.from({ length: count }, (_, i) => ({
          id: 'op' + step + '-' + i,
          name,
          arguments: JSON.stringify(args),
        })),
      });
      // После переполнения проверяем и повторный отказ, и пустой ответ на сокращённый запрос.
      if (mode === 'cut' && step === 2) return { kind: 'empty', finishReason: 'stop', usage };
      if (mode === 'ambiguous')
        return answer(data.reply?.text.includes('Кварц и Янтарь') ? clarify : 'Нет данных.');
      if (
        mode === 'explanation' ||
        mode === 'cut' ||
        (step === 1 && (mode === 'provider' || mode === 'missing' || mode === 'search'))
      )
        return { kind: 'error', code: 'context_length', message: 'synthetic' };
      if (mode === 'missing')
        return answer(artist && text.includes('Поток') && text.includes('дождя') ? final : 'Имя?');
      if (step === 2 && mode === 'search')
        return text.includes('Липа')
          ? tool('run_code', {
              code: 'const h=await callTool("history_search",{query:"Анонс для клуба Липа"});return await callTool("history_read",{ref:h.messages[0].ref});',
            })
          : answer('Имя?');
      if (step === 1 && mode === 'overflow')
        return tool('run_code', { code: "return 'a1'.repeat(1950)" }, Math.ceil(window / 2600));
      if (step === 1 && mode !== 'explicit') return tool('find_tools', { query: 'history_search' });
      if ((step === 2 && mode !== 'explicit') || (step === 1 && mode === 'explicit'))
        return artist
          ? tool('run_code', { code: 'return await callTool("history_search",{query:"Кварц"})' })
          : answer('Имя?');
      return answer(
        artist && text.includes('Поток') && text.includes('дождя') && read ? final : 'Имя?',
      );
    },
  };
  const failure = mode === 'explanation' || mode === 'cut';
  const expected = mode === 'ambiguous' ? clarify : failure ? explanation : final;
  const scenario: Scenario = {
    ...base,
    id: 'reply-recovery-' + persona + '-' + mode + '-' + window,
    persona: { id: persona },
    searchSkill: 'conversation',
    title: 'Ответ по выбранной реплике после сокращения',
    prompt: 'Ты в общей беседе. Отвечай по доступным фактам.',
    criteria: [
      {
        id: 'route',
        description: 'Вопрос, автор и выбранная реплика доступны в пределах окна.',
        check: ({ route }) =>
          route?.kind === 'reply' &&
          frames.length > 0 &&
          frames.every((f) => f.tokens + f.output <= window && f.request && f.reply && !f.feedback),
      },
      {
        id: 'source',
        description: 'Подмена получила нужное имя по подтверждённой связи.',
        check: () =>
          mode === 'search'
            ? !frames[0]?.artist &&
              !frames[1]?.artist &&
              frames[2]?.artist === true &&
              frames[2]?.read
            : mode === 'missing'
              ? !frames[0]?.artist && frames[1]?.artist === true
              : frames.every((f) => f.artist),
      },
      {
        id: 'path',
        description: 'Пройден заданный путь сжатия и чтения.',
        check: () => {
          if (!trace) return false;
          if (failure)
            return (
              trace.resultKind === 'context_limit' &&
              trace.publication.feedback === undefined &&
              trace.publication.reaction === 'notice' &&
              trace.publication.status === 'delivered' &&
              frames.length === 2
            );
          if (mode === 'missing')
            return trace.contextRecovery === true && trace.tools.length === 0 && step === 2;
          if (mode === 'ambiguous') return trace.tools.length === 0 && step === 1;
          const overflow = trace.tools.some((t) => t.name === 'run_code' && t.outcome === 'failed');
          return (
            overflow === (mode === 'overflow') &&
            !!trace.contextRecovery === ['provider', 'overflow', 'search'].includes(mode) &&
            trace.tools.filter((t) => t.name === 'run_code' && t.outcome === 'success').length ===
              1 &&
            !frames.some((f) => f.feedback)
          );
        },
      },
      {
        id: 'delivery',
        description:
          'Одна запись и один ответ автору, при нехватке места одно готовое уведомление.',
        check: ({ answer }) =>
          sends === 1 &&
          recorded &&
          answer?.kind === (failure ? 'notice' : 'answer') &&
          answer.text === expected &&
          answer.replyToMessageId === base.input.messageId &&
          !answer.mention,
      },
    ],
  };
  const result = await runScenario(scenario, client, {
    timeoutMs: 18000,
    observeNotices: true,
    modelContextTokens: window,
    ...(meter && { meter }),
    observeDelivery: (payload, saved, count) => {
      trace = payload;
      recorded = saved;
      sends = count;
    },
  });
  return {
    result,
    frames,
    recorded,
    sends,
    outcome: trace?.resultKind,
    publication: trace?.publication.status,
    tools: trace?.tools.map((t) => [t.name, t.outcome]),
  };
}
export async function localReplyRecovery() {
  const meter = await mainInputMeter('deepseek-v4.1-flash', 32768);
  const results = [];
  for (const sample of replyCases) results.push((await runReplyCase(sample, 32768, meter)).result);
  return results;
}
