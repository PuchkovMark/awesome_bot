export const privateTurnDeadline = {
  version: 100, name: 'private-turn-deadline',
  sql: `
ALTER TABLE vk_private_links ADD COLUMN stalled INTEGER NOT NULL DEFAULT 0 CHECK(stalled IN (0,1));
ALTER TABLE vk_private_routes ADD COLUMN accepted_at INTEGER;
ALTER TABLE vk_private_routes ADD COLUMN issued INTEGER NOT NULL DEFAULT 0 CHECK(issued IN (0,1));
ALTER TABLE vk_private_routes ADD COLUMN timed_out INTEGER;
ALTER TABLE vk_private_routes ADD COLUMN parts INTEGER;
-- В старой очереди неизвестно, выдавался ли ход. Не обещаем, что он не начинался.
UPDATE vk_private_routes SET accepted_at=unixepoch()*1000,issued=1 WHERE state='pending';
`,
};
