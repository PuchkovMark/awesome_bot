import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { isRecord } from './validation';

export const hy4Model = 'hy4-flash';
export const hy4Window = {
  window: 1_048_576,
  maxInput: 983_040,
  maxOutput: 65_536,
} as const;
export const hy4Format = 'opencode-go/openai/hy4-1e3e4005-high-1';

type Call = { id: string; function: { name: string; arguments: string } };
type Row = { role: string; content: string | null; tool_calls?: Call[]; tool_call_id?: string };
type Wire = {
  model: string;
  messages: Row[];
  tools?: { function: unknown }[];
  reasoning_effort?: string;
};

function json(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(json).join(', ') + ']';
  if (isRecord(value))
    return (
      '{' +
      Object.entries(value)
        .map(([k, v]) => JSON.stringify(k) + ': ' + json(v))
        .join(', ') +
      '}'
    );
  return JSON.stringify(value);
}

const start = (role: string) => '<｜hy_start:opensource｜>' + role + '<｜hy_middle:opensource｜>';
const end = '<｜hy_end:opensource｜>';
const tag = (name: string, text: string) =>
  '<' + name + ':opensource>' + text + '</' + name + ':opensource>';

function invoke(call: Call) {
  const args: unknown = JSON.parse(call.function.arguments);
  if (!isRecord(args)) throw new TypeError();
  return tag(
    'tool_call',
    call.function.name +
      Object.entries(args)
        .map(
          ([key, value]) =>
            tag('arg_key', key) + tag('arg_value', typeof value === 'string' ? value : json(value)),
        )
        .join(''),
  );
}

// Формат текстовой части шаблона Tencent. Файлы шаблонов и код модели не исполняются.
function measure(wire: Wire, count: (text: string) => number) {
  const [system, ...messages] = wire.messages;
  if (
    wire.reasoning_effort !== undefined &&
    wire.reasoning_effort !== 'none' &&
    wire.reasoning_effort !== 'high'
  )
    throw new TypeError();
  // На входе Go это none, в шаблоне Tencent — no_think с закрытым блоком.
  const skip = wire.reasoning_effort === 'none';
  if (wire.model !== hy4Model || system?.role !== 'system' || typeof system.content !== 'string')
    throw new TypeError();
  // В закреплённой редакции до и после JSON-схем 115 токенов, включая разделители.
  const tools = wire.tools?.length
    ? count(wire.tools.map((t) => json(t.function)).join('\n')) + (system.content ? 115 : 114)
    : 0;
  let n =
    tools +
    count(
      start('system') +
        system.content +
        '<｜reasoning_mode:opensource｜>reasoning_effort:' +
        (skip ? 'no_think' : 'high') +
        end,
    );
  for (let i = 0; i < messages.length; i++) {
    const row = messages[i]!;
    if (row.role === 'user' && typeof row.content === 'string') {
      n += count(start('user') + row.content + end);
      continue;
    }
    if (row.role !== 'assistant') throw new TypeError();
    const calls = row.tool_calls;
    const text =
      tag('think', '') +
      (row.content ?? '') +
      (calls ? tag('tool_calls', calls.map(invoke).join('')) : '');
    n += count(start('assistant') + text + end);
    if (!calls) continue;
    const results = new Map<string, string>();
    for (let j = 0; j < calls.length; j++) {
      const next = messages[++i];
      if (next?.role !== 'tool' || !next.tool_call_id || typeof next.content !== 'string')
        throw new TypeError();
      results.set(next.tool_call_id, tag('tool_response', next.content));
    }
    const answers = calls.map((call) => {
      const value = results.get(call.id);
      if (!value || !results.delete(call.id)) throw new TypeError();
      return value;
    });
    n += count(start('tool') + answers.join('') + end);
  }
  if (messages.at(-1)?.role !== 'assistant')
    n += count(start('assistant') + (skip ? tag('think', '') : '<think:opensource>'));
  return n;
}

export async function loadHy4Counter(dir = new URL('./tokenizers/hy4-flash/', import.meta.url)) {
  async function checked(name: string, hash: string) {
    const bytes = await readFile(new URL(name, dir));
    if (createHash('sha256').update(bytes).digest('hex') !== hash) throw new TypeError();
    return JSON.parse(bytes.toString('utf8'));
  }
  try {
    const [data, config] = await Promise.all([
      checked('tokenizer.json', '2e3f3d22065c2be5765ce99ab2410411ae338b32ce809ea20dcdb61d00198e83'),
      checked(
        'tokenizer_config.json',
        '99454b593e1f893db010ab3d8968d32ff886e3711051e3e52243f0f6fc3b92dc',
      ),
    ]);
    const { PreTrainedTokenizer } = await import('@huggingface/transformers');
    const tokenizer = new PreTrainedTokenizer(data, config);
    const bpe = tokenizer.model;
    if (!('clear_cache' in bpe) || typeof bpe.clear_cache !== 'function') return;
    const clear = bpe.clear_cache.bind(bpe);
    return (wireBody: string) => {
      if (Buffer.byteLength(wireBody) > 12 * 1024 * 1024) throw new RangeError();
      try {
        return measure(JSON.parse(wireBody) as Wire, (s) => {
          // Не разрезаем буквы слова и группы пробелов. Для слишком длинной
          // лексемы безопаснее вернуть управление оценке по байтам.
          let total = 0;
          for (let from = 0; from < s.length;) {
            let to = from + 131072;
            if (to < s.length) {
              const boundary = /\n(?=[\p{L}\p{N}])/gu;
              boundary.lastIndex = to;
              if (boundary.exec(s)) to = boundary.lastIndex;
              else to = s.length;
            }
            if (to - from > 2_000_000) throw new RangeError();
            total += tokenizer.encode(s.slice(from, to), { add_special_tokens: false }).length;
            from = to;
          }
          return total;
        });
      } finally {
        clear();
      }
    };
  } catch {
    return;
  }
}
