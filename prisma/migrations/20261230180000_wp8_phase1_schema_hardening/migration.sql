-- 1. Purge all synthetic and swapped fund_symbol values prior to Phase 3 official ticker registry
UPDATE "DocumentChunk" SET "fund_symbol" = NULL WHERE "fund_symbol" IS NOT NULL;
UPDATE "FundMonthlyMetric" SET "fund_symbol" = NULL WHERE "fund_symbol" IS NOT NULL;

-- 2. Drop unused legacy Document.content column
ALTER TABLE "Document" DROP COLUMN IF EXISTS "content";

-- 3. Change DocumentChunk.chunk_type default so generic API uploads are never mislabeled
ALTER TABLE "DocumentChunk"
  ALTER COLUMN "chunk_type" SET DEFAULT 'GENERIC_DOCUMENT';

-- 4. Enforce non-null fund_name on FundMonthlyMetric and foreign-key cascade to Document(fileHash)
ALTER TABLE "FundMonthlyMetric"
  ALTER COLUMN "fund_name" SET NOT NULL;

ALTER TABLE "FundMonthlyMetric"
  DROP CONSTRAINT IF EXISTS "FundMonthlyMetric_source_sha256_fkey";
ALTER TABLE "FundMonthlyMetric"
  ADD CONSTRAINT "FundMonthlyMetric_source_sha256_fkey"
  FOREIGN KEY ("source_sha256") REFERENCES "Document"("fileHash")
  ON DELETE CASCADE ON UPDATE CASCADE;

-- 5. Add PostgreSQL CHECK constraints on DocumentChunk
ALTER TABLE "DocumentChunk"
  DROP CONSTRAINT IF EXISTS "DocumentChunk_chunk_type_check",
  DROP CONSTRAINT IF EXISTS "DocumentChunk_page_number_check",
  DROP CONSTRAINT IF EXISTS "DocumentChunk_factsheet_fund_name_check",
  DROP CONSTRAINT IF EXISTS "DocumentChunk_period_format_check";

ALTER TABLE "DocumentChunk"
  ADD CONSTRAINT "DocumentChunk_chunk_type_check"
    CHECK ("chunk_type" IN ('FUND_FACTSHEET', 'MARKET_COMMENTARY', 'GENERIC_DOCUMENT')),
  ADD CONSTRAINT "DocumentChunk_page_number_check"
    CHECK ("page_number" IS NULL OR "page_number" > 0),
  ADD CONSTRAINT "DocumentChunk_factsheet_fund_name_check"
    CHECK ("chunk_type" <> 'FUND_FACTSHEET' OR ("fund_name" IS NOT NULL AND btrim("fund_name") <> '')),
  ADD CONSTRAINT "DocumentChunk_period_format_check"
    CHECK ("period" IS NULL OR "period" ~ '^\d{4}-(0[1-9]|1[0-2])$');

-- 6. Add PostgreSQL CHECK constraints on FundMonthlyMetric
ALTER TABLE "FundMonthlyMetric"
  DROP CONSTRAINT IF EXISTS "FundMonthlyMetric_period_month_check",
  DROP CONSTRAINT IF EXISTS "FundMonthlyMetric_period_year_check",
  DROP CONSTRAINT IF EXISTS "FundMonthlyMetric_page_number_check",
  DROP CONSTRAINT IF EXISTS "FundMonthlyMetric_fund_name_check";

ALTER TABLE "FundMonthlyMetric"
  ADD CONSTRAINT "FundMonthlyMetric_period_month_check"
    CHECK ("period_month" BETWEEN 1 AND 12),
  ADD CONSTRAINT "FundMonthlyMetric_period_year_check"
    CHECK ("period_year" BETWEEN 2020 AND 2035),
  ADD CONSTRAINT "FundMonthlyMetric_page_number_check"
    CHECK ("page_number" > 0),
  ADD CONSTRAINT "FundMonthlyMetric_fund_name_check"
    CHECK (btrim("fund_name") <> '');
