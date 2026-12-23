import {
  isProductBudget,
  marketList,
  type ProductConstraints,
  type ProductDecision,
} from '../contracts/product-conditions';
import type { ProductSelection } from '../contracts/presentation-image';
import { conditionRequest, productDecision } from '../core/agent-loop/product-conditions';
import { estimateRequestInput } from '../core/context/budget';
import type { LlmRequest, LlmResult } from '../llm/types';
import type { productConditionsStore } from '../storage/product-conditions';
import type { PriorProducts } from '../tools/products';

const unavailable = { kind: 'unavailable' } as const;
function previousConditions(
  selection: ProductSelection,
): (ProductConstraints & { budget?: number }) | undefined {
  const { conditions, marketplace, budget } = selection;
  if (budget !== undefined && !isProductBudget(budget)) return;
  const limit = budget !== undefined ? { budget } : {};
  if (conditions === undefined)
    return { markets: marketplace ? [marketplace] : 'all', allowUsed: false, ...limit };
  if (
    (conditions.markets === 'all' || marketList(conditions.markets)) &&
    typeof conditions.allowUsed === 'boolean'
  )
    return { ...conditions, ...limit };
  return undefined;
}

/** Вызовы в одном сеансе ждут общую попытку. Незавершённая чужая попытка остаётся закрытой. */
export function checkProductConditions(options: {
  store: ReturnType<typeof productConditionsStore>;
  text: string;
  clarification?: string;
  sessionId: string;
  signal: AbortSignal;
  inputLimit: number;
  current: (ids: readonly number[]) => boolean;
  send: (
    request: LlmRequest,
    ids: readonly number[],
    live: () => boolean,
  ) => Promise<LlmResult | undefined>;
}) {
  let pending: Promise<ProductDecision> | undefined;
  let previousId: number | undefined;
  async function check(
    prior: PriorProducts | undefined,
    live: () => boolean,
  ): Promise<ProductDecision> {
    if (!live()) return unavailable;
    const claim = options.store.begin(previousId);
    if (claim.kind === 'pending') return unavailable;
    if (claim.kind !== 'start') return claim;
    const previous = prior?.kind === 'found' ? previousConditions(prior.selection) : undefined;
    const request = conditionRequest(
      options.text,
      options.sessionId,
      options.signal,
      previous,
      options.clarification,
    );
    let value: ProductDecision = unavailable;
    if (!request || estimateRequestInput(request) > options.inputLimit) value = { kind: 'clarify' };
    else if ((prior?.kind !== 'found' || previous) && live()) {
      const result = await options.send(request, prior?.kind === 'found' ? prior.ids : [], live);
      value = productDecision(result, previous);
    }
    return live() && options.store.finish(value, previousId) ? value : unavailable;
  }
  return async (prior?: PriorProducts): Promise<ProductDecision> => {
    const ids = prior?.kind === 'found' ? prior.ids : [];
    const live = () => !options.signal.aborted && options.current(ids);
    if (!live() || (pending && ids[0] !== previousId)) return unavailable;
    previousId = ids[0];
    pending ??= check(prior, live).catch(() => unavailable);
    const result = await pending;
    return live() ? result : unavailable;
  };
}
