export const choiceObservation = {
  version: 102,
  name: 'choice-observation',
  sql: `
ALTER TABLE routing_diagnostics ADD COLUMN choice TEXT CHECK(
  choice IS NULL OR choice IN ('form','expired','competing','undisclosed','candidate','unmatched','restricted')
);
`,
} as const;
