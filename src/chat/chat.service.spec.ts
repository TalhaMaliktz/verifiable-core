import { ConfigService } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import { EmbeddingFactory } from '../embedding/embedding.factory';
import { PrismaService } from '../prisma/prisma.service';
import { ChatService } from './chat.service';
import { CitationFormatterDecorator } from './decorators/citation-formatter.decorator';
import { CitationValidationError } from './dto/citation.dto';
import {
  ANSWER_GENERATOR,
  CORE_ANSWER_GENERATOR,
  IAnswerGenerator,
} from './interfaces/answer-generator.interface';
import { CandidateChunk } from './interfaces/search-chunks.interface';

function makeCandidate(overrides: Partial<CandidateChunk> = {}): CandidateChunk {
  return {
    id: 'chunk-1',
    documentId: 'doc-1',
    documentTitle: 'Meezan-FMR-Oct-2025.pdf',
    chunkIndex: 0,
    chunkType: 'FUND_FACTSHEET',
    text: 'Meezan Islamic Fund monthly return was 1.85%.',
    amc: 'Al Meezan Investment Management',
    fundName: 'Meezan Islamic Fund',
    fundSymbol: null,
    period: '2025-10',
    filename: 'Meezan-FMR-Oct-2025.pdf',
    pageNumber: 4,
    sourceUrl: 'https://www.almeezangroup.com/reports/Meezan-FMR-Oct-2025.pdf',
    ...overrides,
  };
}

function sqlFragmentsToText(queryArg: unknown): string {
  if (typeof queryArg === 'string') {
    return queryArg;
  }
  if (Array.isArray(queryArg)) {
    return queryArg.join(' ');
  }
  if (queryArg && typeof queryArg === 'object' && 'strings' in queryArg) {
    const strings = (queryArg as { strings: readonly string[] }).strings;
    return strings.join(' ');
  }
  return '';
}

