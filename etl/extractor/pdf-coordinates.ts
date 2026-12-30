import * as fs from 'node:fs';
import { createRequire } from 'node:module';
import { ExtractedPage, TextToken } from './extractor.schema';

interface PdfJsTextItem {
  readonly str: string;
  readonly transform: readonly number[];
  readonly width: number;
  readonly height: number;
  readonly fontName?: string;
}

interface PdfJsTextContent {
  readonly items: readonly (PdfJsTextItem | Record<string, unknown>)[];
  readonly styles?: Readonly<Record<string, unknown>>;
}

interface PdfJsViewport {
  readonly width: number;
  readonly height: number;
}

interface PdfJsCommonObjs {
  has(name: string): boolean;
  get(name: string): unknown;
}

interface PdfJsPageProxy {
  getViewport(params: { scale: number }): PdfJsViewport;
  getTextContent(): Promise<PdfJsTextContent>;
  getOperatorList?(): Promise<unknown>;
  commonObjs?: PdfJsCommonObjs;
  cleanup(): void;
}

interface ResolvedFontMeta {
  readonly resolvedName: string;
  readonly isBold: boolean;
}

const FONT_BOLD_NAME_PATTERN = /(bold|bd\b|-bd|semi|demi|black|heavy|medium)/i;

function resolveFontMeta(
  page: PdfJsPageProxy,
  fontId: string,
  cache: Map<string, ResolvedFontMeta>,
): ResolvedFontMeta {
  const cached = cache.get(fontId);
  if (cached !== undefined) {
    return cached;
  }

  let resolvedName = fontId;
  let isBold = FONT_BOLD_NAME_PATTERN.test(fontId);

  if (fontId.length > 0 && page.commonObjs !== undefined) {
    try {
      if (page.commonObjs.has(fontId)) {
        const fontObj = page.commonObjs.get(fontId) as
          | { readonly name?: unknown; readonly bold?: unknown; readonly black?: unknown }
          | null
          | undefined;
        if (typeof fontObj?.name === 'string' && fontObj.name.length > 0) {
          resolvedName = fontObj.name;
        }
        isBold =
          fontObj?.bold === true ||
          fontObj?.black === true ||
          FONT_BOLD_NAME_PATTERN.test(resolvedName);
      }
    } catch {
      // Fall back to opaque fontId when pdfjs-dist cannot materialize the font object.
    }
  }

  const meta: ResolvedFontMeta = { resolvedName, isBold };
  cache.set(fontId, meta);
  return meta;
}

interface PdfJsDocumentProxy {
  readonly numPages: number;
  getPage(pageNumber: number): Promise<PdfJsPageProxy>;
  destroy(): Promise<void>;
}

interface PdfJsLoadingTask {
  readonly promise: Promise<PdfJsDocumentProxy>;
}

interface PdfJsLegacyModule {
  getDocument(params: {
    data: Uint8Array;
    verbosity: number;
    useSystemFonts: boolean;
    isEvalSupported: boolean;
  }): PdfJsLoadingTask;
}

export interface StreamPdfPagesOptions {
  readonly startPage?: number;
  readonly endPage?: number;
}

let pdfJsModulePromise: Promise<PdfJsLegacyModule> | null = null;

// Preserve native ESM import() under CommonJS TypeScript output so pdfjs-dist .mjs loads cleanly.
const dynamicImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<PdfJsLegacyModule>;

function loadPdfJsLegacy(): Promise<PdfJsLegacyModule> {
  if (pdfJsModulePromise === null) {
    try {
      // Bypass Jest's CJS runtime require shim by calling Node 22's native require(esm) loader.
      const nativeRequire = createRequire(__filename);
      const loaded = nativeRequire('pdfjs-dist/legacy/build/pdf.mjs') as PdfJsLegacyModule;
      pdfJsModulePromise = Promise.resolve(loaded);
    } catch {
      pdfJsModulePromise = dynamicImport('pdfjs-dist/legacy/build/pdf.mjs');
    }
  }
  return pdfJsModulePromise;
}

