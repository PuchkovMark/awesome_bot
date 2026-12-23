import { test, expect } from 'vitest';
import { cabinetQuery } from '../src/contracts/cabinet-bot';
import { validMemberResponse } from '../src/contracts/member-response';
const q = {
  operation: 'member_image',
  chatId: 'vk:2000000043',
  user: 'vk:41',
  view: 'owner',
  period: 'today',
  generation: 1,
  key: 'drawing-1',
  preview: true,
} as const;
test('рисунок можно запросить только по идентификатору, ответ привязан к карточке', () => {
  expect(cabinetQuery(q)).toEqual(q);
  for (const key of ['drawing-0', '../photo', 'https://example.org', 'profile-xxx'])
    expect(cabinetQuery({ ...q, key })).toBeUndefined();
  const data = { ...q, base64: 'eA==', mediaType: 'image/jpeg' };
  expect(validMemberResponse(q, data)).toBe(true);
  for (const change of [
    { generation: 2 },
    { user: 'vk:42' },
    { view: 'local' },
    { key: 'drawing-2' },
    { mediaType: 'image/svg+xml' },
    { base64: 'a'.repeat(360000) },
  ])
    expect(validMemberResponse(q, { ...data, ...change })).toBe(false);
});

import sharp from 'sharp';
import { profileFixture, alice, twin, group, profileNotice } from './helpers/profile-fact-fixture';
import { lifecycleBackend } from '../src/storage/lifecycle-store';
import { drawingArchiveDisclosure } from '../src/core/chat-onboarding/introduction-text';
import { drawingLifetime } from '../src/storage/drawing-archive';
import { readMemberImage } from '../src/app/cabinet-member-image';
test('оригинал больше 512 КиБ, миниатюра, истечение, смена прав и прерывание во время чтения', async () => {
  const f = await profileFixture();
  try {
    const scope = await f.chat(group, [alice, twin]);
    f.deliver(scope, 10, {
      ...profileNotice,
      detailsText: drawingArchiveDisclosure,
      profileNotice: drawingArchiveDisclosure,
    });
    const now = Date.now();
    const source = await f.message(scope, alice, 'work', now);
    const bytes = await sharp({
      create: { width: 600, height: 450, channels: 3, background: '#824966' },
    })
      .png({ compressionLevel: 0 })
      .toBuffer();
    expect(bytes.length).toBeGreaterThan(512 * 1024);
    const id = lifecycleBackend(f.storage).transaction(
      scope,
      (db) =>
        db
          .prepare(
            "INSERT INTO drawing_archive(chat_id,generation,user_id,request_id,material_id,created_at,expires_at,kind,delivery,media_type,photo) VALUES(?,?,?,?,?,?,?,'drawing','delivered','image/png',?)",
          )
          .run(group, scope.generation, alice, source, source, now, now + drawingLifetime, bytes)
          .lastInsertRowid,
    );
    const request = {
      ...q,
      generation: scope.generation,
      key: 'drawing-' + id,
      period: 'year',
    } as const;
    const read = (preview: boolean, owner = () => true, at = now, signal?: AbortSignal) =>
      readMemberImage(f.storage, twin, { ...request, preview }, owner, () => at, signal);
    const image = await read(false);
    expect(image?.base64 === bytes.toString('base64')).toBe(true);
    const preview = await read(true);
    expect(preview?.mediaType).toBe('image/jpeg');
    expect(preview!.base64.length).toBeLessThan(350000);
    let allowed = true;
    const pending = read(true, () => allowed);
    allowed = false;
    expect(await pending).toBeUndefined();
    const controller = new AbortController();
    const aborted = read(false, () => true, now, controller.signal);
    controller.abort();
    expect(await aborted).toBeUndefined();
    expect(await read(false, () => true, now + drawingLifetime)).toBeUndefined();
    expect(
      await readMemberImage(
        f.storage,
        twin,
        { ...request, user: twin },
        () => true,
        () => now,
      ),
    ).toBeUndefined();
  } finally {
    await f.close();
  }
});
