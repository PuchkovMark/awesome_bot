import { randomBytes } from 'node:crypto';
import type { DocumentOutput } from '../../contracts/message-document';
import { documentMime, maxDocumentBytes } from '../../contracts/message-document';
import type { VkApiCall } from './api';
import { vkCmid, vkId, vkRecord } from './normalize';
import { VkRequestCancelled, waitForVkRead, waitForVkRetry } from './rate-limit';

export interface DocumentUploadFailure {
  readonly stage: 'server' | 'transfer' | 'save';
  readonly httpStatus?: number;
  readonly reason:
    | 'api'
    | 'invalid_url'
    | 'timeout'
    | 'access'
    | 'interrupted'
    | 'gateway_timeout'
    | 'gateway_unavailable'
    | 'network'
    | 'http'
    | 'redirect'
    | 'oversize'
    | 'empty'
    | 'invalid_json'
    | 'invalid_receipt'
    | 'missing_key'
    | 'ambiguous_key'
    | 'invalid_key'
    | 'rejected'
    | 'no_file'
    | 'no_file_no_tmp_dir';
}

function failed(): never {
  throw Error('vk_document_upload');
}

type Transfer = { key: string } | { reason: DocumentUploadFailure['reason'] };

// Встроенный fetch оборачивает системный код ошибки сокета в cause.
// Не считаем обрывом произвольное исключение, ошибку TLS или перенаправление.
function networkFailure(error: unknown): Transfer {
  const cause = vkRecord(error)?.cause;
  const code = vkRecord(cause ?? error)?.code;
  const interrupted =
    (error instanceof TypeError && !cause && code === undefined) ||
    code === 'ECONNRESET' ||
    code === 'EPIPE' ||
    code === 'UND_ERR_SOCKET' ||
    code === 'ERR_STREAM_PREMATURE_CLOSE';
  return { reason: interrupted ? 'interrupted' : 'network' };
}

// JSON.parse оставляет последнее одноимённое поле. Пустой второй file
// не должен скрыть уже выданный ключ и разрешить новую передачу.
function conflictingFields(text: string) {
  const seen = new Set<string>();
  for (const [token] of text.matchAll(/"(?:[^"\\]|\\.)*"\s*:?/gu)) {
    if (!token.endsWith(':')) continue;
    const field: string = JSON.parse(token.slice(0, -1));
    if (field !== 'file' && field !== 'error' && field !== 'response') continue;
    if (seen.has(field)) return true;
    seen.add(field);
  }
  return false;
}

// Адрес и квитанция остаются в процессе владельца ключа VK.
async function uploadKey(response: Response): Promise<Transfer> {
  const limit = 65536;
  const redirect = response.redirected || (response.status >= 300 && response.status < 400);
  const gatewayFailure =
    response.status === 504
      ? 'gateway_timeout'
      : [404, 500, 502, 503].includes(response.status)
        ? 'gateway_unavailable'
        : undefined;
  if (
    redirect ||
    (!response.ok && !gatewayFailure) ||
    Number(response.headers.get('content-length')) > limit
  ) {
    await response.body?.cancel().catch(() => {});
    return { reason: redirect ? 'redirect' : !response.ok ? 'http' : 'oversize' };
  }
  if (!response.body) return { reason: gatewayFailure ?? 'empty' };
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for await (const chunk of response.body) {
      size += chunk.byteLength;
      if (size > limit) return { reason: 'oversize' };
      chunks.push(chunk);
    }
  } catch (error) {
    // В частичной квитанции уже может быть ключ. Не повторяем такую передачу.
    return size || gatewayFailure ? { reason: 'ambiguous_key' } : networkFailure(error);
  }
  if (!size) return { reason: gatewayFailure ?? 'empty' };
  let value;
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks));
    // При сбое прокси безопасна только явная страница ошибки без признаков
    // квитанции. В том числе исключаем ключ с экранированным именем поля.
    if (gatewayFailure)
      return {
        reason:
          /^\s*<(?:!doctype\s+html\b|html\b)/iu.test(text) && !/"file"\s*:|\\u/iu.test(text)
            ? gatewayFailure
            : 'ambiguous_key',
      };
    value = vkRecord(JSON.parse(text));
    if (conflictingFields(text)) return { reason: 'ambiguous_key' };
  } catch {
    return { reason: 'invalid_json' };
  }
  if (!value) return { reason: 'invalid_receipt' };
  const nested = Object.hasOwn(value, 'response');
  if (nested && ('error' in value || 'file' in value)) return { reason: 'ambiguous_key' };
  const row = nested ? vkRecord(value.response) : value;
  if (!row) return { reason: 'invalid_receipt' };
  const key = row.file;
  if (row.error != null) {
    if (key != null && key !== '') return { reason: 'ambiguous_key' };
    if (
      (row.error === 'no_file_no_tmp_dir' || row.error === 'no_file') &&
      (!nested || Object.keys(value).length === 1) &&
      Object.keys(row).every((field) => ['file', 'error', 'error_descr'].includes(field))
    )
      return { reason: row.error };
    return { reason: 'rejected' };
  }
  if (key == null || key === '') return { reason: 'missing_key' };
  if (
    typeof key !== 'string' ||
    !key.trim() ||
    key.length > 16384 ||
    !key.isWellFormed() ||
    Array.from(key).some((c) => c < ' ')
  )
    return { reason: 'invalid_key' };
  return { key };
}

