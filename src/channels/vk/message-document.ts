import { maxDocumentBytes } from '../../contracts/message-document';
import type { MessageDocumentPort } from '../../contracts/message-document';
import type { VkApi } from './api';
import { matchingVkMessage } from './message-photo';
import { attachmentReference, vkCmid, vkRecord } from './normalize';
import { vkLocalId } from './outbound';
import { waitForVkRead } from './rate-limit';

function documentUrl(value: unknown, base?: URL): URL | undefined {
  if (typeof value !== 'string') return;
  try {
    const url = new URL(value, base);
    if (
      url.protocol === 'https:' &&
      !url.username &&
      !url.password &&
      !url.port &&
      ['vk.com', 'vk.ru', 'userapi.com', 'vkuser.net', 'vkuserdocs.ru', 'vkuserphoto.ru'].some(
        (host) => url.hostname === host || url.hostname.endsWith('.' + host),
      )
    )
      return url;
  } catch {
    // Некорректная ссылка в сведениях о документе.
  }
}

async function downloadDocument(url: URL, signal: AbortSignal, fetch: typeof globalThis.fetch) {
  for (let redirects = 0; redirects <= 3; redirects++) {
    const response = await fetch(url, { signal, redirect: 'manual', credentials: 'omit' });
    if (response.status >= 300 && response.status < 400) {
      const next = documentUrl(response.headers.get('location'), url);
      await response.body?.cancel();
      if (!next) return;
      url = next;
      continue;
    }
    if (!response.body) return;
    const stream = response.body.getReader();
    try {
      if (!response.ok || response.redirected) return;
      if (Number(response.headers.get('content-length')) > maxDocumentBytes)
        return 'file_limit' as const;
      const chunks: Uint8Array[] = [];
      let size = 0;
      for (;;) {
        const chunk = await stream.read();
        if (chunk.done) return size ? Buffer.concat(chunks, size) : undefined;
        size += chunk.value.byteLength;
        if (size > maxDocumentBytes) return 'file_limit' as const;
        chunks.push(chunk.value);
      }
    } finally {
      void stream.cancel().catch(() => {});
    }
  }
}

function documentName(doc: Record<string, unknown> | undefined) {
  const title = typeof doc?.title === 'string' ? doc.title : 'документ';
  const extension = typeof doc?.ext === 'string' && /^[a-z\d]{1,8}$/i.test(doc.ext) ? doc.ext : '';
  return (
    Array.from(title.slice(0, 200), (char) =>
      char < ' ' || char === '\x7f' || char === '/' || char === '\\' ? ' ' : char,
    ).join('') +
    (extension && !title.toLowerCase().endsWith('.' + extension.toLowerCase())
      ? '.' + extension.toLowerCase()
      : '')
  );
}

export function vkMessageDocument(
  api: Pick<VkApi, 'request'>,
  fetch: typeof globalThis.fetch = globalThis.fetch,
): (
  scope: Pick<Parameters<MessageDocumentPort>[0], 'chatId'>,
  ...args: Parameters<MessageDocumentPort> extends [unknown, ...infer A] ? A : never
) => ReturnType<MessageDocumentPort> {
  return async (scope, question, source, expected, guard) => {
    const current = () => !guard.signal.aborted && guard.isCurrent();
    const peer = vkLocalId(scope.chatId);
    const ids = [...new Set([question.messageId, source.messageId])];
    if (!peer || !ids.every((id) => vkCmid(Number(id)) && String(Number(id)) === id) || !current())
      return { kind: 'question_unavailable' };
    try {
      const signal = AbortSignal.any([guard.signal, AbortSignal.timeout(1500)]);
      const response = vkRecord(
        await waitForVkRead(
          api.request(
            'messages.getByConversationMessageId',
            { peer_id: peer, conversation_message_ids: ids.join(',') },
            { signal, isCurrent: current },
          ),
          signal,
        ),
      );
      if (!current()) return { kind: 'question_unavailable' };
      if (!Array.isArray(response?.items)) return { kind: 'document_unavailable' };
      const request = matchingVkMessage(response.items, peer, question);
      if (!request) return { kind: 'question_unavailable' };
      const selected = ids.length === 1 ? request : matchingVkMessage(response.items, peer, source);
      if (!selected) return { kind: 'document_unavailable' };
      if (ids.length === 2) {
        const reply = vkRecord(request.reply_message);
        if (
          !reply ||
          reply.conversation_message_id !== selected.conversation_message_id ||
          reply.date !== selected.date ||
          (reply.from_id != null && reply.from_id !== selected.from_id) ||
          (reply.peer_id != null && reply.peer_id !== peer)
        )
          return { kind: 'document_unavailable' };
      }
      if (!Array.isArray(selected.attachments)) return { kind: 'document_unavailable' };
      const docs = selected.attachments
        .map(vkRecord)
        .filter((attachment) => attachment?.type === 'doc')
        .map((attachment) => vkRecord(attachment?.doc));
      if (docs.length > 1 && expected === undefined)
        return {
          kind: 'multiple_documents',
          choices: docs.flatMap((doc) => {
            const reference = attachmentReference(doc);
            return reference ? [{ reference, name: documentName(doc) }] : [];
          }),
        };
      if (!docs.length)
        return { kind: expected === undefined ? 'not_document' : 'document_unavailable' };
      const matching =
        expected === undefined ? docs : docs.filter((doc) => attachmentReference(doc) === expected);
      if (matching.length !== 1) return { kind: 'document_unavailable' };
      const doc = matching[0];
      const reference = attachmentReference(doc);
      const url = documentUrl(doc?.url);
      if (!reference || !url || (expected !== undefined && reference !== expected))
        return { kind: 'document_unavailable' };
      if (typeof doc?.size === 'number' && doc.size > maxDocumentBytes)
        return { kind: 'file_limit' };
      const name = documentName(doc);
      return {
        kind: 'found',
        reference,
        async download() {
          if (!current()) return null;
          const lifetime = AbortSignal.any([guard.signal, AbortSignal.timeout(8000)]);
          const bytes = await waitForVkRead(downloadDocument(url, lifetime, fetch), lifetime).catch(
            () => undefined,
          );
          if (!bytes || !current()) return null;
          return bytes === 'file_limit' ? bytes : { name, bytes };
        },
      };
    } catch {
      return { kind: current() ? 'document_unavailable' : 'question_unavailable' };
    }
  };
}
