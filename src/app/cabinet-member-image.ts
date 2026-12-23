import type { UserId } from '../contracts/index';
import type { MemberRead, MemberImageData } from '../contracts/cabinet-participants';
import type { Storage } from '../storage/types';
import { lifecycleBackend } from '../storage/lifecycle-store';
import { memberImage } from '../storage/drawing-archive';
import { metricsWindow } from '../core/chat-request-metrics';
import { memberAccess } from './cabinet-member-access';

export async function readMemberImage(
  storage: Storage,
  actor: UserId,
  q: Extract<MemberRead, { operation: 'member_image' }>,
  owner: () => boolean,
  clock: () => number,
  signal?: AbortSignal,
): Promise<MemberImageData | undefined> {
  const lifecycle = lifecycleBackend(storage);
  const read = () => {
    if (signal?.aborted || !memberAccess(storage, actor, q, owner())) return;
    const scope = lifecycle.current(q.chatId);
    if (scope.generation !== q.generation) return;
    const now = clock(),
      window = metricsWindow(q.period, now);
    return lifecycle.transaction(scope, (db) =>
      memberImage(
        db,
        scope,
        actor,
        q.user,
        q.view === 'owner',
        window.from,
        window.through,
        now,
        q.key,
      ),
    );
  };
  const source = read();
  if (!source || !source.bytes.length || source.bytes.length > 2097152) return;
  const { default: sharp } = await import('sharp');
  const image = sharp(source.bytes, { failOn: 'error', limitInputPixels: 20_000_000 });
  const meta = await image.metadata();
  if (source.mediaType !== 'image/' + meta.format || !meta.width || !meta.height) return;
  const bytes = q.preview
    ? await image
        .rotate()
        .resize({ width: 360, height: 360, fit: 'inside', withoutEnlargement: true })
        .jpeg({ quality: 78 })
        .toBuffer()
    : source.bytes;
  if (q.preview && bytes.length > 256 * 1024) return;
  const latest = read();
  if (!latest || !latest.bytes.equals(source.bytes)) return;
  const { chatId, generation, period, view, user, key, preview } = q;
  return {
    chatId,
    generation,
    period,
    view,
    user,
    key,
    preview,
    mediaType: preview ? 'image/jpeg' : source.mediaType,
    base64: bytes.toString('base64'),
  };
}
