import type { ConnectionScope } from '../contracts/index';
import type { LlmClient } from '../llm/types';
import type { createAuthorizationService } from '../core/authorization/service';
import { scheduleLlmCall, type LlmAdmission } from '../core/llm-admission';
import { measureModelCall } from '../core/model-measurement';
import { estimateRequestInput } from '../core/context/budget';
import { commandChoice, commandRequest } from '../core/agent-loop/command-choice';
import { chatControlStore } from '../storage/chat-control-store';
import { tokenBudgetStore } from '../storage/token-budget-store';
import { commandRequestStore } from '../storage/command-request-store';
import { participantRegistryStore } from '../storage/participant-registry';
import type { Storage } from '../storage/types';
import { commandCatalog } from './command-catalog';
import type { CommandDispatch } from './command-dispatch';

// Молчаливый режим не допускает обычный ответ, историю, голос или инструменты модели.
export function silentCommands(options: {
  storage: Storage;
  authorization: Awaited<ReturnType<typeof createAuthorizationService>>;
  client: LlmClient;
  signal: AbortSignal;
  admission: LlmAdmission;
  sessionId: (scope: ConnectionScope) => string;
  modelContextTokens: number;
  dispatch: (call: CommandDispatch) => Promise<boolean>;
}) {
  const { storage, authorization, signal } = options;
  const controls = chatControlStore(storage);
  const budget = tokenBudgetStore(storage);
  const registry = participantRegistryStore(storage);
  const requests = commandRequestStore(storage);
  return async (scope: ConnectionScope, id: number, active: () => boolean) => {
    const current = () =>
      !signal.aborted &&
      active() &&
      controls.read(scope).enabled &&
      controls.read(scope).mode === 'silent' &&
      registry.sourcesVisible(scope, [id]);
    if (!current()) return;
    const source = await storage.contextMessages.get(scope, id);
    if (
      !source ||
      source.role !== 'user' ||
      source.senderBot !== false ||
      source.attachmentCount ||
      source.forwardedSources?.length ||
      source.forwardedIds?.length ||
      source.text.length > 1000 ||
      /[0-9a-f]{12,}/iu.test(source.text)
    )
      return;
    const actor = authorization.context({ scope, userId: source.userId });
    const authorized = await authorization.role(actor);
    if (!authorized.allowed || authorized.value === 'member' || !current()) return;
    const actions = commandCatalog(authorized.value, true).filter(
      (o) => o.minimumRole === 'admin' && o.syntax && o.argument !== 'person',
    );
    const request = commandRequest(source.text, actions, options.sessionId(scope), signal);
    const input = estimateRequestInput(request);
    if (input + request.maxOutputTokens > options.modelContextTokens) return;
    const key = 'silent-command:' + id;
    const admitted = await scheduleLlmCall(options.admission, { signal, current }, (send) => {
      if (
        !current() ||
        !budget.reserve(
          scope,
          true,
          { key, purpose: 'direct', input, output: request.maxOutputTokens },
          Date.now(),
        )
      )
        return null;
      const meter = budget.meter(scope, key);
      return send(
        () => measureModelCall(meter, options.client, request, undefined, { current }),
        meter.cancelBeforeSend,
      );
    });
    if (admitted.kind !== 'ready' || !admitted.value) return;
    const response = await admitted.value;
    if ('usage' in response) budget.reconcile(scope, key, response.usage);
    if (!current() || response.kind !== 'complete') return;
    const proposal = commandChoice(response.text, source.text, actions);
    const operation = actions.find((item) => item.action === proposal?.action);
    if (!operation?.syntax || !proposal || (operation.argument && !proposal.argument)) return;
    if (!requests.open(scope, id, source.userId, operation.action)) return;
    await options.dispatch({
      scope,
      actor,
      source,
      group: true,
      syntax: operation.syntax + (proposal.argument ? ' ' + proposal.argument : ''),
      current: () => !signal.aborted && active() && registry.sourcesVisible(scope, [id]),
    });
  };
}