function isTextItem(item: PdfJsTextItem | Record<string, unknown>): item is PdfJsTextItem {
  return (
    typeof item === 'object' &&
    item !== null &&
    'str' in item &&
    typeof item.str === 'string' &&
    'transform' in item &&
    Array.isArray(item.transform) &&
    item.transform.length >= 6
  );
}

/**
 * Streams positioned text tokens and typography metadata from one PDF page at a time.
 * Releases per-page font buffers via page.cleanup() and frees document state in finally.
 */
export async function* streamPdfPages(
  pdfPath: string,
  options?: StreamPdfPagesOptions,
): AsyncGenerator<ExtractedPage, void, void> {
  const pdfjs = await loadPdfJsLegacy();
  const buffer = await fs.promises.readFile(pdfPath);
  const data = new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);

  const doc = await pdfjs.getDocument({
    data,
    verbosity: 0,
    useSystemFonts: false,
    isEvalSupported: false,
  }).promise;

  try {
    const firstPage = Math.max(1, options?.startPage ?? 1);
    const lastPage = Math.min(doc.numPages, options?.endPage ?? doc.numPages);

    for (let pageNumber = firstPage; pageNumber <= lastPage; pageNumber++) {
      const page = await doc.getPage(pageNumber);
      try {
        const viewport = page.getViewport({ scale: 1.0 });
        if (typeof page.getOperatorList === 'function') {
          try {
            // Materialize page.commonObjs so real font names and bold flags are readable.
            await page.getOperatorList();
          } catch {
            // Keep extracting text on minimal or malformed PDFs without operator lists.
          }
        }
        const content = await page.getTextContent();
        const fontMetaCache = new Map<string, ResolvedFontMeta>();
        for (const fontId of Object.keys(content.styles ?? {})) {
          resolveFontMeta(page, fontId, fontMetaCache);
        }
        const tokens: TextToken[] = [];

        for (const item of content.items) {
          if (!isTextItem(item)) {
            continue;
          }

          const hasLeadingSpace = /^\s/.test(item.str);
          const hasTrailingSpace = /\s$/.test(item.str);
          const trimmed = item.str.trim();
          if (trimmed.length === 0) {
            continue;
          }

          const scaleX = item.transform[0] ?? 0;
          const skewY = item.transform[1] ?? 0;
          const skewX = item.transform[2] ?? 0;
          const scaleY = item.transform[3] ?? 0;
          const tx = item.transform[4] ?? 0;
          const ty = item.transform[5] ?? 0;

          // Filter rotated 90/180/270-degree margin text while keeping oblique/italic text (skewY === 0).
          if (scaleX <= 0 || Math.abs(skewY) > Math.abs(scaleX) * 0.25) {
            continue;
          }

          const verticalHeight = Math.hypot(skewX, scaleY);
          const rawHeight = Math.abs(typeof item.height === 'number' ? item.height : 0);
          const fallbackHeight = rawHeight > 0 ? rawHeight : Math.hypot(scaleX, skewY);
          const height = verticalHeight > 0 ? verticalHeight : fallbackHeight;

          const fontId = typeof item.fontName === 'string' ? item.fontName : '';
          const fontMeta = resolveFontMeta(page, fontId, fontMetaCache);

          tokens.push({
            text: trimmed,
            x: tx,
            y: ty,
            width: Math.max(0, typeof item.width === 'number' ? item.width : 0),
            height,
            fontName: fontMeta.resolvedName,
            hasLeadingSpace,
            hasTrailingSpace,
            isBold: fontMeta.isBold,
          });
        }

        yield {
          pageNumber,
          width: viewport.width,
          height: viewport.height,
          tokens,
        };
      } finally {
        page.cleanup();
      }
    }
  } finally {
    await doc.destroy();
  }
}
