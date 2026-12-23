import type {
  Marketplace,
  ProductConstraints,
  ProductDecision,
} from '../../src/contracts/product-conditions';
import { conditionInstruction } from '../../src/core/agent-loop/product-conditions';
import type { LlmClient } from '../../src/llm/types';

export const permit =
  (markets: ProductConstraints['markets'] = 'all', allowUsed = false) =>
  async (): Promise<ProductDecision> => ({ kind: 'allowed', mode: 'new', markets, allowUsed });

type Turn = {
  mode?: 'continue' | 'new';
  markets?: 'keep' | 'all' | readonly Marketplace[];
  position?: number;
  budget?: number;
  used?: 'new' | 'allow' | 'keep';
};
/** Явно заданный выбор подмены на каждую просьбу. Текст здесь не классифицируется. */
export function productClient(...turns: Turn[]): LlmClient {
  return {
    complete: async (request) => {
      const next = request.system === conditionInstruction ? turns.shift() : undefined;
      return {
        kind: 'complete',
        text: JSON.stringify(
          next
            ? { mode: 'new', markets: 'all', position: null, used: 'new', ...next }
            : { mode: 'direct' },
        ),
        usage: { input: 1, output: 1 },
      };
    },
  };
}
