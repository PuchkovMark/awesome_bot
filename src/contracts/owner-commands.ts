import type { ChatId } from './identifiers';

const target = { chatId: 'chat', generation: 'positive' } as const;
const change = { ...target, requestId: 'key' } as const;
const selected = { ...change, revision: 'revision' } as const;
const subject = { ...change, userId: 'chat' } as const;
const schemas = {
  prepare_history_clear: change,
  personal_export: change,
  disable_profile: change,
  prepare_personal_deletion: change,
  deletion_status: target,
  report_mention: { ...change, messageId: 'positive' },
  disputed_records: target,
  resolve_dispute: { ...change, messageId: 'positive', decision: 'resolution' },
  update_notice: { requestId: 'key', text: 'notice' },
  grant_admin: subject,
  remove_admin: subject,
  restore_admin_rights: subject,
  prepare_admin_revoke: subject,
  admin_audit: subject,
  missing_admins: {},
  recover_admin: subject,
  retry_recovery: { requestId: 'key', operationId: 'positive' },
  continue_chat: selected,
  prepare_chat_reset: selected,
  owner_request_status: { key: 'key' },
  chat_settings: target,
  chat_setting_help: { ...target, topic: 'topic' },
  set_chat_enabled: { ...change, enabled: 'boolean' },
  set_chat_mode: { ...change, mode: 'mode' },
  set_quiet_hours: { ...change, interval: 'interval' },
  set_greeting: { ...change, enabled: 'boolean' },
  set_invitation: { ...change, enabled: 'boolean' },
  extend_pause: { ...change, minutes: 'positive' },
  disable_initiative: change,
} as const;

const topics = ['mode', 'quiet', 'greeting', 'invitation', 'extend'] as const;
interface FieldTypes {
  resolution: 'keep' | 'erase';
  notice: string;
  chat: ChatId;
  positive: number;
  revision: number;
  key: string;
  boolean: boolean;
  mode: 'silent' | 'normal' | 'active';
  interval: string;
  topic: (typeof topics)[number];
}
type OwnerSchemas = typeof schemas;
export type OwnerCommand = {
  [K in keyof OwnerSchemas]: { readonly operation: K } & {
    readonly [P in keyof OwnerSchemas[K]]: FieldTypes[Extract<
      OwnerSchemas[K][P],
      keyof FieldTypes
    >];
  };
}[keyof OwnerSchemas];
export type OwnerMutation = Extract<OwnerCommand, { requestId: string }>;
export function isOwnerCommand(request: { operation: string }): request is OwnerCommand {
  return Object.hasOwn(schemas, request.operation);
}
function valid(field: keyof FieldTypes, value: unknown) {
  switch (field) {
    case 'resolution':
      return value === 'keep' || value === 'erase';
    case 'notice':
      return (
        typeof value === 'string' &&
        !!value.trim() &&
        !value.includes('\0') &&
        Buffer.byteLength(value) <= 2048
      );
    case 'chat':
      return (
        typeof value === 'string' &&
        /^vk:[1-9]\d{0,15}$/u.test(value) &&
        Number.isSafeInteger(Number(value.slice(3)))
      );
    case 'positive':
    case 'revision':
      return (
        typeof value === 'number' &&
        Number.isSafeInteger(value) &&
        value >= (field === 'positive' ? 1 : 0)
      );
    case 'boolean':
      return typeof value === 'boolean';
    case 'key':
      return typeof value === 'string' && /^[A-Za-z0-9_-]{1,64}$/u.test(value);
    case 'mode':
      return value === 'silent' || value === 'normal' || value === 'active';
    case 'topic':
      return topics.some((t) => t === value);
    case 'interval':
      return (
        typeof value === 'string' &&
        /^(off|(?:[01]\d|2[0-3]):[0-5]\d-(?:[01]\d|2[0-3]):[0-5]\d)$/u.test(value) &&
        (value === 'off' || value.slice(0, 5) !== value.slice(6))
      );
  }
}
export function parseOwnerCommand(input: Record<string, unknown>): OwnerCommand | undefined {
  if (typeof input.operation !== 'string' || !Object.hasOwn(schemas, input.operation)) return;
  const fields = Object.entries(schemas[input.operation as keyof OwnerSchemas]);
  if (
    Object.keys(input).length !== fields.length + 1 ||
    !fields.every(([name, field]) => Object.hasOwn(input, name) && valid(field, input[name]))
  )
    return;
  return input as OwnerCommand;
}
