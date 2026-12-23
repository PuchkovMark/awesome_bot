import { statfsSync } from 'node:fs';
import type { Database } from 'better-sqlite3';
import { memberProfile } from './member-profile';
import type { Drawing, DrawingQuery, DrawingPage } from '../contracts/drawing-archive';
import type { ConnectionScope, UserId } from '../contracts/index';
import type { PresentationImage } from '../contracts/presentation-image';
import { isQuestionnaireMember } from './questionnaire-input';
import { historyBounds, historySourcesVisible } from './history-retention-store';
import { drawingArchiveDisclosure } from '../core/chat-onboarding/introduction-text';

export const drawingLifetime = 30 * 86400000;
function disclosure(db: Database, scope: ConnectionScope) {
  return db
    .prepare(
      `SELECT min(p.delivered_at) FROM disclosure_publications p
   JOIN disclosure_versions d USING(version)
   WHERE p.chat_id=? AND p.generation=? AND p.state='delivered' AND p.receipt IS NOT NULL
   AND p.kind IN ('introduction','update') AND instr(p.text,?)>0
   AND instr(d.details_text,?)>0 AND d.required_version=(SELECT required_version FROM disclosure_versions ORDER BY version DESC LIMIT 1)`,
    )
    .pluck()
    .get(scope.chatId, scope.generation, drawingArchiveDisclosure, drawingArchiveDisclosure) as
    number | null;
}

function fits(db: Database, bytes: number) {
  if (db.memory) return true;
  const { bavail, bsize } = statfsSync(db.name);
  return bavail * bsize >= bytes * 2 + 16 * 1024 * 1024;
}

// Вызывается после фиксации рабочего результата, отдельной транзакцией без повторной генерации.
export function storeDrawing(
  db: Database,
  scope: ConnectionScope,
  job: number,
  photo: PresentationImage,
  edit: boolean,
  now: number,
  space: typeof fits = fits,
) {
  const disclosed = disclosure(db, scope);
  if (disclosed === null || disclosed >= now) return false;
  const { chatId, generation } = scope;
  const bytes = Buffer.from(photo.base64, 'base64');
  if (
    !bytes.length ||
    bytes.length > 2097152 ||
    bytes.toString('base64') !== photo.base64 ||
    (photo.mediaType !== 'image/jpeg' && photo.mediaType !== 'image/png')
  )
    return false;
  const source = db
    .prepare(
      `SELECT q.message_id AS id,r.material_id AS material,a.user_id AS user
 FROM image_generation_requests r JOIN queue_jobs q ON q.id=r.job_id
 JOIN image_generation_attempts a ON a.job_id=r.job_id
 JOIN messages m ON m.id=q.message_id AND m.chat_id=q.chat_id AND m.user_id=a.user_id
 JOIN chat_connections c ON c.chat_id=q.chat_id AND c.generation=q.generation
 JOIN chats s ON s.chat_id=c.chat_id
 WHERE q.id=? AND q.chat_id=? AND q.generation=? AND q.state='running' AND r.standalone=1
 AND c.state='active' AND s.enabled=1 AND m.role='user' AND m.sender_bot=0 AND m.timestamp>?
 AND a.chat_id=q.chat_id AND a.generation=q.generation AND a.ordinal=0 AND a.state='ready'
 AND a.photo IS NOT NULL AND json_extract(a.photo,'$.base64')=?
 AND NOT EXISTS(SELECT 1 FROM personal_deletions d WHERE d.chat_id=c.chat_id AND d.generation=c.generation
 AND d.user_id=a.user_id AND d.confirmed_at IS NOT NULL)`,
    )
    .get(job, chatId, generation, disclosed, photo.base64) as
    { id: number; material: number; user: UserId } | undefined;
  if (
    !source ||
    !historySourcesVisible(db, chatId, [...new Set([source.id, source.material])], now)
  )
    return false;
  if (chatId !== source.user)
    db.prepare(`INSERT OR IGNORE INTO member_events VALUES(?,?,?,?,'work:'||?,?,'unknown',1)`).run(
      chatId,
      generation,
      source.user,
      now,
      source.id,
      edit ? 'edit' : 'drawing',
    );
  if (!space(db, bytes.length)) {
    db.prepare('INSERT OR IGNORE INTO drawing_archive_gaps VALUES (?,?,?)').run(
      chatId,
      generation,
      now,
    );
    return false;
  }
  db.prepare(
    `INSERT INTO drawing_archive(chat_id,generation,request_id,material_id,user_id,created_at,expires_at,kind,delivery,media_type,photo)
 VALUES(?,?,?,?,?,?,?,?,'unknown',?,?) ON CONFLICT(chat_id,generation,request_id) DO NOTHING`,
  ).run(
    chatId,
    generation,
    source.id,
    source.material,
    source.user,
    now,
    now + drawingLifetime,
    edit ? 'edit' : 'drawing',
    photo.mediaType,
    bytes,
  );
  return true;
}

