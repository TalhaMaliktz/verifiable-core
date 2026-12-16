import * as path from 'node:path';
import { streamManifest } from './manifest.loader';
import { ManifestRowOutcome, ManifestSummary } from './manifest.schema';

function resolveManifestArg(argv: string[]): string {
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--manifest' && i + 1 < argv.length) {
      return path.resolve(process.cwd(), argv[i + 1]);
    }
    if (arg.startsWith('--manifest=')) {
      return path.resolve(process.cwd(), arg.slice('--manifest='.length));
    }
  }

  return path.resolve(process.cwd(), 'test-assets/mutual-fund-corpus/_manifest.csv');
}

async function main(): Promise<void> {
  const manifestPath = resolveManifestArg(process.argv.slice(2));
  const skippedRecords: Array<Exclude<ManifestRowOutcome, { status: 'READY' }>> = [];

  const generator = streamManifest({ manifestPath });
  let summary: ManifestSummary | undefined;

  while (true) {
    const step = await generator.next();
    if (step.done) {
      summary = step.value;
      break;
    }

    const outcome = step.value;
    if (outcome.status !== 'READY') {
      skippedRecords.push(outcome);
    }
  }

  console.log('=== MANIFEST AUDIT SUMMARY ===');
  console.log(JSON.stringify(summary, null, 2));

  if (skippedRecords.length > 0) {
    console.log('\n=== SKIPPED RECORDS ===');
    for (const record of skippedRecords) {
      console.log(JSON.stringify(record));
    }
  }
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.stack ?? error.message : String(error);
  console.error(`Manifest CLI failed: ${message}`);
  process.exit(1);
});
