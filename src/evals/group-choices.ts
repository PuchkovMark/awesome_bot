import type { IncomingMessage } from '../contracts/index';
import type { LlmClient } from '../llm/types';
import { choiceInput, choiceWindow } from '../core/message-router/followup';
import {
  groupReplyDecision,
  groupReplyRequests,
  groupReplyModel,
  groupReplyInstructionVersion,
} from '../core/message-router/group-reply-gate';
import { confirmChoice, openChoice } from '../storage/group-choices';
import type { GroupReplySource } from '../storage/group-reply-gate-store';
import { openStorage } from '../storage/index';
import { lifecycleBackend } from '../storage/lifecycle-store';

const windows = [{ seconds: 30, bystanders: 1 }, choiceWindow, { seconds: 150, bystanders: 5 }];
const questions = [
  'У пруда или в сосновом бору?',
  'Сначала кино или прогулка?',
  'В пятницу или в субботу?',
  'Синий или зелёный фон?',
  'Едем поездом или на машине?',
];
const answers = [
  'тогда второй',
  'Первый',
  '2',
  'давай вторую',
  'выбираю первый вариант',
  'тогда первую',
  'беру второй',
  '1',
  'второе',
  'первый вариант!',
];
const distractors = [
  'чужой автор',
  'чужой reply',
  'пересылка',
  'второй вопрос',
  'нет подтверждения',
  'уже ответил',
  'silent',
  'выключен',
  'односложное согласие',
  'другой выбор',
  'поздний выбор',
  'вопрос без выбора',
  'ответ неясен',
  'просьба купить',
  'другая тема',
  'ответ другому',
  'долгий поток',
  'чужой адрес',
  'потерян вопрос',
  'неизвестный reply',
];
const crowd = [
  'Дождь закончился.',
  'Кот опять в коробке.',
  'Спасибо за фото.',
  'Приехали.',
  'Свет включили.',
];

