import type { RuntimeTool } from '../tools/registry';
import { scheduleFact, correctedTime } from '../tools/reply-correction';
import {
  ordinaryReply,
  announcementCandidates,
  confirmCorrection,
} from '../storage/ordinary-replies';
import { lifecycleBackend } from '../storage/lifecycle-store';
import { actionReply, type ActionContext } from './chat-action';
import type { ReplyAction } from '../storage/reply-actions';
import { replyPublication } from './reply-publication';

export function correctionTools(ctx: ActionContext): RuntimeTool[] {
  const { storage, scope, question, capabilities } = ctx;
  const target = question.replyToMessageId;
  if (!target || capabilities.support.edit !== 'supported') return [];
  const lifecycle = lifecycleBackend(storage);
  const snapshot = () => lifecycle.transaction(scope, (db) => ordinaryReply(db, scope, target));
  const reply = snapshot();
  if (!reply || !scheduleFact(reply.text) || reply.id >= question.id) return [];
  const clock = { type: 'string', minLength: 4, maxLength: 5 };
  return [
    {
      name: 'correct_reply',
      access: 'write',
      requiredCapabilities: ['send', 'reply', 'edit'],
      description:
        'Исправить время встречи в моём обычном ответе по замечанию участника, ответившего на него. До правки сверяю время с независимым объявлением организатора в этой беседе. Передай исходное время и поправку самого участника в формате ЧЧ:ММ. На вопрос или просьбу о новом тексте отвечай отдельно без правки. Если знаешь ссылку на объявление в истории, укажи её в source.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['before', 'after'],
        properties: { before: clock, after: clock, source: { type: 'string', maxLength: 60 } },
      },
      async execute(args) {
        const before = String(args.before),
          after = String(args.after);
        const correction = correctedTime(reply.text, before, after, question.text);
        const unclear = () =>
          actionReply({
            text: 'Не могу подтвердить поправку. Покажи объявление организатора с точным временем.',
          });
        if (!correction) return unclear();
        const ref = typeof args.source === 'string' ? ctx.message(args.source) : undefined;
        const announcement = () =>
          lifecycle.transaction(scope, (db) => {
            const rows = announcementCandidates(db, scope, reply.id);
            const seen = new Set<string>();
            const candidates = rows.filter((row) => {
              if (row.id === question.id || row.userId === question.userId) return false;
              const fact = scheduleFact(row.text, true);
              if (!fact || fact.subject !== correction.subject || seen.has(row.userId))
                return false;
              seen.add(row.userId);
              return true;
            });
            const first = candidates[0];
            // Устаревшее объявление, разные версии от разных авторов и соседняя ветка не доказывают факт.
            if (
              !first ||
              first.id >= question.id ||
              candidates.some((row) => scheduleFact(row.text, true)?.time !== after) ||
              (args.source !== undefined && first.id !== ref) ||
              (!first.linked &&
                first.parent !== reply.messageId &&
                first.parent !== reply.replyToMessageId)
            )
              return;
            return first;
          });
        const source = announcement();
        if (!source || !(await ctx.isAdmin(source.userId))) return unclear();
        const current = () => {
          const latest = snapshot();
          const evidence = announcement();
          return (
            latest?.version === reply.version &&
            latest.hash === reply.hash &&
            evidence?.id === source.id &&
            evidence.text === source.text
          );
        };
        if (!current()) return unclear();
        const action: ReplyAction = {
          operation: 'edit',
          question: question.id,
          target: reply.id,
          source: source.id,
          text: correction.corrected,
          request: {
            id: 'reply-' + scope.generation + '-' + question.id,
            kind: 'edit',
            purpose: 'reply',
            target,
            targetHash: reply.hash,
            version: reply.version,
            text: correction.corrected,
          },
        };
        return replyPublication(ctx, action, {
          current,
          allow: () => ctx.isAdmin(source.userId),
          fallback:
            'Не удалось изменить исходный ответ. По объявлению верное время — ' + after + '.',
          confirm: (db, _id, version, published) =>
            confirmCorrection(db, scope, published, version),
        });
      },
    },
  ];
}
