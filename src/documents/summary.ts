import type { DocumentOutput } from '../contracts/message-document';

export function summaryDelivery(
  text: string,
  request: string,
  maxBytes: number,
): {
  text: string;
  file?: DocumentOutput;
} {
  const format = /(?:^|[^\p{L}])\.?txt(?:$|[^\p{L}])/iu.test(request)
    ? 'summary.txt'
    : 'summary.md';
  const fileRequested = /файл|(?:^|[^\p{L}])(?:markdown|\.?md|\.?txt)(?:$|[^\p{L}])/iu.test(
    request,
  );
  if (fileRequested || Buffer.byteLength(text) > maxBytes) {
    const bytes = Buffer.from(text + '\n');
    return { text: 'Готов конспект.', file: { name: format, bytes } };
  }
  return { text };
}