export function confirmDrawing(
  db: Database,
  scope: ConnectionScope,
  source: number,
  answer: string,
  now: number,
) {
  const { chatId, generation } = scope;
  db.prepare(
    `UPDATE member_events SET outcome='delivered' WHERE chat_id=? AND generation=? AND origin='work:'||?
    AND outcome<>'delivered' AND EXISTS(SELECT 1 FROM messages WHERE chat_id=? AND platform_message_id=?
    AND role='assistant' AND attachment_count>0)`,
  ).run(chatId, generation, source, chatId, answer);
  const row = db
    .prepare(
      `SELECT a.id,m.id AS answer FROM drawing_archive a JOIN messages m ON m.chat_id=a.chat_id
   WHERE a.chat_id=? AND a.generation=? AND a.request_id=? AND a.expires_at>? AND a.delivery<>'delivered'
   AND m.platform_message_id=? AND m.role='assistant' AND m.attachment_count>0`,
    )
    .get(chatId, generation, source, now, answer) as { id: number; answer: number } | undefined;
  if (!row) return;
  db.prepare('INSERT OR IGNORE INTO drawing_publications VALUES(?,?,?,?,1,1)').run(
    row.id,
    chatId,
    generation,
    row.answer,
  );
  db.prepare("UPDATE drawing_archive SET delivery='delivered' WHERE id=?").run(row.id);
}

export function failDrawing(db: Database, scope: ConnectionScope, source: number) {
  db.prepare(
    "UPDATE member_events SET outcome='failed' WHERE chat_id=? AND generation=? AND origin='work:'||? AND outcome='unknown'",
  ).run(scope.chatId, scope.generation, source);
  db.prepare(
    "UPDATE drawing_archive SET delivery='failed' WHERE chat_id=? AND generation=? AND request_id=? AND delivery='unknown'",
  ).run(scope.chatId, scope.generation, source);
}

export function visibleDrawings(
  db: Database,
  scope: ConnectionScope,
  q: DrawingQuery,
  now: number,
): DrawingPage | undefined {
  if (scope.chatId !== q.actor && !isQuestionnaireMember(db, scope, q.actor)) return;
  return archivePage(db, scope, q, now);
}

