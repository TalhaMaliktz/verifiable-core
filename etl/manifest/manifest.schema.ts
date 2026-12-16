import { z } from 'zod';

export const EXPECTED_MANIFEST_HEADERS = [
  'amc',
  'year',
  'filename',
  'source_url',
  'local_path',
  'bytes',
  'sha256',
  'http_status',
  'downloaded_at',
] as const;

export const ValidManifestRowSchema = z.object({
  amc: z.string().trim().min(1, 'AMC name is required'),
  year: z.coerce.number().int().min(2020).max(2035),
  filename: z.string().trim().min(1, 'Filename is required'),
  source_url: z
    .string()
    .trim()
    .min(1, 'Source URL is required')
    // Encode raw spaces present in AMC URLs before standard URL validation.
    .transform((value) => encodeURI(value))
    .refine(
      (value) => {
        try {
          const parsed = new URL(value);
          return parsed.protocol === 'http:' || parsed.protocol === 'https:';
        } catch {
          return false;
        }
      },
      { message: 'Invalid HTTP or HTTPS URL' },
    ),
  local_path: z.string().trim().min(1, 'Local file path is required'),
  bytes: z.coerce.number().int().positive('File size must be positive'),
  sha256: z
    .string()
    .trim()
    .regex(/^[a-f0-9]{64}$/i, 'Expected 64-character hex SHA-256')
    .transform((value) => value.toLowerCase()),
  http_status: z.literal('200'),
  downloaded_at: z
    .string()
    .trim()
    .refine((value) => !Number.isNaN(Date.parse(value)), {
      message: 'Invalid ISO timestamp',
    }),
});

export type ValidManifestRow = z.infer<typeof ValidManifestRowSchema>;

export interface ReadyManifestRecord extends ValidManifestRow {
  rowNumber: number;
  absolutePath: string;
  reportPeriod: string | null;
}

export type ManifestRowOutcome =
  | {
      status: 'READY';
      rowNumber: number;
      data: ReadyManifestRecord;
    }
  | {
      status: 'SKIPPED_ERR';
      rowNumber: number;
      filename: string;
      httpStatus: string;
      reason: string;
    }
  | {
      status: 'SKIPPED_INVALID';
      rowNumber: number;
      rawLine: string;
      reason: string;
    }
  | {
      status: 'SKIPPED_DUPLICATE';
      rowNumber: number;
      sha256: string;
      localPath: string;
      duplicateOfPath: string;
    }
  | {
      status: 'SKIPPED_MISSING';
      rowNumber: number;
      localPath: string;
      absolutePath: string;
      reason: string;
    };

export interface ManifestSummary {
  totalRows: number;
  readyCount: number;
  skippedErrCount: number;
  skippedInvalidCount: number;
  skippedDuplicateCount: number;
  skippedMissingCount: number;
  missingReportPeriodCount: number;
}
