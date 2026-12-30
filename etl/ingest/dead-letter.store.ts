import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { z } from 'zod';

export const DeadLetterIssueSchema = z
  .object({
    path: z.string().min(1),
    message: z.string().min(1),
    code: z.string().min(1),
  })
  .readonly();

export const DeadLetterEntrySchema = z
  .discriminatedUnion('kind', [
    z.object({
      kind: z.literal('REJECTED_PAGE'),
      recordedAt: z.string().min(1),
      amc: z.string().min(1),
      localPath: z.string().min(1),
      sha256: z.string().min(1),
      pageNumber: z.number().int().positive(),
      chunkType: z.enum(['FUND_FACTSHEET', 'MARKET_COMMENTARY']),
      fundName: z.string().nullable(),
      errors: z.array(DeadLetterIssueSchema).readonly(),
    }),
    z.object({
      kind: z.literal('REJECTED_METRIC'),
      recordedAt: z.string().min(1),
      amc: z.string().min(1),
      localPath: z.string().min(1),
      sha256: z.string().min(1),
      pageNumber: z.number().int().positive(),
      section: z.string().min(1),
      metricKey: z.string().min(1),
      rawValue: z.string(),
      errors: z.array(DeadLetterIssueSchema).readonly(),
    }),
  ])
  .readonly();

export type DeadLetterEntry = z.infer<typeof DeadLetterEntrySchema>;

export interface DeadLetterStore {
  appendMany(entries: readonly DeadLetterEntry[]): Promise<number>;
}

/**
 * Append-only JSONL dead-letter store capturing every rejected page and quarantined metric
 * during both live ingestion and --dry-run audits without losing failure context.
 */
export class JsonlDeadLetterStore implements DeadLetterStore {
  private readonly filePath: string;
  private dirReady = false;

  constructor(filePath: string) {
    this.filePath = path.resolve(filePath);
  }

  async appendMany(entries: readonly DeadLetterEntry[]): Promise<number> {
    if (entries.length === 0) {
      return 0;
    }

    if (!this.dirReady) {
      await fs.mkdir(path.dirname(this.filePath), { recursive: true });
      this.dirReady = true;
    }

    const lines = entries.map((entry) => `${JSON.stringify(DeadLetterEntrySchema.parse(entry))}\n`);
    await fs.appendFile(this.filePath, lines.join(''), 'utf8');
    return entries.length;
  }
}
