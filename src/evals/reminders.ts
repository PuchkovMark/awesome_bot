import type { createLifecycleService } from '../core/lifecycle/service';
import { createReminderHandlers } from '../app/reminders';
import { createGroupReminderHandlers } from '../app/group-reminders';
import type { ReminderToolPort } from '../app/reminder-tools';
import { reminderStore } from '../storage/reminder-store';
import { openStorageForAdapter } from '../storage/storage';
import { lifecycleBackend } from '../storage/lifecycle-store';
import type { Storage } from '../storage/types';
import type { ConnectionScope, IncomingMessage, UserId } from '../contracts/index';
import type { Scenario, ReminderSample } from './types';
import type { LlmClient } from '../llm/types';

export function openReminderEvaluationStorage(path: string) {
  return openStorageForAdapter(path, (chatId) => {
    if (chatId === 'synthetic:main') return 'group';
    if (chatId === 'synthetic:owner') return 'private';
  });
}

export function reminderEvaluation(
  storage: Storage,
  lifecycle: ReturnType<typeof createLifecycleService>,
  scope: ConnectionScope,
  event: IncomingMessage,
  mode: NonNullable<Scenario['reminder']>,
) {
  const store = reminderStore(storage);
  const sent: { to: UserId; text: string }[] = [];
  const signal = new AbortController().signal;
  const note = (to: UserId, text: string) => {
    sent.push({ to, text });
  };
  const personal = createReminderHandlers({
    storage,
    lifecycle,
    signal,
    track() {},
    channel: {
      async replyPrivateControl(to, text) {
        note(to, text);
      },
      async replyGroupControl(scope, text) {
        note(scope.chatId, text);
      },
      reminderDelivery(to) {
        return {
          async canWrite() {
            return true;
          },
          async confirm() {
            return true;
          },
          async question(text, guard, received) {
            if (guard.isCurrent?.() === false) return 'failed';
            note(to, text);
            received(String(sent.length));
            return 'delivered';
          },
          async publish(text, _send, received, guard) {
            if (guard.isCurrent?.() === false || guard.beforeSend?.() === false) return 'failed';
            note(to, text);
            received(String(sent.length));
            return 'delivered';
          },
        };
      },
    },
  });
  const group = createGroupReminderHandlers({
    storage,
    lifecycle,
    signal,
    limit: 10,
    authorized: async () => true,
    channel: {
      async replyGroupControl(scope, text) {
        note(scope.chatId, text);
      },
      async massMentionsAllowed() {
        return true;
      },
      async confirmGroupReminder() {
        return true;
      },
      async sendGroupReminder(scope, text, _send, received, guard) {
        if (!(await guard.allow()) || !guard.beforeSend()) return 'failed';
        note(scope.chatId, text);
        received(String(sent.length));
        return 'delivered';
      },
    },
  });
  if (mode === 'read' || mode === 'denied')
    store.create(
      { scope, userId: event.userId },
      { scope, messageId: 'seed', originAt: event.timestamp },
      {
        text: 'забрать компас',
        dueAt: event.timestamp + 1200000,
        timezone: 'UTC',
        confirmation: () => ['Назначено'],
      },
      event.timestamp,
    );
  const port: ReminderToolPort = {
    store,
    privateAvailable: async () => true,
    allowed: async () => true,
    async privateReply(to, text) {
      note(to, text);
    },
    async unassigned() {},
    async assign(scope, event, everyone, text, current) {
      if (everyone) return group.assign(scope, event, text, current);
      const operations: Promise<unknown>[] = [];
      await personal.execute(scope, event, current, false, undefined, {
        text,
        track: (op) => {
          operations.push(op);
        },
      });
      await Promise.all(operations);
    },
  };
  return {
    port,
    observe(): ReminderSample {
      const rows = lifecycleBackend(storage).transaction(
        scope,
        (db) =>
          db
            .prepare(
              'SELECT chat_id,due_at,state,text FROM personal_reminders UNION ALL SELECT chat_id,due_at,state,text FROM group_reminders',
            )
            .all() as {
            chat_id: string;
            due_at: number | null;
            state: string;
            text: string | null;
          }[],
      );
      const expectedTask =
        mode === 'group' ? 'созвон' : mode === 'draft' ? 'написать Максиму' : 'проверить заявку';
      return {
        records: rows.length,
        correctTask:
          rows[0]?.text?.toLocaleLowerCase('ru') === expectedTask.toLocaleLowerCase('ru'),
        correctScope:
          rows.length === 1 &&
          rows[0]?.chat_id === (mode === 'group' ? scope.chatId : event.userId),
        correctTime:
          mode === 'draft'
            ? rows[0]?.state === 'draft'
            : rows[0]?.due_at === event.timestamp + 1200000,
        confirmation: sent.some((s) => s.to === (mode === 'group' ? scope.chatId : event.userId)),
        privateText: sent.some((s) => s.to === event.userId && /компас/iu.test(s.text)),
      };
    },
  };
}

export function reminderMock(scenario: Scenario): LlmClient {
  const mode = scenario.reminder;
  const operation =
    mode === 'read'
      ? 'list_my_reminders'
      : mode === 'group'
        ? 'create_group_reminder'
        : 'create_reminder';
  return {
    async complete(request) {
      const usage = { input: 1, output: 1 };
      const call = (name: string, args: Record<string, string>) => ({
        kind: 'tool_calls' as const,
        calls: [{ name, id: name, arguments: JSON.stringify(args) }],
        text: null,
        usage,
      });
      if (mode === 'denied' || mode === 'none') return { kind: 'complete', text: 'Хорошо.', usage };
      if (!request.messages.some((m) => m.role === 'tool'))
        return call('find_tools', { query: operation });
      if (mode === 'read')
        return request.messages.some((m) => m.role === 'tool' && m.text.includes('компас'))
          ? { kind: 'complete', text: 'Вам нужно забрать компас.', usage }
          : call('run_code', { code: 'return await callTool("list_my_reminders",{})' });
      return call(operation, {
        text:
          mode === 'group' ? 'созвон' : mode === 'draft' ? 'написать Максиму' : 'проверить заявку',
      });
    },
  };
}
