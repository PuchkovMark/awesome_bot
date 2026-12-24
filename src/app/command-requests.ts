import type { ConnectionScope } from '../contracts/index';
import type { LlmClient } from '../llm/types';
import type { QueueHandlerInput, QueueCompletion } from '../core/chat-queue/types';
import type { LlmAdmission } from '../core/llm-admission';
import type { createAuthorizationService } from '../core/authorization/service';
import { createJobModelAttempts } from '../core/chat-queue/delegated-attempts';
import { commandRequest, commandChoice } from '../core/agent-loop/command-choice';
import { estimateRequestInput } from '../core/context/budget';
import { createAttemptSummary } from '../core/agent-loop/summary';
import { chatControlStore } from '../storage/chat-control-store';
import { participantRegistryStore } from '../storage/participant-registry';
import type { Storage } from '../storage/types';
import { commandCatalog } from './command-catalog';
import { commandHelp } from './command-help';

export function commandRequests(options: {
  storage: Storage;
  authorization: Awaited<ReturnType<typeof createAuthorizationService>>;
  client: LlmClient;
  sessionId: (scope: ConnectionScope) => string;
  admission: LlmAdmission;
  inputLimit: number;
}) {
  const { storage, authorization } = options;
  const controls = chatControlStore(storage);
  const members = participantRegistryStore(storage);
  return async (work: QueueHandlerInput): Promise<QueueCompletion | null> => {
    const { scope, route, messageId } = work;
    if (
      !route ||
      route.kind === 'initiative' ||
      route.voiceCommand ||
      work.longTurn !== undefined ||
      work.followupQuestionId ||
      work.authorCheck ||
      work.authorReserve
    )
      return null;
    const source = await storage.contextMessages.get(scope, messageId);
    if (
      !source ||
      source.role !== 'user' ||
      source.forwardedIds?.length ||
      source.senderBot === true
    )
      return null;
    const text = (work.voiceTranscript ?? source.text).trim();
    if (
      !text ||
      text.startsWith('/') ||
      text.length > 3000 ||
      /(?:^|\s)[0-9a-f]{24,}(?:\s|$)/iu.test(text)
    )
      return null;
    const visible = () =>
      controls.read(scope).enabled &&
      controls.read(scope).mode === route.mode &&
      members.sourcesVisible(scope, [messageId]);
    const current = () => !work.signal.aborted && work.isCurrent() && visible();
    if (!current()) return { outcome: 'interrupted' };
    const actor = authorization.context({ scope, userId: source.userId });
    const role = await authorization.role(actor);
    if (!role.allowed || !current()) return null;
    const available = commandCatalog(role.value, route.isGroupChat);
    const request = commandRequest(text, available, options.sessionId(scope), work.signal);
    if (estimateRequestInput(request) > options.inputLimit) return null;
    const attempts = createJobModelAttempts(work, current, options.admission, undefined, true);
    const outcome = await attempts.helper(
      options.client,
      request,
      [messageId],
      0,
      current,
      { executor: 'main', step: 0 },
      undefined,
      'mode',
    );
    if (!current()) return { outcome: 'interrupted' };
    if (outcome?.kind !== 'complete') return null;
    const command = commandChoice(outcome.text, text, available);
    if (!command) return null;
    const allowed = async () => {
      const now = await authorization.role(actor);
      return (
        now.allowed &&
        now.value === role.value &&
        (await authorization.check(actor, 'commands.read')).allowed &&
        visible()
      );
    };
    if (!(await allowed())) return { outcome: 'interrupted' };
    function reply(body: string): QueueCompletion {
      return {
        outcome: 'completed',
        toolResultsCurrent: visible,
        verifyToolSources: allowed,
        toolSourceIds: [messageId],
        result: { kind: 'complete', text: body, summary: createAttemptSummary().snapshot(0) },
      };
    }
    if (command.action === 'help') {
      return reply(
        commandHelp(
          role.value,
          route.isGroupChat ? scope : undefined,
          true,
          route.mode,
          source.userId,
          command.argument ? '/помощь ' + command.argument : '/помощь',
        ),
      );
    }
    return null;
  };
}
