import { ReadyManifestRecord } from '../manifest/manifest.schema';
import { parseReportPeriodFromText } from '../manifest/report-period';
import {
  DocumentExtractionSummary,
  PageProcessingOutcome,
  VlmFallbackTicketSchema,
} from './extractor.schema';
import { splitPageIntoPanels } from './layout-splitter';
import { classifyPage } from './page-classifier';
import { streamPdfPages } from './pdf-coordinates';
import { buildMarketCommentaryChunk, mapFactsheetPanelsToOutputs } from './row-mapper';

export interface ExtractDocumentOptions {
  readonly maxPages?: number;
}

/**
 * Streams one PDF from a WP1 ReadyManifestRecord through Stages 1-4 with bounded single-page memory.
 */
export async function* extractDocument(
  record: ReadyManifestRecord,
  options?: ExtractDocumentOptions,
): AsyncGenerator<PageProcessingOutcome, DocumentExtractionSummary, void> {
  const summary: DocumentExtractionSummary = {
    sourceFile: record.local_path,
    amc: record.amc,
    reportPeriod: record.reportPeriod,
    totalPages: 0,
    factsheetPages: 0,
    marketCommentaryPages: 0,
    vlmFallbackPages: 0,
    skippedBoilerplatePages: 0,
    skippedMultiFundTablePages: 0,
    metricsExtracted: 0,
    metricCollisions: 0,
    chunksEmitted: 0,
    customHeadingCounts: {},
  };

  let effectiveReportPeriod = record.reportPeriod;

  const pageStream = streamPdfPages(record.absolutePath, {
    startPage: 1,
    endPage: options?.maxPages,
  });

  for await (const page of pageStream) {
    summary.totalPages++;

    // Infer reportPeriod from early cover/header pages before boilerplate skipping discards them.
    if (effectiveReportPeriod === null && page.pageNumber <= 5) {
      const headerText = page.tokens.map((token) => token.text).join(' ');
      const inferredPeriod = parseReportPeriodFromText(headerText);
      if (inferredPeriod !== null) {
        effectiveReportPeriod = inferredPeriod;
        summary.reportPeriod = effectiveReportPeriod;
      }
    }

    const classification = classifyPage(page);

    if (classification.category === 'SCANNED_IMAGE') {
      summary.vlmFallbackPages++;
      const ticket = VlmFallbackTicketSchema.parse({
        amc: record.amc,
        reportPeriod: effectiveReportPeriod,
        sourceFile: record.local_path,
        sourceSha256: record.sha256,
        pageNumber: page.pageNumber,
        reason: classification.reasons.join(','),
        tokenCount: classification.tokenCount,
        numericTokenCount: classification.numericTokenCount,
      });

      yield {
        kind: 'VLM_FALLBACK',
        pageNumber: page.pageNumber,
        classification,
        ticket,
      };
      continue;
    }

    if (classification.category === 'BOILERPLATE') {
      summary.skippedBoilerplatePages++;
      yield {
        kind: 'SKIPPED',
        pageNumber: page.pageNumber,
        classification,
      };
      continue;
    }

    if (classification.category === 'MULTI_FUND_TABLE') {
      summary.skippedMultiFundTablePages++;
      yield {
        kind: 'SKIPPED',
        pageNumber: page.pageNumber,
        classification,
      };
      continue;
    }

    if (classification.category === 'MARKET_COMMENTARY') {
      const chunk = buildMarketCommentaryChunk({
        amc: record.amc,
        reportPeriod: effectiveReportPeriod,
        sourceFile: record.local_path,
        sourceSha256: record.sha256,
        page,
      });
      summary.marketCommentaryPages++;
      summary.chunksEmitted++;

      yield {
        kind: 'MARKET_COMMENTARY_EXTRACTED',
        pageNumber: page.pageNumber,
        classification,
        chunk,
      };
      continue;
    }

    const layout = splitPageIntoPanels(page);
    const mapped = mapFactsheetPanelsToOutputs({
      amc: record.amc,
      reportPeriod: effectiveReportPeriod,
      sourceFile: record.local_path,
      sourceSha256: record.sha256,
      pageNumber: page.pageNumber,
      panels: layout.panels,
    });

    summary.factsheetPages++;
    summary.metricsExtracted += mapped.metrics.length;
    summary.metricCollisions += mapped.metricCollisions.length;
    summary.chunksEmitted++;

    for (const heading of mapped.customHeadings) {
      summary.customHeadingCounts[heading] = (summary.customHeadingCounts[heading] ?? 0) + 1;
    }

    yield {
      kind: 'FACTSHEET_EXTRACTED',
      pageNumber: page.pageNumber,
      classification,
      splitXs: layout.splitXs,
      fundName: mapped.fundName,
      metrics: mapped.metrics,
      metricCollisions: mapped.metricCollisions,
      chunk: mapped.chunk,
      customHeadings: mapped.customHeadings,
    };
  }

  return summary;
}
