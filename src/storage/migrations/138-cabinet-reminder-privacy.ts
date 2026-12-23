export const cabinetReminderPrivacy = {
  version: 138,
  name: 'cabinet-reminder-privacy',
  sql: ['insert','update','delete'].map(event => {
    const row = event === 'delete' ? 'OLD' : 'NEW';
    return `
DROP TRIGGER cabinet_activity_group_reminders_${event};
CREATE TRIGGER cabinet_activity_group_reminders_${event} AFTER ${event} ON group_reminders
WHEN ${row}.personal_reply IS NULL AND ${row}.state!='draft' BEGIN
 UPDATE cabinet_control_versions SET activity=activity+1 WHERE chat_id=${row}.chat_id AND generation=${row}.generation;
END;
`;
  }).join(''),
} as const;
