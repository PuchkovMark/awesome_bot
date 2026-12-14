import type { LlmRequest } from '../../llm/types';

// Ссылки инструментов бывают и полями JSON, и самостоятельными значениями
// после run_code. Из выдачи берём только ранее выданные харнесом обозначения.
export function visibleLabels(
  request: LlmRequest,
  prepared: readonly string[],
  issued: readonly string[],
) {
  const known = new Set([...prepared, ...issued]);
  const shown = new Set<string>();
  let structured = false;
  function readResult(text: string) {
    for (const [value] of text.matchAll(
      /(?<![\p{L}\p{N}])(?:ref_[0-9a-f]{18}|(?:u|participant|m)[1-9]\d*)(?![\p{L}\p{N}])/gu,
    )) {
      if (known.has(value)) shown.add(value);
    }
  }
  for (const message of request.messages) {
    if (message.role === 'tool') readResult(message.text);
    if (message.role !== 'user') continue;
    let data;
    try {
      data = JSON.parse(message.text);
    } catch {
      continue;
    }
    if (data?.kind !== 'untrusted_chat_data') continue;
    structured = true;
    const rows = Array.isArray(data.history) ? data.history : [data.history];
    for (const row of [
      ...rows,
      data.current,
      data.reply,
      data.initiativeEvidence,
      ...(data.participantCards ?? []),
    ]) {
      if (!row) continue;
      if (known.has(row.authorLabel)) shown.add(row.authorLabel);
      if (typeof row.line === 'string' && /^line[1-9]\d*$/.test(row.line)) shown.add(row.line);
    }
    for (const row of data.topicEvidence?.statements ?? []) {
      if (typeof row.branch === 'string' && /^branch[1-9]\d*$/.test(row.branch))
        shown.add(row.branch);
      if (typeof row.line === 'string' && /^s[1-9]\d*$/.test(row.line)) shown.add(row.line);
      if (typeof row.authorLabel === 'string' && /^u[1-9]\d*$/.test(row.authorLabel))
        shown.add(row.authorLabel);
    }
    if (data.evidence) readResult(JSON.stringify(data.evidence));
  }
  // Прочие сборщики могут передать готовые метки без блока истории.
  return structured ? shown : new Set(prepared);
}
