import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { questionImageTokens } from '../contracts/message-image';
import { isRecord, prepareRequest } from './validation';
import type { CounterFactory, InputClass } from '../core/context/request-budget';

export const deepSeekModel = 'deepseek-v4.1-flash';
export const deepSeekFormat = 'v4.1-314113f8-max-1';

type Call = { id: string; function: { name: string; arguments: string } };
type Wire = {
  messages: { role: string; content: string | null; tool_calls?: Call[]; tool_call_id?: string }[];
  tools?: { function: unknown }[];
};

// В шаблоне схем и аргументов разделители JSON включают пробел.
function json(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(json).join(', ') + ']';
  if (isRecord(value))
    return (
      '{' +
      Object.entries(value)
        .map(([key, item]) => JSON.stringify(key) + ': ' + json(item))
        .join(', ') +
      '}'
    );
  return JSON.stringify(value);
}

function invocation(call: Call) {
  const args: unknown = JSON.parse(call.function.arguments);
  if (!isRecord(args)) throw new TypeError();
  const parameters = Object.entries(args).map(([key, value]) => {
    const string = typeof value === 'string';
    return (
      '<｜DSML｜ parameter name="' +
      key +
      '" string="' +
      String(string) +
      '">' +
      (string ? value : json(value)) +
      '</｜DSML｜ parameter>'
    );
  });
  return (
    '<｜DSML｜ invoke name="' +
    call.function.name +
    '">\n' +
    parameters.join('\n') +
    '\n</｜DSML｜ invoke>'
  );
}

function measure(wire: Wire, count: (text: string) => number) {
  const [system, ...messages] = wire.messages;
  const tools = wire.tools;
  const lastUser = messages.findLastIndex((m) => m.role === 'user');
  // BOS, System и числовой префикс reasoning_effort=max.
  let text = 2 + 25 + count((system!.content ?? '') + (tools ? '\n\n' : ''));
  let format: InputClass = tools ? 'schemas' : 'plain';
  if (tools) text += 193 + count(tools.map((t) => json(t.function)).join('\n')) + 19;
  let pending: Call[] = [];
  for (let i = 0; i < messages.length;) {
    const row = messages[i]!;
    if (row.role === 'assistant') {
      const calls = row.tool_calls;
      pending = calls ?? [];
      // С инструментами сохраняются начало и конец рассуждения. Без них
      // для прошлых ходов остаётся только маркер конца рассуждения.
      text += Number(!!tools || i > lastUser) + 1;
      text += count(
        (row.content ?? '') +
          (calls
            ? '\n\n<｜DSML｜ calls>\n' + calls.map(invocation).join('\n') + '\n</｜DSML｜ calls>'
            : ''),
      );
      i++;
      continue;
    }
    const results = new Map<string, string>(),
      parts: string[] = [];
    while (i < messages.length && messages[i]!.role !== 'assistant') {
      const message = messages[i++]!;
      if (message.role === 'tool') {
        format = 'results';
        results.set(message.tool_call_id!, '<tool_result>' + message.content + '</tool_result>');
      } else parts.push(message.content!);
    }
    if (results.size !== pending.length) throw new TypeError();
    const ordered = pending.map((call) => {
      const result = results.get(call.id);
      if (!result || !results.delete(call.id)) throw new TypeError();
      return result;
    });
    // User, Assistant, переключатель рассуждения.
    text += 3 + count([...ordered, ...parts].join('\n\n'));
  }
  return { text, format };
}

async function checked(dir: URL, name: string, expected: string) {
  const bytes = await readFile(new URL(name, dir));
  if (createHash('sha256').update(bytes).digest('hex') !== expected) throw new TypeError();
  return JSON.parse(bytes.toString('utf8'));
}

export async function loadDeepSeekCounter(
  model: string,
  dir = new URL('./tokenizers/deepseek-v4.1-flash/', import.meta.url),
): Promise<CounterFactory | undefined> {
  if (model !== deepSeekModel) return;
  try {
    const [data, config] = await Promise.all([
      checked(
        dir,
        'tokenizer.json',
        'c90dfa01249db1be4245780a052ede752e1361c612ac6d08e2bdada7d599476b',
      ),
      checked(
        dir,
        'tokenizer_config.json',
        '6ac8c8dc065ed118161d02dd532749ae3f52c243deac27872134fae2f50d8547',
      ),
    ]);
    const { PreTrainedTokenizer } = await import('@huggingface/transformers');
    const tokenizer = new PreTrainedTokenizer(data, config);
    const bpe = tokenizer.model;
    if (!('clear_cache' in bpe) || typeof bpe.clear_cache !== 'function') return;
    const clear = bpe.clear_cache.bind(bpe);
    return () => {
      // Ключи с текстом принадлежат только этому заданию. Внутренний кэш
      // общей библиотеки очищается синхронно до передачи управления.
      const counts = new Map<string, number>();
      let bytes = 0;
      function count(text: string) {
        const known = counts.get(text);
        if (known !== undefined) return known;
        const size = Buffer.byteLength(text);
        if (size > 12 * 1048576 || text.includes('<｜deepseek_image｜>')) throw new TypeError();
        // Не разрываем слово, эмодзи или пробельную группу. Перед началом
        // следующей строки BPE гарантированно начинает новую лексему.
        let n = 0;
        for (let at = 0; at < text.length;) {
          let end = at + 131072;
          if (end < text.length) {
            const boundary = /\n(?=[\p{L}\p{N}])/gu;
            boundary.lastIndex = end;
            end = boundary.exec(text) ? boundary.lastIndex : text.length;
          }
          n += tokenizer.encode(text.slice(at, end), { add_special_tokens: false }).length;
          at = end;
        }
        if (bytes + size <= 8 * 1048576 && counts.size < 1024) {
          counts.set(text, n);
          bytes += size;
        }
        return n;
      }
      return (request) => {
        let media = 0;
        const messages = request.messages.map((m) => {
          if (m.role !== 'user' || !(m.image || m.images)) return m;
          media += questionImageTokens(m);
          return { role: m.role, text: m.text };
        });
        const wire = JSON.parse(
          prepareRequest({ ...request, messages }, model, 'max').body,
        ) as Wire;
        try {
          return { ...measure(wire, count), media };
        } finally {
          clear();
        }
      };
    };
  } catch {
    return;
  }
}
