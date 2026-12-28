-- Clean up unused legacy tables, column, foreign key, and enums
ALTER TABLE "Document" DROP CONSTRAINT IF EXISTS "Document_userId_fkey";
ALTER TABLE "Document" DROP COLUMN IF EXISTS "userId";
DROP TABLE IF EXISTS "adr_vectors";
DROP TABLE IF EXISTS "SystemLog";
DROP TABLE IF EXISTS "User";
DROP TYPE IF EXISTS "ADRCategory";
DROP TYPE IF EXISTS "IngestionStatus";

-- Extend DocumentChunk with nullable/defaulted mutual-fund provenance fields
ALTER TABLE "DocumentChunk"
  ADD COLUMN IF NOT EXISTS "tenant_id" TEXT NOT NULL DEFAULT 'public',
  ADD COLUMN IF NOT EXISTS "chunk_type" TEXT NOT NULL DEFAULT 'FUND_FACTSHEET',
  ADD COLUMN IF NOT EXISTS "amc" TEXT,
  ADD COLUMN IF NOT EXISTS "fund_name" TEXT,
  ADD COLUMN IF NOT EXISTS "fund_symbol" TEXT,
  ADD COLUMN IF NOT EXISTS "period" TEXT,
  ADD COLUMN IF NOT EXISTS "filename" TEXT,
  ADD COLUMN IF NOT EXISTS "page_number" INTEGER,
  ADD COLUMN IF NOT EXISTS "source_url" TEXT,
  ADD COLUMN IF NOT EXISTS "source_sha256" TEXT,
  ADD COLUMN IF NOT EXISTS "part_index" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "total_parts" INTEGER NOT NULL DEFAULT 1;

-- Idempotency and query indexes on DocumentChunk
CREATE UNIQUE INDEX IF NOT EXISTS "DocumentChunk_documentId_chunkIndex_key"
ON "DocumentChunk"("documentId", "chunkIndex");

CREATE INDEX IF NOT EXISTS "DocumentChunk_amc_period_idx"
ON "DocumentChunk"("amc", "period");

CREATE INDEX IF NOT EXISTS "DocumentChunk_fund_symbol_period_idx"
ON "DocumentChunk"("fund_symbol", "period");

CREATE INDEX IF NOT EXISTS "DocumentChunk_source_sha256_idx"
ON "DocumentChunk"("source_sha256");

-- Create structured relational table for extracted fund metrics
CREATE TABLE IF NOT EXISTS "FundMonthlyMetric" (
  "id" TEXT NOT NULL,
  "tenant_id" TEXT NOT NULL DEFAULT 'public',
  "amc" TEXT NOT NULL,
  "fund_name" TEXT,
  "fund_symbol" TEXT,
  "period_year" INTEGER NOT NULL,
  "period_month" INTEGER NOT NULL,
  "section" TEXT NOT NULL,
  "metric_key" TEXT NOT NULL,
  "raw_label" TEXT NOT NULL,
  "raw_value" TEXT NOT NULL,
  "numeric_value" DOUBLE PRECISION,
  "unit" TEXT NOT NULL,
  "source_url" TEXT NOT NULL,
  "local_path" TEXT NOT NULL,
  "filename" TEXT NOT NULL,
  "source_sha256" TEXT NOT NULL,
  "page_number" INTEGER NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,

  CONSTRAINT "FundMonthlyMetric_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "fund_metric_idempotency_key"
ON "FundMonthlyMetric"("tenant_id", "source_sha256", "page_number", "section", "metric_key");

CREATE INDEX IF NOT EXISTS "FundMonthlyMetric_amc_period_year_period_month_idx"
ON "FundMonthlyMetric"("amc", "period_year", "period_month");

CREATE INDEX IF NOT EXISTS "FundMonthlyMetric_fund_symbol_period_year_period_month_idx"
ON "FundMonthlyMetric"("fund_symbol", "period_year", "period_month");

CREATE INDEX IF NOT EXISTS "FundMonthlyMetric_source_sha256_idx"
ON "FundMonthlyMetric"("source_sha256");

-- Ensure pgvector extension, 768d partial HNSW index, and GIN FTS index exist
CREATE EXTENSION IF NOT EXISTS vector;

CREATE INDEX IF NOT EXISTS "DocumentChunk_embedding_hnsw_768_idx"
ON "DocumentChunk"
USING hnsw (((embedding)::vector(768)) vector_cosine_ops)
WITH (m = 16, ef_construction = 64)
WHERE (vector_dims(embedding) = 768);

CREATE INDEX IF NOT EXISTS "DocumentChunk_text_fts_idx"
ON "DocumentChunk"
USING gin (to_tsvector('english', text));
