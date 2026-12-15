/** Решение модели в текущем задании. Разрешения на оплату и доступ к источнику здесь нет. */
export interface DocumentOrder {
  readonly operation: 'summary' | 'presentation' | 'convert' | 'edit';
  readonly formats?: readonly ('docx' | 'pdf')[];
  readonly item?: number;
  readonly output?: 'text' | 'md' | 'txt';
  readonly sections?: boolean;
  readonly slides?: number;
  readonly usePhoto?: boolean;
  readonly webPhotos?: boolean;
  readonly drawings?: boolean;
  readonly attachPhoto?: boolean;
  readonly links?: 'reply' | 'slides' | 'none';
}
