export const memeScenes = {
  version: 119,
  name: 'meme-scenes',
  sql: `
ALTER TABLE web_photo_publications ADD COLUMN meme_scene TEXT;
CREATE INDEX delivered_meme_scenes ON web_photo_publications(job_id)
  WHERE receipt IS NOT NULL AND meme_scene IS NOT NULL;
`,
} as const;