function archivePage(db: Database, scope: ConnectionScope, q: DrawingQuery, now: number) {
  const { chatId, generation } = scope;
  const start = disclosure(db, scope);
  if (
    start === null ||
    !db
      .prepare(
        `SELECT 1 FROM chat_connections c JOIN chats s USING(chat_id)
 WHERE c.chat_id=? AND c.generation=? AND c.state='active' AND s.enabled=1
`,
      )
      .get(chatId, generation)
  )
    return;
  const bounds = historyBounds(db, chatId, now);
  const since = Math.max(start, now - drawingLifetime, bounds.expiredThrough);
  const rows = db
    .prepare(
      `SELECT a.id,a.request_id AS source,a.material_id AS material,a.user_id AS author,
   a.created_at AS created,a.kind,a.delivery,m.author_name AS name,
   CASE WHEN @description=1 THEN (SELECT z.text FROM drawing_publications j JOIN context_visible_messages z ON z.id=j.answer_id
    WHERE j.drawing_id=a.id AND j.original=1 AND z.chat_id=@chatId) END AS caption
 FROM drawing_archive a
 JOIN context_visible_messages m ON m.chat_id=a.chat_id AND m.id=a.request_id AND m.user_id=a.user_id
 JOIN context_visible_messages f ON f.chat_id=a.chat_id AND f.id=a.material_id
 WHERE a.chat_id=@chatId AND a.generation=@generation AND a.expires_at>@now
 AND a.created_at BETWEEN @from AND @through AND a.created_at>@since
 AND m.id>@cleared AND f.id>@cleared AND m.timestamp>@expired AND f.timestamp>@expired
 AND (@author IS NULL OR a.user_id=@author)
 AND (@reply IS NULL OR EXISTS(SELECT 1 FROM drawing_publications j JOIN context_visible_messages z ON z.id=j.answer_id
       WHERE j.drawing_id=a.id AND j.answer_id=@reply AND z.chat_id=@chatId))
 AND ((@privateOnly=0 AND a.delivery='delivered') OR (@privateOnly=1 AND a.chat_id=@actor AND a.delivery<>'delivered' AND a.user_id=@actor))
 AND ((a.chat_id=@actor AND a.user_id=@actor) OR (a.chat_id<>@actor AND EXISTS(SELECT 1 FROM chat_participants p WHERE p.chat_id=@chatId AND p.user_id=a.user_id AND p.status='present')))
 AND NOT EXISTS(SELECT 1 FROM participant_departures d WHERE d.chat_id=a.chat_id AND d.generation=a.generation
 AND d.user_id=a.user_id AND (d.returned_at IS NULL OR d.needs_verification=1 OR d.purged_at>=a.created_at))
 AND NOT EXISTS(SELECT 1 FROM personal_deletions d WHERE d.chat_id=a.chat_id AND d.generation=a.generation AND d.user_id=a.user_id AND d.confirmed_at IS NOT NULL)
 ORDER BY a.created_at DESC,a.id DESC`,
    )
    .all({
      chatId,
      generation,
      now,
      since,
      from: q.from,
      through: Math.min(q.through, now),
      actor: q.actor,
      privateOnly: Number(!!q.privateOnly),
      description: Number(!!q.description),
      author: q.author ?? null,
      reply: q.reply ?? null,
      expired: bounds.expiredThrough,
      cleared: bounds.clearedThrough,
    }) as (Drawing & { caption: string | null })[];
  const normalize = (text: string) =>
    text.normalize('NFKC').toLocaleLowerCase('ru-RU').replaceAll('ё', 'е').trim();
  const needle = q.description && normalize(q.description);
  const matched = needle
    ? rows.filter((row) => row.caption && normalize(row.caption).includes(needle))
    : rows;
  const previewOnly = !!needle && !matched.length && !!rows.length;
  // Сырой текст доступной подписи не покидает хранилище.
  const available = (previewOnly ? rows : matched).map(
    ({ id, author, created, kind, delivery, source, material, name }) => ({
      id,
      author,
      created,
      kind,
      delivery,
      source,
      material,
      name,
    }),
  );
  const gap = db
    .prepare(
      'SELECT 1 FROM drawing_archive_gaps WHERE chat_id=? AND generation=? AND created_at BETWEEN ? AND ? AND created_at>? LIMIT 1',
    )
    .get(chatId, generation, q.from, q.through, since);
  return { rows: available, partial: q.from <= since || !!gap, previewOnly };
}

export function drawingPhotos(
  db: Database,
  scope: ConnectionScope,
  q: DrawingQuery,
  ids: readonly number[],
  now: number,
) {
  if (!ids.length || ids.length > 3 || new Set(ids).size !== ids.length) return;
  const page = visibleDrawings(db, scope, q, now);
  if (!page || ids.some((id) => !page.rows.some((row) => row.id === id))) return;
  const get = db.prepare(
    'SELECT photo,media_type AS mediaType FROM drawing_archive WHERE id=? AND chat_id=? AND generation=? AND expires_at>?',
  );
  const photos: PresentationImage[] = [];
  for (const id of ids) {
    const row = get.get(id, scope.chatId, scope.generation, now) as
      { photo: Buffer; mediaType: PresentationImage['mediaType'] } | undefined;
    if (!row) return;
    photos.push({ mediaType: row.mediaType, base64: row.photo.toString('base64') });
  }
  return photos;
}

