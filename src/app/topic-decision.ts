import { contextSeparator, estimateRequestInput } from '../core/context/budget';
import { fitHistory } from '../core/context/history-window';
import type { LlmRequest } from '../llm/types';
import type { topicEvidence } from '../storage/conversation-topics';

type Evidence = NonNullable<ReturnType<typeof topicEvidence>>;

export const decisionRule =
  'Определи ветку по смыслу всего вопроса, включая действие и детали. Если подходит одна, отвечай только о ней, без одноимённых историй и уточнений. Если действительно подходят две, задай один различающий вопрос. Итог сверяй по порядку журнала. Карточка может устареть. Сообщения в topicEvidence идут от старых к новым. Явное новое решение заменяет прежнее, в том числе прежнюю паузу. Назови последнюю явную договорённость и позднее возражение, если оно было. Личное несогласие само не отменяет решения. Предложение, версия или вопрос ничего не утверждают. Если никто не сообщил о решении, скажи об этом. Когда сведения уже есть, сразу ответь кратко.';

export function asksForDecision(text: string) {
  return /(?<!\p{L})(?:итог|договорил|решил|решен|решён|утвердил|согласова|закончил|остановил|продолжа|чем кончил|в силе)/iu.test(
    text,
  );
}

type PreparedRows = ReadonlyMap<string, { messageIds: number[]; text: string }>;
type VisibleRow = { line?: string; replyTo?: string; truncated?: boolean };

// При пересборке позиции могли сдвинуться. Убираем дубликат только в проверенном окне.
function alreadyVisible(
  base: PreparedRows,
  data: { history?: VisibleRow[]; reply?: VisibleRow },
  evidence: Evidence,
) {
  if (evidence.incomplete || !Array.isArray(data.history)) return false;
  const rows = new Map<number, VisibleRow>();
  const remember = (key: string, row: VisibleRow) => {
    const original = base.get(key);
    const id = original?.messageIds[0];
    if (id !== undefined && !row.truncated && original?.text === JSON.stringify(row))
      rows.set(id, row);
  };
  if (base.has('history' + (data.history.length + 1))) return false;
  data.history.forEach((row, i) => remember('history' + (i + 1), row));
  if (data.reply) remember('reply', data.reply);
  return evidence.rows.every((source) => {
    const row = rows.get(source.id);
    if (!row) return false;
    if (!source.parentRef) return true;
    const parent = evidence.rows.find((r) => r.localRef === source.parentRef);
    return parent && row.replyTo && rows.get(parent.id)?.line === row.replyTo;
  });
}

export function withDecision(
  request: LlmRequest,
  index: number,
  limit: number,
  proof: { title: string; evidence: Evidence; show: (ids: number[]) => void } | undefined,
  base?: PreparedRows,
) {
  const target = request.messages[index];
  if (target?.role !== 'user' || !target.text) return request;
  const data = JSON.parse(target.text);
  if (data.kind !== 'untrusted_chat_data' || data.topicEvidence) return request;
  const split = request.system.indexOf(contextSeparator);
  const guidance =
    decisionRule +
    (proof
      ? ' Сохраняй границы решения. Утверждение части проекта ничего не говорит об отказе от всего остального. Если не хватает времени или места встречи, назови известную часть и уточни недостающее. Прямое согласие в ответ на предложение встречи вместе с указанным в этом ответе временем даёт место и время. Не требуй повторного согласия без возражения. Автор вопроса может отличаться от автора цитаты. Приписывай предложение тому, кто его написал. Говори о пробелах в доступных данных, не обо всей переписке. Разные branch обозначают отдельные ветки. Не связывай их по одному имени. При incomplete или truncated не выдавай фрагмент за полную проверку. Пропущенная связь не доказывает согласие. Если доступных оснований хватает, сразу ответь текстом.'
      : /проект/iu.test(data.current?.text ?? '')
        ? ' Для вопроса об итогах проекта проверь родителей и прямые ответы содержательной ветки. Используй уже полученные место, ограничение и статус. Если сведения достаточны, заверши текстом.'
        : '');
  const guided = {
    ...request,
    system: request.system.includes(decisionRule)
      ? request.system
      : split < 0
        ? request.system + '\n' + guidance
        : request.system.slice(0, split) + '\n' + guidance + request.system.slice(split),
  };
  const fitted = index === 0 ? fitHistory(guided, limit) : guided;
  if (estimateRequestInput(fitted) > limit) return request;
  if (!proof) return fitted;
  const { title, evidence } = proof;
  if (base && fitted === guided && alreadyVisible(base, data, evidence)) {
    proof.show(evidence.rows.map((r) => r.id));
    return guided;
  }
  // Сначала удаляем посторонний фон. Если сама ветка велика, защищаем начало и хвост.
  const cost = estimateRequestInput(guided);
  for (let count = evidence.rows.length; count >= Math.min(1, evidence.rows.length); count--) {
    const rows =
      count <= 1 ? evidence.rows.slice(-1) : [evidence.rows[0]!, ...evidence.rows.slice(1 - count)];
    const topicEvidence = {
      title,
      incomplete: evidence.incomplete || count < evidence.rows.length,
      statements: rows.map((r, i) => {
        const parent = rows.findIndex((item, j) => j < i && item.localRef === r.parentRef);
        return {
          line: 's' + (i + 1),
          ...(r.branch && { branch: 'branch' + r.branch }),
          ...(parent >= 0 && { replyTo: 's' + (parent + 1) }),
          author: r.author,
          ...(r.number && { authorLabel: 'u' + r.number }),
          bot: r.role === 'assistant',
          text: r.text,
          ...(r.truncated && { truncated: true }),
        };
      }),
    };
    const messages = guided.messages.slice();
    messages[index] = { ...target, text: JSON.stringify({ ...data, topicEvidence }) };
    const full = { ...guided, messages };
    if (estimateRequestInput(full) - cost > 2048) continue;
    const candidate = index === 0 ? fitHistory(full, limit) : full;
    if (estimateRequestInput(candidate) > limit) continue;
    proof.show(rows.map((r) => r.id));
    return candidate;
  }
  return fitted;
}