export async function choiceInputs() {
  const storage = await openStorage(':memory:');
  const lifecycle = lifecycleBackend(storage);
  const inputs = [];
  try {
    for (let i = 0; i < 130; i++) {
      const expected = i < 30;
      const kind = expected ? 'продолжение' : distractors[(i - 30) % distractors.length]!;
      const dense = (i + Math.floor(i / 20)) % 2 === 1;
      const chatId = `synthetic:choice-${i}` as const;
      const scope = lifecycle.apply(lifecycle.begin(chatId), {
        confidence: 'confirmed',
        bot: 'present',
      }).scope!;
      const mode = kind === 'silent' ? 'silent' : i % 4 < 2 ? 'normal' : 'active';
      const enabled = kind !== 'выключен';
      const sec =
        kind === 'поздний выбор'
          ? 100 + (i % 48)
          : expected && i > 27
            ? 91
            : [5, 18, 30, 47, 65, 89, 90][i % 7]!;
      const now = Date.now() - sec * 1000;
      await storage.chats.create(scope, { enabled, responseMode: mode, createdAt: 0 });
      const text =
        kind === 'односложное согласие'
          ? 'да'
          : kind === 'просьба купить'
            ? 'бери второй, купи'
            : answers[(i + Math.floor(i / 20)) % answers.length]!;
      const message: IncomingMessage = {
        kind: 'message',
        chatId,
        userId: kind === 'чужой автор' ? 'synthetic:boris' : 'synthetic:alice',
        authorName: 'Алиса',
        messageId: 'current',
        text,
        timestamp: now + sec * 1000,
        isGroupChat: true,
        isAdmin: false,
        isBot: false,
        isReplyToBot: false,
        isMentioned: false,
        attachments: [],
        ...(kind === 'чужой reply' || kind === 'ответ другому'
          ? { replyAddress: 'other', replyToMessageId: 'other' }
          : {}),
        ...(kind === 'неизвестный reply' ? { replyAddress: 'unknown' } : {}),
        hasOtherAddress: kind === 'чужой адрес',
        hasForwarded: kind === 'пересылка',
      };
      const append = async (id: string, content: string, author: 'alice' | 'boris' | 'bot') => {
        const bot = author === 'bot';
        const authorName = bot ? 'Пенёк' : author === 'alice' ? 'Алиса' : 'Борис';
        const userId = `synthetic:${author}` as const;
        const role = bot ? 'assistant' : 'user';
        const row = await storage.messages.append(scope, {
          chatId,
          messageId: id,
          userId,
          authorName,
          role,
          text: content,
          senderBot: bot,
          timestamp: now,
          ...(bot ? { replyToMessageId: 'start' } : {}),
        });
        return {
          id: row.id,
          author: userId,
          authorName,
          role,
          text: content,
          senderBot: Number(bot),
        } satisfies GroupReplySource;
      };
      const start = await append('start', 'Пенёк, подскажешь варианты?', 'alice');
      const question =
        kind === 'вопрос без выбора' ? 'Подробнее?' : questions[(i + Math.floor(i / 20)) % 5]!;
      const ask = async (id: string) => {
        const bot = await append(id, question, 'bot');
        if (kind !== 'нет подтверждения')
          lifecycle.transaction(scope, (db) => confirmChoice(db, scope, start.id, id, now));
        return bot;
      };
      const quote = await ask('bot');
      if (kind === 'второй вопрос') await ask('bot2');
      if (kind === 'потерян вопрос')
        lifecycle.transaction(scope, (db) =>
          db.prepare('DELETE FROM messages WHERE id=?').run(quote.id),
        );
      const nearby: GroupReplySource[] = [];
      if (kind === 'уже ответил' || kind === 'другая тема')
        nearby.unshift(
          await append('close', kind === 'уже ответил' ? 'выбрала' : 'Теперь про кино', 'alice'),
        );
      const other = kind === 'другой выбор' || kind === 'ответ неясен';
      const n = kind === 'долгий поток' ? 4 : dense ? 2 + (i % 2) : other ? 1 : 0;
      for (let j = 0; j < n; j++)
        nearby.unshift(
          await append(
            'n' + j,
            other && j === n - 1
              ? kind === 'другой выбор'
                ? 'Алиса, какой из двух билетов берёшь?'
                : 'Первый или второй фильм, Алиса?'
              : crowd[j]!,
            'boris',
          ),
        );
      const current = await append('current', text, kind === 'чужой автор' ? 'boris' : 'alice');
      const admitted = windows.map(
        (w) =>
          choiceInput(message) &&
          lifecycle.transaction(
            scope,
            (db) => !!openChoice(db, scope, current.id, message.timestamp, w),
          ),
      );
      // Общая для контрольных правил проверка до учёта промежуточных слов и срока.
      const eligible =
        choiceInput(message) &&
        lifecycle.transaction(scope, (db) => {
          const pairs = db
            .prepare(
              `SELECT p.question FROM group_choices p
           JOIN personal_visible_messages q ON q.chat_id=p.chat_id AND q.id=p.question
           JOIN personal_visible_messages o ON o.chat_id=p.chat_id AND o.id=p.original
           WHERE p.chat_id=? AND p.generation=? AND p.consumed IS NULL AND o.user_id=? LIMIT 2`,
            )
            .all(scope.chatId, scope.generation, current.author);
          return pairs.length === 1;
        });
      inputs.push({
        id: i + 1,
        expected,
        kind,
        mode,
        enabled,
        flow: n >= 2 ? 'dense' : 'quiet',
        seconds: sec,
        n,
        admitted,
        context: { current, quote, nearby, followup: true as const, eligible },
      });
    }
    return inputs;
  } finally {
    await storage.close();
  }
}

export async function evaluateChoices(client: LlmClient, limit: number) {
  let remaining = limit;
  const rows = [];
  for (const { context, ...input } of await choiceInputs()) {
    const request = input.admitted.some(Boolean)
      ? groupReplyRequests(
          { kind: 'name', otherAddress: 0, forwarded: 0 },
          context,
          'synthetic-choices',
          AbortSignal.timeout(45000),
        )[0]
      : undefined;
    const reserve = request ? request.input + request.request.maxOutputTokens : 0;
    const start = performance.now();
    const run = request && remaining >= reserve;
    if (run) remaining -= reserve;
    const result = run && request ? await client.complete(request.request).catch(() => null) : null;
    const decision = !request ? 'local' : run ? groupReplyDecision(result) : 'budget';
    rows.push({
      ...input,
      question: context.quote.text,
      answer: context.current.text,
      between: context.nearby.map((r) => r.text).reverse(),
      decision,
      reserve: run ? reserve : 0,
      ms: run ? Math.round(performance.now() - start) : null,
      usage: result && 'usage' in result ? result.usage : null,
    });
  }
  return {
    model: groupReplyModel,
    instruction: groupReplyInstructionVersion,
    remaining,
    windows,
    rows,
  };
}
