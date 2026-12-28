import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { EmbeddingResult, IEmbeddingProvider } from '../interfaces/embedding-provider.interface';

const DOCUMENT_PREFIX = 'search_document: ';
const QUERY_PREFIX = 'search_query: ';
const DEFAULT_BATCH_SIZE = 8;

interface FeatureExtractionTensor {
    readonly data: ArrayLike<number>;
    readonly dims?: readonly number[];
}

type FeatureExtractionPipeline = (
    inputs: string | string[],
    options: { pooling: 'mean'; normalize: boolean },
) => Promise<FeatureExtractionTensor>;

type TransformersModule = {
    pipeline: (
        task: 'feature-extraction',
        model: string,
        options?: { dtype?: string },
    ) => Promise<FeatureExtractionPipeline>;
};

// Keep native ESM dynamic import so CommonJS compilation never calls require() on @huggingface/transformers.
const loadTransformersModule = new Function(
    'specifier',
    'return import(specifier);',
) as (specifier: string) => Promise<TransformersModule>;

function ensurePrefix(text: string, prefix: string): string {
    const trimmed = text.trim();
    if (trimmed.length === 0) {
        throw new Error('Cannot embed empty text.');
    }
    return trimmed.startsWith(prefix) ? trimmed : `${prefix}${trimmed}`;
}

function extractMatrixRows(
    output: FeatureExtractionTensor,
    expectedCount: number,
    expectedDims: number,
): number[][] {
    const expectedTotal = expectedCount * expectedDims;
    if (!output?.data || output.data.length !== expectedTotal) {
        throw new Error(
            `Unexpected ONNX embedding tensor length: expected ${expectedTotal}, got ${output?.data?.length ?? 0}`,
        );
    }

    const rows: number[][] = [];
    for (let row = 0; row < expectedCount; row++) {
        const offset = row * expectedDims;
        const vector = new Array<number>(expectedDims);
        for (let col = 0; col < expectedDims; col++) {
            const value = output.data[offset + col];
            if (!Number.isFinite(value)) {
                throw new Error(`Non-finite embedding value at row ${row}, dim ${col}`);
            }
            vector[col] = value;
        }
        rows.push(vector);
    }
    return rows;
}

@Injectable()
export class OnnxNomicEmbeddingProvider implements IEmbeddingProvider {
    private readonly logger = new Logger(OnnxNomicEmbeddingProvider.name);
    readonly modelName = 'nomic-ai/nomic-embed-text-v1.5';
    readonly dimensions = 768;

    private readonly dtype: string;
    private pipelinePromise: Promise<FeatureExtractionPipeline> | null = null;

    constructor(private readonly configService: ConfigService) {
        this.dtype = this.configService.get<string>('ONNX_EMBEDDING_DTYPE') || 'q8';
    }

    private getPipeline(): Promise<FeatureExtractionPipeline> {
        if (this.pipelinePromise === null) {
            this.logger.log(`Initializing in-process ONNX model: ${this.modelName} (dtype=${this.dtype})`);
            this.pipelinePromise = loadTransformersModule('@huggingface/transformers')
                .then((mod) => mod.pipeline('feature-extraction', this.modelName, { dtype: this.dtype }))
                .catch((error: unknown) => {
                    this.pipelinePromise = null;
                    throw error;
                });
        }
        return this.pipelinePromise;
    }

    async embedText(text: string): Promise<EmbeddingResult> {
        const [result] = await this.embedBatch([text]);
        return result;
    }

    async embedQuery(text: string): Promise<EmbeddingResult> {
        const formatted = ensurePrefix(text, QUERY_PREFIX);
        const extractor = await this.getPipeline();
        const output = await extractor([formatted], { pooling: 'mean', normalize: true });
        const [vector] = extractMatrixRows(output, 1, this.dimensions);
        return {
            embedding: vector,
            dimensions: this.dimensions,
            model: this.modelName,
        };
    }

    async embedBatch(texts: string[]): Promise<EmbeddingResult[]> {
        if (texts.length === 0) {
            return [];
        }

        const formatted = texts.map((text) => ensurePrefix(text, DOCUMENT_PREFIX));
        const extractor = await this.getPipeline();
        const results: EmbeddingResult[] = [];

        for (let i = 0; i < formatted.length; i += DEFAULT_BATCH_SIZE) {
            const slice = formatted.slice(i, i + DEFAULT_BATCH_SIZE);
            const output = await extractor(slice, { pooling: 'mean', normalize: true });
            const vectors = extractMatrixRows(output, slice.length, this.dimensions);
            for (const vector of vectors) {
                results.push({
                    embedding: vector,
                    dimensions: this.dimensions,
                    model: this.modelName,
                });
            }
        }

        return results;
    }
}
