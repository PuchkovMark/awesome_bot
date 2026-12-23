import type { UserId } from './index';
type Delivery = 'delivered' | 'failed' | 'unknown';
export interface Drawing {
  id: number;
  author: UserId;
  created: number;
  kind: 'drawing' | 'edit';
  delivery: Delivery;
  source: number;
  material: number;
  name: string | null;
}
export interface DrawingQuery {
  actor: UserId;
  from: number;
  through: number;
  author?: UserId;
  reply?: number;
  privateOnly?: boolean;
  description?: string;
}

export interface DrawingPage {
  rows: Drawing[];
  partial: boolean;
  previewOnly: boolean;
}
