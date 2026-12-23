export const cabinetOperationResults = {
  version: 137,
  name: 'cabinet-operation-results',
  sql: `
ALTER TABLE cabinet_control_requests ADD COLUMN result_kind TEXT CHECK(result_kind IN ('reminder','poll','restriction'));
ALTER TABLE cabinet_control_requests ADD COLUMN result_id TEXT;
`,
} as const;