export async function uploadVkDocument(
  call: VkApiCall,
  peer: number,
  file: DocumentOutput,
  lifetime?: AbortSignal,
  request: typeof fetch = fetch,
  onFailure?: (failure: DocumentUploadFailure) => void,
  isCurrent: () => boolean = () => true,
  allow?: () => boolean | Promise<boolean>,
) {
  if (
    !vkCmid(peer) ||
    !file.bytes.length ||
    file.bytes.length > maxDocumentBytes ||
    !/^[a-zA-Z0-9_-]+\.[a-zA-Z0-9]+$/u.test(file.name)
  )
    return failed();
  const timeout = AbortSignal.timeout(25000);
  const signal = lifetime ? AbortSignal.any([lifetime, timeout]) : timeout;
  let stage: DocumentUploadFailure['stage'] = 'server';
  let httpStatus: number | undefined;
  let reason: DocumentUploadFailure['reason'] = 'api';
  const check = () => {
    signal.throwIfAborted();
    if (!isCurrent()) throw new VkRequestCancelled();
  };
  try {
    check();
    // Повтор использует то же тело, включая границу multipart и завершающий CRLF.
    const boundary = '------------------------' + randomBytes(12).toString('hex');
    const mime = file.name.endsWith('.txt') ? 'text/plain' : documentMime(file.name);
    const body = Buffer.concat([
      Buffer.from(
        '--' +
          boundary +
          '\r\nContent-Disposition: form-data; name="file"; filename="' +
          file.name +
          '"\r\nContent-Type: ' +
          mime +
          '\r\n\r\n',
      ),
      file.bytes,
      Buffer.from('\r\n--' + boundary + '--\r\n'),
    ]);
    async function transfer(): Promise<Transfer> {
      check();
      httpStatus = undefined;
      stage = 'server';
      const server = vkRecord(
        await waitForVkRead(
          call(
            'docs.getMessagesUploadServer',
            { type: 'doc', peer_id: peer },
            { signal, isCurrent },
          ),
          signal,
        ),
      );
      check();
      const url = typeof server?.upload_url === 'string' ? URL.parse(server.upload_url) : null;
      if (
        url?.protocol !== 'https:' ||
        url.username ||
        url.password ||
        url.port ||
        !['.vk.ru', '.vk.com', '.userapi.com'].some((suffix) => url.hostname.endsWith(suffix))
      )
        return { reason: 'invalid_url' };
      stage = 'transfer';
      let response;
      try {
        response = await request(url, {
          method: 'POST',
          redirect: 'error',
          signal,
          body,
          headers: {
            // Следующий адрес загрузки может вести на тот же узел VK.
            connection: 'close',
            'content-type': 'multipart/form-data; boundary=' + boundary,
            'content-length': String(body.length),
          },
        });
      } catch (error) {
        return networkFailure(error);
      }
      if (response.status >= 400 && response.status < 600) httpStatus = response.status;
      return uploadKey(response);
    }
    let result = await transfer();
    check();
    // Один общий повтор для всех разрешённых причин до выдачи ключа.
    if (
      'reason' in result &&
      (result.reason === 'interrupted' ||
        result.reason === 'gateway_timeout' ||
        result.reason === 'gateway_unavailable' ||
        result.reason === 'no_file' ||
        result.reason === 'no_file_no_tmp_dir')
    ) {
      // Дать серверу время освободить временный файл. Общий срок не продлеваем.
      await waitForVkRetry(0, signal);
      check();
      if (allow && !(await waitForVkRead(Promise.resolve(allow()), signal)))
        throw new VkRequestCancelled();
      result = await transfer();
      check();
    }
    if ('reason' in result) {
      reason = result.reason;
      return failed();
    }
    stage = 'save';
    const saved = vkRecord(
      await waitForVkRead(
        call('docs.save', { file: result.key, title: file.name }, { signal, isCurrent }),
        signal,
      ),
    );
    check();
    const doc = vkRecord(saved?.doc);
    const owner = vkId(doc?.owner_id);
    const id = vkCmid(doc?.id);
    const access = doc?.access_key;
    if (
      saved?.type !== 'doc' ||
      !owner ||
      !id ||
      (access != null && (typeof access !== 'string' || !/^[a-zA-Z0-9]{0,256}$/u.test(access)))
    ) {
      reason = 'invalid_receipt';
      return failed();
    }
    return 'doc' + owner + '_' + id + (access ? '_' + access : '');
  } catch (error) {
    // Не переносим URL, тело ответа или секреты в диагностику и ответ через сокет.
    if (!lifetime?.aborted) {
      if (timeout.aborted) reason = 'timeout';
      else if (error instanceof VkRequestCancelled) reason = 'access';
      onFailure?.({ stage, reason, ...(httpStatus !== undefined && { httpStatus }) });
    }
    return failed();
  }
}
