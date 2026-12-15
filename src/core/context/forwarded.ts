import type { ContextMessage } from '../../storage/context-types';
import type { ContextBuilderOptions, ContextWork } from './builder';
import type { PhotoPreparation } from './message-photo';

export type ForwardedMedia = {
  readonly transcript?: string;
  readonly caption?: string;
  readonly documents?: readonly string[];
  readonly incomplete?: boolean;
  verify?(signal: AbortSignal): Promise<boolean>;
};
export type ForwardedReader = (
  work: ContextWork,
  source: ContextMessage,
  signal: AbortSignal,
) => Promise<ForwardedMedia>;

export async function prepareForwards(
  options: ContextBuilderOptions,
  work: ContextWork,
  question: ContextMessage,
  signal: AbortSignal,
  serialize: (message: ContextMessage) => string,
  budget: number,
  allowPhoto: boolean,
  photoCost: number,
) {
  const sourceIds: number[] = [];
  const checks: NonNullable<ForwardedMedia['verify']>[] = [];
  const messages: unknown[] = [];
  let incomplete = false;
  let photo: Extract<PhotoPreparation, { kind: 'ready' }> | undefined;
  const render = () => ',"forwarded":' + JSON.stringify({ incomplete, messages });
  for (const id of question.forwardedIds ?? []) {
    if (signal.aborted || !work.isCurrent()) break;
    if (!id || id >= question.id) {
      incomplete = true;
      continue;
    }
    const source = await options.messages.get(work.scope, id);
    if (
      !source ||
      source.id !== id ||
      source.chatId !== work.scope.chatId ||
      source.purpose !== 'conversation'
    ) {
      incomplete = true;
      continue;
    }
    if (signal.aborted || !work.isCurrent()) break;
    let media: ForwardedMedia = {};
    let image: typeof photo;
    if (source.attachmentCount) {
      if (allowPhoto && !photo && options.preparePhoto) {
        const selected = await options.preparePhoto(work, source, null, signal);
        if (selected.kind === 'ready') image = selected;
        if (selected.kind === 'failed') incomplete = true;
      }
      if (signal.aborted || !work.isCurrent()) break;
      if (options.forwardedMedia) media = await options.forwardedMedia(work, source, signal);
      if (
        media.incomplete ||
        Number(!!media.transcript) + (media.documents?.length ?? 0) + Number(!!image) <
          source.attachmentCount
      )
        incomplete = true;
    }
    if (signal.aborted || !work.isCurrent()) break;
    const entry = {
      ...JSON.parse(serialize(source)),
      ...(source.attachmentCount && { text: media.caption ?? source.text }),
      ...(image && { image: true }),
      ...(media.transcript && { transcript: media.transcript }),
      ...(media.documents?.length && { documents: media.documents }),
    };
    messages.push(entry);
    if (Buffer.byteLength(render()) + (image || photo ? photoCost : 0) > budget) {
      incomplete = true;
      messages.pop();
      // Если большой файл не вошёл, проверяем отдельно его подпись и следующие реплики.
      if (!source.text) continue;
      messages.push({ ...JSON.parse(serialize(source)), truncated: true });
      if (Buffer.byteLength(render()) + (photo ? photoCost : 0) > budget) {
        messages.pop();
        continue;
      }
    } else {
      if (image) photo = image;
      if (media.verify) checks.push(media.verify);
    }
    sourceIds.push(id);
  }
  const field = render();
  return {
    sourceIds,
    photo,
    field: Buffer.byteLength(field) <= budget ? field : '',
    ...(checks.length && {
      async verify(signal: AbortSignal) {
        for (const check of checks) if (signal.aborted || !(await check(signal))) return false;
        return true;
      },
    }),
  };
}
