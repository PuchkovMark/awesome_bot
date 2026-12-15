import type { DocumentOutput } from '../contracts/message-document';

export function summaryDelivery(
  text: string,
  output: 'text' | 'md' | 'txt',
  maxBytes: number,
): {
  text: string;
  file?: DocumentOutput;
} {
  const format = output === 'txt' ? 'summary.txt' : 'summary.md';
  const fileRequested = output !== 'text';
  if (fileRequested || Buffer.byteLength(text) > maxBytes) {
    const bytes = Buffer.from(text + '\n');
    return { text: 'Готов конспект.', file: { name: format, bytes } };
  }
  return { text };
}
