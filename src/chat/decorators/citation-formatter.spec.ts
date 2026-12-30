import {
  CitationSchema,
  CitationValidationError,
  MARKET_COMMENTARY_FUND_LABEL,
  validateAndFormatCitations,
} from '../dto/citation.dto';
import {
  GeneratedAnswer,
  IAnswerGenerator,
} from '../interfaces/answer-generator.interface';
import { FusedChunk } from '../interfaces/search-chunks.interface';
import { CitationFormatterDecorator } from './citation-formatter.decorator';

function makeChunk(overrides: Partial<FusedChunk> = {}): FusedChunk {
  return {
    id: 'chunk-1',
    documentId: 'doc-1',
    documentTitle: 'Meezan-FMR-Oct-2025.pdf',
    chunkIndex: 0,
    chunkType: 'FUND_FACTSHEET',
    text: 'Monthly return was 1.85%.',
    amc: 'Al Meezan Investment Management',
    fundName: 'Meezan Islamic Fund',
    fundSymbol: 'MIF',
    period: '2025-10',
    filename: 'Meezan-FMR-Oct-2025.pdf',
    pageNumber: 4,
    sourceUrl: 'https://www.almeezangroup.com/reports/Meezan-FMR-Oct-2025.pdf',
    rrfScore: 0.032787,
    ...overrides,
  };
}

function makeFrozenBaseAnswer(query: string, answer: string): GeneratedAnswer {
  return Object.freeze({
    query,
    answer,
    sourcesUsed: 0,
    citations: Object.freeze([]),
    formattedCitations: Object.freeze([]),
  });
}

