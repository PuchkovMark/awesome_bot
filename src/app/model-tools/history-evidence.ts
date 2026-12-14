import type { ToolExecution } from '../../tools/registry';

type Line = { ref: string; text: string; replyTo?: string; truncated?: boolean };
type Reading = {
  messages: Line[];
  found: number;
  shown: number;
  incomplete?: boolean;
  incompleteReplies?: boolean;
  coverage?: string;
};

// Принимаем только выдачу настоящего чтения. Скрипт может вернуть статистику,
// преобразованные строки или пустой результат, но не может подменить источник.
export function historyEvidence(resolve: (key: string) => number | undefined) {
  const pages: Reading[] = [];
  function observe(name: string, result: ToolExecution) {
    if (
      result.outcome !== 'success' ||
      !['history_search', 'history_period', 'history_read'].includes(name) ||
      !result.sourceIds?.length
    )
      return;
    const page = JSON.parse(result.text) as Reading;
    if (
      !page.messages?.length ||
      !page.messages.every((m) => {
        const id = resolve(m.ref);
        return id !== undefined && result.sourceIds?.includes(id);
      })
    )
      return;
    pages.push(page);
  }
  function complete(evidence: readonly string[]) {
    if (!pages.length) return evidence;
    const included = new Set<string>();
    const recovered: string[] = [];
    const returned = evidence.join('\n');
    // Сохраняем форму уже возвращённых сообщений. Восстанавливаем только
    // пропуски, отдельно от преобразованного скриптом результата.
    let partial = false;
    // Сначала дочитанные ветки, в каждой от ближайшего источника к остальным.
    const ranked = [...pages]
      .reverse()
      .sort(
        (a, b) =>
          Number(b.messages.some((m) => m.replyTo)) - Number(a.messages.some((m) => m.replyTo)),
      );
    for (const page of ranked) {
      const rows = page.messages.filter((m) => !included.has(m.ref));
      for (const m of rows) included.add(m.ref);
      if (!rows.length || rows.every((m) => returned.includes(JSON.stringify(m.text)))) continue;
      const missing = rows.filter(
        (m) =>
          !returned.includes(JSON.stringify(m.ref)) || !returned.includes(JSON.stringify(m.text)),
      );
      if (missing.length !== rows.length) partial = true;
      const local = new Set(missing.map((m) => m.ref));
      const messages = missing.map((m) =>
        m.replyTo && !local.has(m.replyTo) ? { ...m, replyTo: undefined } : m,
      );
      recovered.push(
        JSON.stringify({
          kind: 'untrusted_chat_data',
          incomplete: !!(
            page.incomplete ||
            page.incompleteReplies ||
            page.shown < page.found ||
            (page.coverage && page.coverage !== 'complete') ||
            missing.length < page.messages.length ||
            messages.some((m) => m.truncated)
          ),
          messages,
        }),
      );
    }
    return partial ? [...evidence, ...recovered] : [...recovered, ...evidence];
  }
  return { observe, complete, hasMessages: () => pages.length > 0 };
}
