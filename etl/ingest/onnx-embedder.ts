import { NomicDocumentInput, NomicQueryInput } from '../chunks/chunk.schema';
import {
  ChunkEmbedder,
  NOMIC_EMBEDDING_DIMENSIONS,
  NOMIC_EMBEDDING_MODEL,
} from './ingest.types';

export interface FeatureExtractionTensor {
  readonly data: ArrayLike<number>;
  readonly dims?: readonly number[];
}

export type FeatureExtractionRunner = (
  inputs: string | string[],
  options: { pooling: 'mean'; normalize: boolean },
) => Promise<FeatureExtractionTensor>;

export type OnnxPipelineFactory = (
  task: 'feature-extraction',
  model: string,
  options?: { dtype?: string },
) => Promise<FeatureExtractionRunner>;

export interface OnnxNomicEmbedderOptions {
  readonly dtype?: string;
  readonly batchSize?: number;
  readonly modelName?: string;
  readonly dimensions?: number;
  readonly pipelineFactory?: OnnxPipelineFactory;
}

type TransformersModule = {
  pipeline: OnnxPipelineFactory;
};

// Keep native ESM dynamic import so CommonJS compilation in etl/tsconfig.json never uses require().
const loadTransformersModule = new Function(
  'specifier',
  'return import(specifier);',
) as (specifier: string) => Promise<TransformersModule>;

function sliceTensorVectors(
  output: FeatureExtractionTensor,
  expectedCount: number,
  expectedDims: number,
): Float32Array[] {
  const expectedTotal = expectedCount * expectedDims;
  if (!output?.data || output.data.length !== expectedTotal) {
    throw new Error(
      `Unexpected ONNX embedding tensor length: expected ${expectedTotal}, got ${output?.data?.length ?? 0}`,
    );
  }

  const vectors: Float32Array[] = [];
  for (let row = 0; row < expectedCount; row++) {
    const start = row * expectedDims;
    const vector = new Float32Array(expectedDims);
    for (let col = 0; col < expectedDims; col++) {
      const value = output.data[start + col];
      if (!Number.isFinite(value)) {
        throw new Error(`Non-finite embedding value at row ${row}, dim ${col}`);
      }
      vector[col] = value;
    }
    vectors.push(vector);
  }
  return vectors;
}

/**
 * Lazy singleton in-process ONNX embedder running nomic-ai/nomic-embed-text-v1.5 (768d)
 * in bounded batches to keep heap memory flat across large corpora.
 */
export class OnnxNomicEmbedder implements ChunkEmbedder {
  readonly modelName: string;
  readonly dimensions: number;
  private readonly dtype: string;
  private readonly batchSize: number;
  private readonly pipelineFactory?: OnnxPipelineFactory;
  private runnerPromise: Promise<FeatureExtractionRunner> | null = null;

  constructor(options?: OnnxNomicEmbedderOptions) {
    this.modelName = options?.modelName ?? NOMIC_EMBEDDING_MODEL;
    this.dimensions = options?.dimensions ?? NOMIC_EMBEDDING_DIMENSIONS;
    this.dtype = options?.dtype ?? process.env.ONNX_EMBEDDING_DTYPE ?? 'q8';
    this.batchSize = options?.batchSize ?? 8;
    this.pipelineFactory = options?.pipelineFactory;

    if (!Number.isInteger(this.batchSize) || this.batchSize <= 0) {
      throw new RangeError(`batchSize must be a positive integer, received ${this.batchSize}`);
    }
  }

  private getRunner(): Promise<FeatureExtractionRunner> {
    if (this.runnerPromise === null) {
      const factoryPromise = this.pipelineFactory
        ? this.pipelineFactory('feature-extraction', this.modelName, { dtype: this.dtype })
        : loadTransformersModule('@huggingface/transformers').then((mod) =>
            mod.pipeline('feature-extraction', this.modelName, { dtype: this.dtype }),
          );
      this.runnerPromise = factoryPromise.catch((error: unknown) => {
        this.runnerPromise = null;
        throw error;
      });
    }
    return this.runnerPromise;
  }

  async embedDocumentBatch(
    inputs: readonly NomicDocumentInput[],
  ): Promise<readonly Float32Array[]> {
    if (inputs.length === 0) {
      return Object.freeze([]);
    }

    const runner = await this.getRunner();
    const vectors: Float32Array[] = [];

    for (let i = 0; i < inputs.length; i += this.batchSize) {
      const slice = inputs.slice(i, i + this.batchSize);
      const output = await runner(slice, { pooling: 'mean', normalize: true });
      vectors.push(...sliceTensorVectors(output, slice.length, this.dimensions));
    }

    return Object.freeze(vectors);
  }

  async embedQuery(input: NomicQueryInput): Promise<Float32Array> {
    const runner = await this.getRunner();
    const output = await runner([input], { pooling: 'mean', normalize: true });
    const [vector] = sliceTensorVectors(output, 1, this.dimensions);
    return vector;
  }
}