describe('CitationFormatterDecorator & validateAndFormatCitations', () => {
  it('formats a valid FUND_FACTSHEET chunk with fundSymbol into structured and readable citations', async () => {
    const baseAnswer = makeFrozenBaseAnswer('What was the return?', 'The return was 1.85%.');
    const inner: IAnswerGenerator = {
      generate: jest.fn().mockResolvedValue(baseAnswer),
    };
    const decorator = new CitationFormatterDecorator(inner);

    const result = await decorator.generate({
      query: 'What was the return?',
      chunks: [makeChunk()],
    });

    expect(inner.generate).toHaveBeenCalledTimes(1);
    expect(result.sourcesUsed).toBe(1);
    expect(result.answer).toBe('The return was 1.85%.');
    expect(result.citations).toHaveLength(1);
    expect(result.citations[0]).toEqual({
      documentId: 'doc-1',
      documentTitle: 'Meezan-FMR-Oct-2025.pdf',
      chunkIndex: 0,
      rrfScore: 0.032787,
      amc: 'Al Meezan Investment Management',
      fundName: 'Meezan Islamic Fund',
      fundSymbol: 'MIF',
      period: '2025-10',
      filename: 'Meezan-FMR-Oct-2025.pdf',
      pageNumber: 4,
      sourceUrl: 'https://www.almeezangroup.com/reports/Meezan-FMR-Oct-2025.pdf',
      formattedLine:
        '[1] Al Meezan Investment Management — Meezan Islamic Fund (MIF) | 2025-10 | Meezan-FMR-Oct-2025.pdf, p. 4 | https://www.almeezangroup.com/reports/Meezan-FMR-Oct-2025.pdf',
    });
    expect(result.formattedCitations).toEqual([result.citations[0].formattedLine]);
    expect(() => CitationSchema.parse(result.citations[0])).not.toThrow();
  });

  it.each([null, undefined, '', '   '])(
    'falls back cleanly without parentheses when fundSymbol is %p',
    (fundSymbol) => {
      const citations = validateAndFormatCitations([
        makeChunk({ fundSymbol }),
      ]);

      expect(citations).toHaveLength(1);
      expect(citations[0].fundSymbol).toBeNull();
      expect(citations[0].amc).toBe('Al Meezan Investment Management');
      expect(citations[0].fundName).toBe('Meezan Islamic Fund');
      expect(citations[0].period).toBe('2025-10');
      expect(citations[0].filename).toBe('Meezan-FMR-Oct-2025.pdf');
      expect(citations[0].pageNumber).toBe(4);
      expect(citations[0].sourceUrl).toBe(
        'https://www.almeezangroup.com/reports/Meezan-FMR-Oct-2025.pdf',
      );
      expect(citations[0].formattedLine).toBe(
        '[1] Al Meezan Investment Management — Meezan Islamic Fund | 2025-10 | Meezan-FMR-Oct-2025.pdf, p. 4 | https://www.almeezangroup.com/reports/Meezan-FMR-Oct-2025.pdf',
      );
      expect(citations[0].formattedLine).not.toContain('()');
    },
  );

  it('resolves fundName to "Market Commentary" for MARKET_COMMENTARY chunks with null fundName', () => {
    const citations = validateAndFormatCitations([
      makeChunk({
        id: 'commentary-1',
        chunkType: 'MARKET_COMMENTARY',
        fundName: null,
        fundSymbol: null,
        pageNumber: 1,
      }),
    ]);

    expect(citations).toHaveLength(1);
    expect(citations[0].fundName).toBe(MARKET_COMMENTARY_FUND_LABEL);
    expect(citations[0].formattedLine).toContain('Market Commentary | 2025-10');
  });

  it('deduplicates split parts of the same (sourceUrl, filename, pageNumber) case-insensitively and keeps highest rank', async () => {
    const inner: IAnswerGenerator = {
      generate: jest.fn().mockResolvedValue(makeFrozenBaseAnswer('q', 'a')),
    };
    const decorator = new CitationFormatterDecorator(inner);

    const result = await decorator.generate({
      query: 'q',
      chunks: [
        makeChunk({
          id: 'part-1',
          chunkIndex: 3,
          filename: 'Meezan-FMR-Oct-2025.pdf',
          pageNumber: 4,
          rrfScore: 0.032,
        }),
        makeChunk({
          id: 'part-2',
          chunkIndex: 4,
          filename: 'meezan-fmr-oct-2025.PDF',
          pageNumber: 4,
          rrfScore: 0.015,
        }),
      ],
    });

    expect(result.sourcesUsed).toBe(1);
    expect(result.citations).toHaveLength(1);
    expect(result.citations[0].chunkIndex).toBe(3);
    expect(result.citations[0].rrfScore).toBe(0.032);
    expect(result.formattedCitations).toHaveLength(1);
  });

  it('preserves distinct AMC citations sharing the same generic filename and page number', () => {
    const citations = validateAndFormatCitations([
      makeChunk({
        id: 'abl-13',
        amc: 'ABL Asset Management',
        fundName: 'ABL Cash Fund',
        fundSymbol: null,
        period: '2024-03',
        filename: 'FMR-March-2024.pdf',
        pageNumber: 13,
        sourceUrl: 'https://ablfunds.com/wp-content/uploads/FMR-March-2024.pdf',
        rrfScore: 0.03,
      }),
      makeChunk({
        id: 'meezan-13',
        amc: 'Al Meezan Investment Management',
        fundName: 'Meezan Islamic Fund',
        fundSymbol: null,
        period: '2024-03',
        filename: 'FMR-March-2024.pdf',
        pageNumber: 13,
        sourceUrl: 'https://www.almeezangroup.com/reports/FMR-March-2024.pdf',
        rrfScore: 0.02,
      }),
    ]);

    expect(citations).toHaveLength(2);
    expect(citations[0].formattedLine.startsWith('[1] ABL Asset Management')).toBe(true);
    expect(citations[1].formattedLine.startsWith('[2] Al Meezan Investment Management')).toBe(true);
  });

  it('validates every chunk BEFORE deduplication so a corrupt Part 2/2 fails loudly without calling inner generator', async () => {
    const inner: IAnswerGenerator = {
      generate: jest.fn().mockResolvedValue(makeFrozenBaseAnswer('q', 'a')),
    };
    const decorator = new CitationFormatterDecorator(inner);

    await expect(
      decorator.generate({
        query: 'q',
        chunks: [
          makeChunk({ id: 'part-1', chunkIndex: 0 }),
          makeChunk({ id: 'part-2', chunkIndex: 1, sourceUrl: null }),
        ],
      }),
    ).rejects.toThrow(CitationValidationError);

    expect(inner.generate).not.toHaveBeenCalled();
  });

  it.each([
    ['amc is null', { amc: null }, 'amc'],
    ['amc is empty', { amc: '' }, 'amc'],
    ['amc is whitespace', { amc: '   ' }, 'amc'],
    ['fundName is null on FUND_FACTSHEET', { fundName: null, chunkType: 'FUND_FACTSHEET' }, 'fundName'],
    ['fundName is empty on FUND_FACTSHEET', { fundName: '', chunkType: 'FUND_FACTSHEET' }, 'fundName'],
    ['fundName is whitespace on FUND_FACTSHEET', { fundName: '   ', chunkType: 'FUND_FACTSHEET' }, 'fundName'],
    ['fundName is null on unknown chunkType', { fundName: null, chunkType: null }, 'fundName'],
    ['fundName is empty on MARKET_COMMENTARY', { fundName: '', chunkType: 'MARKET_COMMENTARY' }, 'fundName'],
    ['period is null', { period: null }, 'period'],
    ['period is empty', { period: '' }, 'period'],
    ['period is whitespace', { period: '   ' }, 'period'],
    ['period month is 13', { period: '2025-13' }, 'period'],
    ['period uses month word', { period: 'Oct-2025' }, 'period'],
    ['filename is null', { filename: null }, 'filename'],
    ['filename is empty', { filename: '' }, 'filename'],
    ['filename is whitespace', { filename: '   ' }, 'filename'],
    ['pageNumber is null', { pageNumber: null }, 'pageNumber'],
    ['pageNumber is 0', { pageNumber: 0 }, 'pageNumber'],
    ['pageNumber is negative', { pageNumber: -2 }, 'pageNumber'],
    ['pageNumber is fractional', { pageNumber: 1.5 }, 'pageNumber'],
    ['sourceUrl is null', { sourceUrl: null }, 'sourceUrl'],
    ['sourceUrl is empty', { sourceUrl: '' }, 'sourceUrl'],
    ['sourceUrl is whitespace', { sourceUrl: '   ' }, 'sourceUrl'],
    ['sourceUrl is invalid text', { sourceUrl: 'not-a-url' }, 'sourceUrl'],
    ['sourceUrl uses javascript scheme', { sourceUrl: 'javascript:alert(1)' }, 'sourceUrl'],
    ['sourceUrl uses ftp scheme', { sourceUrl: 'ftp://example.com/a.pdf' }, 'sourceUrl'],
    ['sourceUrl contains control char', { sourceUrl: 'https://example.com/a\nb.pdf' }, 'sourceUrl'],
  ])('throws CitationValidationError when %s without calling inner generator', async (_label, override, expectedPath) => {
    const inner: IAnswerGenerator = {
      generate: jest.fn().mockResolvedValue(makeFrozenBaseAnswer('q', 'a')),
    };
    const decorator = new CitationFormatterDecorator(inner);

    let caught: unknown;
    try {
      await decorator.generate({
        query: 'q',
        chunks: [makeChunk({ id: 'bad-chunk', ...override })],
      });
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(CitationValidationError);
    const validationError = caught as CitationValidationError;
    expect(validationError.chunkId).toBe('bad-chunk');
    expect(validationError.issues.some((issue) => issue.path === expectedPath)).toBe(true);
    expect(inner.generate).not.toHaveBeenCalled();
  });

  it('encodes literal spaces in sourceUrl without double-encoding %20', () => {
    const citations = validateAndFormatCitations([
      makeChunk({
        sourceUrl: 'https://example.com/my file%20oct.pdf',
      }),
    ]);

    expect(citations[0].sourceUrl).toBe('https://example.com/my%20file%20oct.pdf');
    expect(citations[0].formattedLine).toContain('https://example.com/my%20file%20oct.pdf');
  });

  it('returns a new frozen answer object without mutating the inner generator output', async () => {
    const baseAnswer = makeFrozenBaseAnswer('q', 'original answer');
    const inner: IAnswerGenerator = {
      generate: jest.fn().mockResolvedValue(baseAnswer),
    };
    const decorator = new CitationFormatterDecorator(inner);

    const result = await decorator.generate({
      query: 'q',
      chunks: [makeChunk()],
    });

    expect(result).not.toBe(baseAnswer);
    expect(Object.isFrozen(result)).toBe(true);
    expect(Object.isFrozen(result.citations)).toBe(true);
    expect(Object.isFrozen(result.citations[0])).toBe(true);
    expect(Object.isFrozen(result.formattedCitations)).toBe(true);
    expect(baseAnswer.sourcesUsed).toBe(0);
    expect(baseAnswer.citations).toEqual([]);
    expect(baseAnswer.formattedCitations).toEqual([]);
  });

  it('passes through empty chunks with zero citations', async () => {
    const inner: IAnswerGenerator = {
      generate: jest.fn().mockResolvedValue(makeFrozenBaseAnswer('q', 'No data')),
    };
    const decorator = new CitationFormatterDecorator(inner);

    const result = await decorator.generate({ query: 'q', chunks: [] });

    expect(inner.generate).toHaveBeenCalledTimes(1);
    expect(result.sourcesUsed).toBe(0);
    expect(result.citations).toEqual([]);
    expect(result.formattedCitations).toEqual([]);
  });
});
