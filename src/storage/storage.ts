import { registerParticipantRecheck } from './participant-recheck';
import { registerDocumentBackend } from './document-workspace';
import { registerCabinetParticipants } from './cabinet-participants';
import { registerCabinetResets } from './cabinet-resets';
import { registerVkPrivateBridge } from './vk-private-bridge';
import { registerOwnerCommands } from './owner-command-store';
import { isVkGroupChatId, vkChatKind } from '../channels/vk/normalize';
import { vkMessageLength } from '../channels/vk/outbound-text';
import { legacyQuestionnaire } from '../core/questionnaires/legacy-template';
import { createQuestionnaireStore, registerQuestionnaires } from './questionnaire-store';
import { createChatPassportStore, registerChatPassport } from './chat-passport-store';
import { createProfileCommandStore, registerProfileCommands } from './profile-command-store';
import { createGreetingStore, registerGreetings } from './greeting-store';
import { createGroupReplyGateStore, registerGroupReplyGate } from './group-reply-gate-store';
import { createProfileFactStore, registerProfileInference } from './profile-fact-store';
import { createProfileUpdateStore, registerProfileUpdates } from './profile-update-store';
import {
  createAddressPreferenceStore,
  registerAddressPreferences,
} from './address-preference-store';
import { createPersonalDataStore, registerPersonalData } from './personal-data-store';
import { createTokenBudgetStore, registerTokenBudgets } from './token-budget-store';
import {
  createChatRequestMetricsStore,
  registerChatRequestMetrics,
} from './chat-request-metrics-store';
import { createHistoryClearStore, registerHistoryClear } from './history-retention-store';
import { requireInput, object } from './validation';
import { createTraceBackend, registerTraces } from './trace-store';
import { createNoticeBackend, registerNotices } from './notice-store';
import { createQueueBackend } from './queue-store';
import { registerQueue } from './queue-registry';
import { safeError } from './errors';
import { createVersionBackend } from './version-store';
import { registerVersions } from './version-registry';
import { versionLimits } from './version-limits';
import type { VersionLimits } from '../contracts/versioning';
import { createLifecycleBackend, registerLifecycle } from './lifecycle-store';
import type { ChatId } from '../contracts/index';
import type { ChatKind } from './connection-scope';
import { createIntroductionStore, registerIntroductionStore } from './chat-introduction-store';
import { createAdminRecoveryStore, registerAdminRecovery } from './admin-recovery-store';
import { createChatControlStore, registerChatControl } from './chat-control-store';
import { createReminderStore, registerReminders } from './reminder-store';
import { createParticipantRegistry, registerParticipantRegistry } from './participant-registry';
import { createScopedStorage } from './scoped-storage';
import { openConnection } from './connection';
import { migrate } from './migrate';
import type { Storage } from './types';

type StorageOptions = {
  readonly versioning?: VersionLimits;
  readonly messageRetentionDays?: number;
};

export function openStorage(path: string, options: StorageOptions = {}): Promise<Storage> {
  return openStorageForAdapter(path, vkChatKind, options);
}

export async function openStorageForAdapter(
  path: string,
  classify: (chatId: ChatId) => ChatKind | undefined,
  options: StorageOptions = {},
): Promise<Storage> {
  let limits: VersionLimits;
  try {
    object(options, ['versioning', 'messageRetentionDays']);
    const snapshot = { ...options };
    limits = versionLimits(snapshot.versioning as VersionLimits | undefined);
    requireInput(
      snapshot.messageRetentionDays === undefined ||
        (Number.isSafeInteger(snapshot.messageRetentionDays) &&
          snapshot.messageRetentionDays > 0 &&
          Number.isSafeInteger(snapshot.messageRetentionDays * 86_400_000)),
    );
  } catch (error) {
    throw safeError(error, 'invalid_input');
  }
  const connection = await openConnection(path, migrate);
  try {
    // Встроенная функция SQLite lower() меняет регистр только латиницы ASCII.
    connection.run((db) =>
      db.function('search_fold', { deterministic: true }, (text) =>
        typeof text === 'string' ? text.normalize('NFC').toLowerCase() : null,
      ),
    );
    const backend = createLifecycleBackend(connection, classify);
    const versions = createVersionBackend(connection, backend, limits);
    const traces = createTraceBackend(backend);
    const queue = createQueueBackend(connection, backend, traces, options.messageRetentionDays);
    const profileFacts = createProfileFactStore(backend);
    const profileCommands = createProfileCommandStore(
      connection,
      backend,
      profileFacts.writePrivateFact,
    );
    const passport = createChatPassportStore(connection, backend);
    const questionnaires = createQuestionnaireStore(connection, backend, {
      builtIn: legacyQuestionnaire,
      supports: isVkGroupChatId,
      maxBytes: vkMessageLength.value,
    });
    const storage: Storage = {
      ...createScopedStorage(
        connection,
        backend,
        versions,
        queue,
        profileFacts,
        profileCommands.edit,
        passport.apply,
        questionnaires.replace,
      ),
      traces: {
        async get(scope, id) {
          return traces.get(scope, id);
        },
        async last(scope) {
          return traces.get(scope);
        },
      },
      async close() {
        connection.close();
      },
    };
    const privacy = createPersonalDataStore(connection, backend);
    registerPersonalData(storage, privacy);
    registerOwnerCommands(storage, connection);
    registerCabinetResets(storage, connection);
    registerCabinetParticipants(storage, connection);
    registerParticipantRecheck(storage, connection);
    registerDocumentBackend(storage, connection);
    registerVkPrivateBridge(storage, connection);
    registerProfileInference(storage, profileFacts);
    registerProfileUpdates(storage, createProfileUpdateStore(connection, backend));
    registerProfileCommands(storage, profileCommands);
    registerChatPassport(storage, passport);
    registerQuestionnaires(storage, questionnaires);
    registerAddressPreferences(storage, createAddressPreferenceStore(privacy));
    registerParticipantRegistry(storage, createParticipantRegistry(connection, backend));
    registerReminders(storage, createReminderStore(connection, backend));
    registerHistoryClear(storage, createHistoryClearStore(connection, backend));
    registerIntroductionStore(storage, createIntroductionStore(connection, backend));
    registerAdminRecovery(storage, createAdminRecoveryStore(connection, backend));
    registerGreetings(storage, createGreetingStore(connection, backend, versions));
    registerGroupReplyGate(storage, createGroupReplyGateStore(connection, backend));
    registerChatControl(storage, createChatControlStore(backend));
    registerTraces(storage, traces);
    registerTokenBudgets(storage, createTokenBudgetStore(connection, backend));
    registerChatRequestMetrics(
      storage,
      createChatRequestMetricsStore(backend.transaction, connection),
    );
    registerNotices(storage, createNoticeBackend(connection, backend));
    registerQueue(storage, queue);
    registerLifecycle(storage, backend);
    registerVersions(storage, versions);
    return storage;
  } catch (error) {
    connection.close();
    throw error;
  }
}
