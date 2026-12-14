import { contextSeparator, estimateRequestInput } from '../core/context/budget';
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

export function withDecision(
  request: LlmRequest,
  index: number,
  limit: number,
  proof: { title: string; evidence: Evidence; show: (ids: number[]) => void } | undefined,
) {
  const target = request.messages[index];
  if (target?.role !== 'user' || !target.text) return request;
  const data = JSON.parse(target.text);
  if (data.kind !== 'untrusted_chat_data' || data.topicEvidence) return request;
  const split = request.system.indexOf(contextSeparator);
  const guidance =
    decisionRule +
    (proof
      ? ' Сохраняй границы решения. Утверждение части проекта ничего не говорит об отказе от всего остального. Если не хватает времени или места встречи, назови известную часть и уточни недостающее. Прямое согласие в ответ на предложение встречи вместе с указанным в этом ответе временем даёт место и время. Не требуй повторного согласия без возражения. Автор вопроса может отличаться от автора цитаты. Приписывай предложение тому, кто его написал. Говори о пробелах в доступных данных, не обо всей переписке. Ответь текстом, без повторного чтения.'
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
  if (estimateRequestInput(guided) > limit) return request;
  if (!proof) return guided;
  const { title, evidence } = proof;
  const cap = Math.min(limit, estimateRequestInput(guided) + 2048);
  // Не отделяем позднюю поправку от конца страницы ради более старой карточки.
  for (let skip = 0; skip < evidence.rows.length; skip++) {
    const rows = evidence.rows.slice(skip);
    const topicEvidence = {
      title,
      incomplete: evidence.incomplete || skip > 0,
      statements: rows.map((r, i) => {
        const parent = rows.findIndex((item, j) => j < i && item.localRef === r.parentRef);
        return {
          line: 's' + (i + 1),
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
    // Вопрос о решении уже привязан к источникам. Убираем только дальний фон.
    const context =
      Array.isArray(data.history) && data.history.length > 8
        ? { ...data, history: data.history.slice(-8) }
        : data;
    messages[index] = { ...target, text: JSON.stringify({ ...context, topicEvidence }) };
    const candidate = { ...guided, messages };
    if (estimateRequestInput(candidate) > cap) continue;
    proof.show(rows.map((r) => r.id));
    return candidate;
  }
  return guided;
}