describe('ChatService', () => {
  let service: ChatService;
  let capturedSql: string[];
  let denseRows: CandidateChunk[];
  let sparseRows: CandidateChunk[];
  let innerGenerator: jest.Mocked<IAnswerGenerator>;

  beforeEach(async () => {
    capturedSql = [];
    denseRows = [];
    sparseRows = [];

    const mockPrisma = {
      document: {
        findMany: jest.fn(),
      },
      $transaction: jest.fn(async (callback: (tx: unknown) => Promise<unknown>) => {
        const tx = {
          $executeRawUnsafe: jest.fn().mockResolvedValue(0),
          $queryRaw: jest.fn(async (...args: unknown[]) => {
            capturedSql.push(sqlFragmentsToText(args[0]));
            return denseRows;
          }),
        };
        return callback(tx);
      }),
      $queryRaw: jest.fn(async (...args: unknown[]) => {
        capturedSql.push(sqlFragmentsToText(args[0]));
        return sparseRows;
      }),
    };

    const mockEmbeddingFactory = {
      getProvider: jest.fn().mockReturnValue({
        modelName: 'nomic-ai/nomic-embed-text-v1.5',
        dimensions: 768,
        embedQuery: jest.fn().mockResolvedValue({
          embedding: new Array<number>(768).fill(0.01),
          dimensions: 768,
          model: 'nomic-ai/nomic-embed-text-v1.5',
        }),
        embedText: jest.fn(),
      }),
    };

    innerGenerator = {
      generate: jest.fn(async (input) =>
        Object.freeze({
          query: input.query,
          answer: 'Stubbed grounded answer.',
          sourcesUsed: 0,
          citations: Object.freeze([]),
          formattedCitations: Object.freeze([]),
        }),
      ),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        ChatService,
        { provide: ConfigService, useValue: { get: jest.fn() } },
        { provide: PrismaService, useValue: mockPrisma },
        { provide: EmbeddingFactory, useValue: mockEmbeddingFactory },
        { provide: CORE_ANSWER_GENERATOR, useValue: innerGenerator },
        CitationFormatterDecorator,
        { provide: ANSWER_GENERATOR, useExisting: CitationFormatterDecorator },
      ],
    }).compile();

    service = module.get<ChatService>(ChatService);
  });

  it('selects chunk_type and all 6 provenance columns, fuses via RRF, deduplicates pages, and returns formatted citations', async () => {
    denseRows = [
      makeCandidate({ id: 'c1', chunkIndex: 0, pageNumber: 4 }),
      makeCandidate({ id: 'c2', chunkIndex: 1, pageNumber: 4 }),
    ];
    sparseRows = [
      makeCandidate({ id: 'c1', chunkIndex: 0, pageNumber: 4 }),
      makeCandidate({
        id: 'c3',
        documentId: 'doc-2',
        documentTitle: 'ABL-FMR-Oct-2025.pdf',
        chunkIndex: 0,
        amc: 'ABL Asset Management',
        fundName: 'ABL Cash Fund',
        period: '2025-10',
        filename: 'ABL-FMR-Oct-2025.pdf',
        pageNumber: 2,
        sourceUrl: 'https://ablfunds.com/reports/ABL-FMR-Oct-2025.pdf',
      }),
    ];

    const result = await service.processChatRequest('Meezan Islamic Fund return');

    expect(capturedSql).toHaveLength(2);
    for (const sql of capturedSql) {
      expect(sql).toContain('c."chunk_type" AS "chunkType"');
      expect(sql).toContain('c.amc');
      expect(sql).toContain('c."fund_name" AS "fundName"');
      expect(sql).toContain('c."fund_symbol" AS "fundSymbol"');
      expect(sql).toContain('c.period');
      expect(sql).toContain('c.filename');
      expect(sql).toContain('c."page_number" AS "pageNumber"');
      expect(sql).toContain('c."source_url" AS "sourceUrl"');
    }

    expect(innerGenerator.generate).toHaveBeenCalledTimes(1);
    expect(result.sourcesUsed).toBe(2);
    expect(result.citations).toHaveLength(2);
    expect(result.formattedCitations).toHaveLength(2);
    expect(result.citations[0].amc).toBe('Al Meezan Investment Management');
    expect(result.citations[0].pageNumber).toBe(4);
    expect(result.citations[1].amc).toBe('ABL Asset Management');
    expect(result.citations[1].pageNumber).toBe(2);

    for (const citation of result.citations) {
      expect(citation.amc.length).toBeGreaterThan(0);
      expect(citation.fundName.length).toBeGreaterThan(0);
      expect(citation.period).toMatch(/^\d{4}-(0[1-9]|1[0-2])$/);
      expect(citation.filename.length).toBeGreaterThan(0);
      expect(citation.pageNumber).toBeGreaterThan(0);
      expect(citation.sourceUrl).toMatch(/^https?:\/\//);
      expect(citation.formattedLine.length).toBeGreaterThan(0);
    }
  });

  it('throws CitationValidationError loudly when PostgreSQL returns a legacy chunk missing amc and sourceUrl', async () => {
    denseRows = [
      makeCandidate({
        id: 'legacy-1',
        amc: null,
        sourceUrl: null,
      }),
    ];
    sparseRows = [];

    await expect(
      service.processChatRequest('legacy query'),
    ).rejects.toThrow(CitationValidationError);

    expect(innerGenerator.generate).not.toHaveBeenCalled();
  });

  it('returns an explicit refusal payload with zero citations when retrieval finds no chunks', async () => {
    denseRows = [];
    sparseRows = [];

    const result = await service.processChatRequest('unknown topic query');

    expect(result).toEqual({
      query: 'unknown topic query',
      answer: 'I do not have enough information in the selected documents to answer this question.',
      sourcesUsed: 0,
      citations: [],
      formattedCitations: [],
    });
    expect(innerGenerator.generate).not.toHaveBeenCalled();
  });
});
