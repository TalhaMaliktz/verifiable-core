import { Job } from 'bullmq';

jest.mock('fs/promises', () => ({
  unlink: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('./ingestion.service', () => ({
  IngestionService: class IngestionService {},
}));
jest.mock(
  'src/prisma/prisma.service',
  () => ({
    PrismaService: class PrismaService {},
  }),
  { virtual: true },
);
jest.mock(
  'src/embedding/embedding.factory',
  () => ({
    EmbeddingFactory: class EmbeddingFactory {},
  }),
  { virtual: true },
);

import { IngestionProcessor } from './ingestion.processor';
import type { IngestionService } from './ingestion.service';
import type { PrismaService } from 'src/prisma/prisma.service';
import type { EmbeddingFactory } from 'src/embedding/embedding.factory';

function sqlFragmentsToText(queryArg: unknown): string {
  if (Array.isArray(queryArg)) {
    return queryArg.join(' ');
  }
  return String(queryArg);
}

describe('IngestionProcessor', () => {
  const makeMocks = () => {
    const tx = {
      $executeRaw: jest.fn().mockResolvedValue(1),
      documentChunk: {
        deleteMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      document: {
        update: jest.fn().mockResolvedValue({ id: 'doc-1', status: 'COMPLETED' }),
      },
    };

    const prisma = {
      document: {
        update: jest.fn().mockResolvedValue({ id: 'doc-1', status: 'PROCESSING' }),
        findUnique: jest.fn().mockResolvedValue({ id: 'doc-1', status: 'COMPLETED' }),
      },
      $transaction: jest.fn(async (callback: (client: typeof tx) => Promise<void>) => {
        await callback(tx);
      }),
    };

    const ingestionService = {
      extractText: jest.fn().mockResolvedValue('Paragraph one about mutual funds.'),
    };

    const provider = {
      modelName: 'nomic-ai/nomic-embed-text-v1.5',
      dimensions: 768,
      embedText: jest.fn().mockResolvedValue({
        embedding: [0.1, 0.2, 0.3],
        dimensions: 3,
      }),
    };

    const embeddingFactory = {
      getProvider: jest.fn().mockReturnValue(provider),
    };

    const processor = new IngestionProcessor(
      ingestionService as unknown as IngestionService,
      prisma as unknown as PrismaService,
      embeddingFactory as unknown as EmbeddingFactory,
    );

    return { processor, prisma, tx, provider, ingestionService };
  };

  it('embeds outside the transaction, upserts GENERIC_DOCUMENT chunks with ON CONFLICT, prunes stale tail chunks, and omits Document.content', async () => {
    const { processor, prisma, tx, provider } = makeMocks();
    const callOrder: string[] = [];

    provider.embedText.mockImplementation(async () => {
      callOrder.push('embed');
      return { embedding: [0.1, 0.2, 0.3], dimensions: 3 };
    });
    prisma.$transaction.mockImplementation(async (callback: (client: typeof tx) => Promise<void>) => {
      callOrder.push('tx-start');
      await callback(tx);
      callOrder.push('tx-end');
    });

    const job = {
      id: 'job-1',
      attemptsMade: 0,
      opts: { attempts: 3 },
      data: {
        storagePath: '/tmp/sample.txt',
        documentId: 'doc-1',
      },
    } as Job<{ storagePath: string; documentId: string }>;

    const result = await processor.process(job);

    expect(result).toEqual({
      status: 'success',
      chunksGenerated: 1,
      modelUsed: 'nomic-ai/nomic-embed-text-v1.5',
    });
    expect(callOrder).toEqual(['embed', 'tx-start', 'tx-end']);
    expect(tx.$executeRaw).toHaveBeenCalledTimes(1);

    const executedSql = sqlFragmentsToText(tx.$executeRaw.mock.calls[0][0]);
    expect(executedSql).toContain("'GENERIC_DOCUMENT'");
    expect(executedSql).toContain('ON CONFLICT ("documentId", "chunkIndex")');
    expect(executedSql).toContain('DO UPDATE SET');
    expect(tx.documentChunk.deleteMany).toHaveBeenCalledWith({
      where: {
        documentId: 'doc-1',
        chunkIndex: { gte: 1 },
      },
    });

    expect(tx.document.update).toHaveBeenCalledWith({
      where: { id: 'doc-1' },
      data: {
        status: 'COMPLETED',
        errorMessage: null,
      },
    });
    const completedData = tx.document.update.mock.calls[0][0].data as Record<string, unknown>;
    expect('content' in completedData).toBe(false);
  });

  it('completes retries idempotently when the same job runs twice', async () => {
    const { processor, tx, ingestionService } = makeMocks();
    ingestionService.extractText.mockResolvedValue('Retry safe upload text.');

    const job = {
      id: 'job-2',
      attemptsMade: 1,
      opts: { attempts: 3 },
      data: {
        storagePath: '/tmp/retry.txt',
        documentId: 'doc-2',
      },
    } as Job<{ storagePath: string; documentId: string }>;

    await processor.process(job);
    await processor.process(job);

    expect(tx.$executeRaw).toHaveBeenCalledTimes(2);
    for (const call of tx.$executeRaw.mock.calls) {
      const sql = sqlFragmentsToText(call[0]);
      expect(sql).toContain('ON CONFLICT ("documentId", "chunkIndex")');
      expect(sql).toContain('DO UPDATE SET');
    }
    expect(tx.documentChunk.deleteMany).toHaveBeenCalledTimes(2);
  });
});