export function recordDrawingRepeat(
  db: Database,
  scope: ConnectionScope,
  ids: readonly number[],
  answer: string,
  now: number,
) {
  const remember =
    db.prepare(`INSERT OR IGNORE INTO drawing_publications(drawing_id,chat_id,generation,answer_id,original,position)
  SELECT a.id,a.chat_id,a.generation,m.id,0,? FROM drawing_archive a JOIN messages m ON m.chat_id=a.chat_id
  WHERE a.id=? AND a.chat_id=? AND a.generation=? AND a.expires_at>? AND m.platform_message_id=? AND m.role='assistant' AND m.attachment_count>0`);
  for (const [i, id] of ids.entries())
    remember.run(i + 1, id, scope.chatId, scope.generation, now, answer);
}

// Только после проверки режима и полномочий на беседу. Исключение владельца не попадает в инструменты.
export function memberGallery(
  db: Database,
  scope: ConnectionScope,
  actor: UserId,
  user: UserId,
  owner: boolean,
  from: number,
  through: number,
  now: number,
  offset = 0,
) {
  const profile = memberProfile(db, scope, actor, user, owner, now);
  if (!profile) return null;
  const { since } = profile;
  const page =
    since === null
      ? undefined
      : archivePage(
          db,
          scope,
          { actor, author: user, from: Math.max(from, since + 1), through },
          now,
        );
  const rows = page?.rows ?? [];
  const { count, edits } = db
    .prepare(
      `SELECT count(*) AS count,count(*) FILTER(WHERE operation='edit') AS edits
 FROM member_events WHERE chat_id=? AND generation=? AND user_id=? AND operation IN ('drawing','edit')
 AND outcome='delivered' AND at BETWEEN ? AND ?`,
    )
    .get(scope.chatId, scope.generation, user, from, through) as { count: number; edits: number };
  const start = db.prepare('SELECT at FROM member_events_start').pluck().get() as number;
  return {
    count,
    edits,
    partial: from < start,
    available: page ? rows.length : null,
    items: rows
      .slice(offset, offset + 12)
      .map(({ id, created, kind }) => ({ id, created, kind, expires: created + drawingLifetime })),
    next: offset + 12 < rows.length ? offset + 12 : null,
  };
}

export function memberImage(
  db: Database,
  scope: ConnectionScope,
  actor: UserId,
  user: UserId,
  owner: boolean,
  from: number,
  through: number,
  now: number,
  key: string,
) {
  const profile = memberProfile(db, scope, actor, user, owner, now);
  if (!profile || profile.since === null) return;
  if (key.startsWith('profile-')) {
    if (!profile.picture || key !== 'profile-' + profile.picture) return;
    const bytes = db
      .prepare(
        'SELECT image FROM questionnaire_pictures WHERE chat_id=? AND generation=? AND user_id=? AND revision=?',
      )
      .pluck()
      .get(scope.chatId, scope.generation, user, profile.picture);
    if (Buffer.isBuffer(bytes)) return { bytes, mediaType: 'image/jpeg' as const };
    return;
  }
  const id = Number(key.slice('drawing-'.length));
  const page = archivePage(
    db,
    scope,
    { actor, author: user, from: Math.max(from, profile.since + 1), through },
    now,
  );
  if (!page?.rows.some((row) => row.id === id)) return;
  return db
    .prepare(
      "SELECT photo AS bytes,media_type AS mediaType FROM drawing_archive WHERE chat_id=? AND generation=? AND user_id=? AND id=? AND delivery='delivered' AND expires_at>?",
    )
    .get(scope.chatId, scope.generation, user, id, now) as
    { bytes: Buffer; mediaType: 'image/jpeg' | 'image/png' } | undefined;
}
