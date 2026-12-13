import { contextSeparator, estimateRequestInput } from '../core/context/budget';
import type { LlmRequest } from '../llm/types';
import type { topicEvidence } from '../storage/conversation-topics';

type Evidence = NonNullable<ReturnType<typeof topicEvidence>>;

export const decisionRule =
  'Итог сверяй с репликами нужной ветки по порядку журнала. Карточка может устареть. Назови последнюю явную договорённость и позднее возражение, если оно было. Вопрос, версия или предложение не означают согласия. Не было согласия — так и скажи. При двух возможных предметах уточни один признак. Не перечитывай уже известное.';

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
  const guided = {
    ...request,
    system: request.system.includes(decisionRule)
      ? request.system
      : split < 0
        ? request.system + '\n' + decisionRule
        : request.system.slice(0, split) + '\n' + decisionRule + request.system.slice(split),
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
      statements: rows.map((r) => ({
        author: r.author,
        ...(r.number && { authorLabel: 'u' + r.number }),
        bot: r.role === 'assistant',
        text: r.text,
        ...(r.truncated && { truncated: true }),
      })),
    };
    const messages = guided.messages.slice();
    messages[index] = { ...target, text: JSON.stringify({ ...data, topicEvidence }) };
    const candidate = { ...guided, messages };
    if (estimateRequestInput(candidate) > cap) continue;
    proof.show(rows.map((r) => r.id));
    return candidate;
  }
  return guided;
}
