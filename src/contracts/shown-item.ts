export interface ShownItem {
  readonly kind: 'attachment' | 'place' | 'event' | 'news';
  readonly itemId: string;
  readonly name: string;
  readonly position: number;
  readonly sourceId?: number;
  readonly address?: string;
  readonly url?: string;
  readonly latitude?: number;
  readonly longitude?: number;
}
