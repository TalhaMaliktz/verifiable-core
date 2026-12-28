import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import {
  CheckpointEntry,
  CheckpointEntrySchema,
  CheckpointStore,
} from './ingest.types';

/**
 * Append-only JSONL checkpoint store using fsync on every completed file record.
 * Ignores a torn trailing line from an abrupt crash while failing loudly on mid-file corruption.
 */
export class JsonlCheckpointStore implements CheckpointStore {
  private readonly filePath: string;
  private readonly onWarning?: (message: string) => void;

  constructor(filePath: string, onWarning?: (message: string) => void) {
    this.filePath = path.resolve(filePath);
    this.onWarning = onWarning;
  }

  getPath(): string {
    return this.filePath;
  }

  async load(): Promise<ReadonlyMap<string, CheckpointEntry>> {
    let content: string;
    try {
      content = await fs.readFile(this.filePath, 'utf8');
    } catch (error: unknown) {
      const err = error as NodeJS.ErrnoException;
      if (err.code === 'ENOENT') {
        return new Map<string, CheckpointEntry>();
      }
      throw error;
    }

    const lines = content
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0);

    const map = new Map<string, CheckpointEntry>();

    for (let i = 0; i < lines.length; i++) {
      const isLastLine = i === lines.length - 1;
      const line = lines[i];

      let rawJson: unknown;
      try {
        rawJson = JSON.parse(line);
      } catch (error: unknown) {
        if (isLastLine) {
          this.onWarning?.(
            `Ignored truncated trailing checkpoint line ${i + 1} in ${this.filePath}`,
          );
          break;
        }
        throw new Error(
          `Corrupt checkpoint JSON at line ${i + 1} in ${this.filePath}: ${(error as Error).message}`,
        );
      }

      const parsed = CheckpointEntrySchema.safeParse(rawJson);
      if (!parsed.success) {
        if (isLastLine) {
          this.onWarning?.(
            `Ignored invalid trailing checkpoint line ${i + 1} in ${this.filePath}`,
          );
          break;
        }
        const detail = parsed.error.issues
          .map((issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`)
          .join('; ');
        throw new Error(
          `Invalid checkpoint record at line ${i + 1} in ${this.filePath}: ${detail}`,
        );
      }

      map.set(parsed.data.sha256, parsed.data);
    }

    return map;
  }

  async markCompleted(entry: CheckpointEntry): Promise<void> {
    const validated = CheckpointEntrySchema.parse(entry);
    await fs.mkdir(path.dirname(this.filePath), { recursive: true });

    const handle = await fs.open(this.filePath, 'a');
    try {
      await handle.write(`${JSON.stringify(validated)}\n`, null, 'utf8');
      await handle.sync();
    } finally {
      await handle.close();
    }
  }
}
