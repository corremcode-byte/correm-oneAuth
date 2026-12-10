-- Phase 7: risk / abuse policy + App Attest key storage (additive only;
-- reviewed: no schema_v1 SQL-only object is touched).
-- AlterTable
ALTER TABLE "devices" ADD COLUMN     "app_attest_counter" INTEGER,
ADD COLUMN     "app_attest_public_key" TEXT;

-- AlterTable
ALTER TABLE "security_policies" ADD COLUMN     "risk_policy" JSONB NOT NULL DEFAULT '{}';
