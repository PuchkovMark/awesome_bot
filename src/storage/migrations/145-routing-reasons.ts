export const routingReasons = {
  version: 145,
  name: 'routing-reasons',
  sql: `
ALTER TABLE routing_diagnostics ADD COLUMN restriction TEXT CHECK(
  restriction IS NULL OR (reason='restricted' AND restriction IN
    ('silent','reply_other','reply_unknown','mention_flood','forbidden','invalid_input')));
`,
} as const;
