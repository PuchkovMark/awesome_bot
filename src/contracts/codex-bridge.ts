export interface CodexNotification {
  readonly id: string;
  readonly thread: string;
  readonly title: string;
  readonly text: string;
  readonly question?: string;
}
export interface CodexRequest {
  readonly id: string;
  readonly epoch: string;
  readonly text: string;
  readonly thread?: string;
  readonly question?: string;
  readonly project?: string;
  readonly community?: number;
  readonly peer?: number;
  readonly cmid?: number;
  readonly files?: readonly { name: string; type: string; data: string }[];
}
export type CodexResponse =
  | { kind: 'reply'; thread: string; title: string; text: string }
  | { kind: 'project'; projects: string[] }
  | { kind: 'unavailable' | 'unconfirmed' | 'closed' };
export interface CodexBridge {
  ready(): boolean;
  close(): Promise<void>;
  submit(request: CodexRequest, signal: AbortSignal): Promise<CodexResponse>;
  projects(): readonly string[];
}
