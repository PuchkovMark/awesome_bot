import { AutoTokenizer, AutoModel, Tensor, env } from '@huggingface/transformers';
import type { EmbeddingKind } from './e5';
env.allowRemoteModels = false;
async function load() {
  const directory = process.argv[2]!;
  const tokenizer = await AutoTokenizer.from_pretrained(directory, { local_files_only: true });
  const model = await AutoModel.from_pretrained(directory, {
    local_files_only: true,
    device: 'cpu',
    dtype: 'fp32',
    session_options: { intraOpNumThreads: 2, interOpNumThreads: 1 },
  });
  return { tokenizer, model };
}
let loaded: ReturnType<typeof load> | undefined;
async function encode(kind: EmbeddingKind, texts: string[]) {
  const { tokenizer, model } = await (loaded ??= load());
  const vectors = texts.map(() => new Float32Array(384));
  const prefix = tokenizer.encode(kind + ':', { add_special_tokens: false });
  const room = 512 - prefix.length - 2;
  const batch: { index: number; tokens: number[]; weight: number }[] = [];
  async function flush() {
    if (!batch.length) return;
    const width = Math.max(...batch.map((row) => row.tokens.length));
    const input = new BigInt64Array(batch.length * width).fill(BigInt(tokenizer.pad_token_id));
    const mask = new BigInt64Array(input.length);
    for (const [i, row] of batch.entries()) {
      row.tokens.forEach((token, j) => {
        input[i * width + j] = BigInt(token);
        mask[i * width + j] = 1n;
      });
    }
    const shape = [batch.length, width];
    const hidden: Tensor = (
      await model({
        input_ids: new Tensor('int64', input, shape),
        attention_mask: new Tensor('int64', mask, shape),
      })
    ).last_hidden_state;
    if (hidden.dims[2] !== 384 || !(hidden.data instanceof Float32Array))
      throw Error('history_model_output');
    const data = hidden.data;
    batch.forEach(({ index, tokens, weight }, i) => {
      const vector = vectors[index]!;
      for (let j = 0; j < tokens.length; j++) {
        const offset = (i * width + j) * 384;
        for (let d = 0; d < vector.length; d++)
          vector[d] = vector[d]! + data[offset + d]! * (weight / tokens.length);
      }
    });
    batch.length = 0;
  }
  for (const [index, text] of texts.entries()) {
    const ids = tokenizer.encode(text, { add_special_tokens: false });
    for (let pos = 0; pos < Math.max(ids.length, 1); pos += room) {
      const part = ids.slice(pos, pos + room);
      batch.push({
        index,
        tokens: [tokenizer.bos_token_id, ...prefix, ...part, tokenizer.eos_token_id],
        weight: Math.max(part.length, 1),
      });
      if (batch.length === 8) await flush();
    }
  }
  await flush();
  for (const vector of vectors) {
    const norm = Math.hypot(...vector);
    if (!Number.isFinite(norm) || norm === 0) throw Error('history_model_output');
    for (let i = 0; i < vector.length; i++) vector[i] = vector[i]! / norm;
  }
  return vectors;
}
process.once('disconnect', () => process.exit());
process.on('message', ({ kind, texts }: { kind: EmbeddingKind; texts: string[] }) => {
  encode(kind, texts)
    .then(
      (result) => {
        process.send?.(result);
      },
      () => {
        loaded = undefined;
        process.send?.(null);
      },
    )
    .catch(() => {
      if (process.connected) process.disconnect?.();
    });
});
