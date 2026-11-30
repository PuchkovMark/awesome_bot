export const topicLifetime = 30 * 86400_000;
export interface TopicChange {
  key: string;
  before: string | null;
  value: string;
  sources: number[];
}
export interface TopicEdit {
  action: 'create' | 'update' | 'close' | 'forget';
  topic: number;
  revision: number;
  title?: string;
  summary?: string;
  incoming: TopicChange[];
  outgoing: TopicChange[];
  evidence: number[];
}
export interface TopicReceipt {
  summary?: string;
  topic: number;
  revision: number;
  input: number;
  changes: TopicChange[];
  evidence: number[];
}
