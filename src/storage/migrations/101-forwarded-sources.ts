export const forwardedSources = {
  version: 101,
  name: 'forwarded-sources',
  sql: `
ALTER TABLE messages ADD COLUMN forwarded_sources TEXT
  CHECK(forwarded_sources IS NULL OR
    (json_valid(forwarded_sources) AND json_type(forwarded_sources)='array' AND json_array_length(forwarded_sources)<=101));
`,
} as const;
