-- Phase 5: encrypted vault backups (doc 4.7 / 8.2 / 9.8), superadmin-assisted
-- recovery requests (doc 4.8) and the recovery policy column.
-- Generated with: prisma migrate diff --from-schema <previous schema> --to-schema prisma/schema.prisma --script
-- then hand-edited (HAND-EDITED block at the end): CHECK constraints.
-- Additive only: no existing object is changed or dropped.
-- CreateEnum
CREATE TYPE "recovery_request_status" AS ENUM ('pending', 'approved', 'rejected', 'expired', 'completed', 'cancelled');

-- AlterTable
ALTER TABLE "security_policies" ADD COLUMN     "recovery_policy" JSONB NOT NULL DEFAULT '{}';

-- CreateTable
CREATE TABLE "vault_backups" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "ciphertext" BYTEA NOT NULL,
    "wrapped_vault_key" BYTEA NOT NULL,
    "kdf" JSONB NOT NULL,
    "cipher" TEXT NOT NULL,
    "format_version" INTEGER NOT NULL,
    "created_by_device_id" UUID,
    "size_bytes" INTEGER NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "vault_backups_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "recovery_requests" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "status" "recovery_request_status" NOT NULL DEFAULT 'pending',
    "requested_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "delay_until" TIMESTAMPTZ(3) NOT NULL,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "reason" TEXT,
    "notes" TEXT,
    "decided_by" UUID,
    "decided_at" TIMESTAMPTZ(3),
    "ip" INET,
    "cancel_token_hash" TEXT NOT NULL,
    "ticket_hash" TEXT,
    "ticket_expires_at" TIMESTAMPTZ(3),
    "completed_at" TIMESTAMPTZ(3),
    "cancelled_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "recovery_requests_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "vault_backups_user_id_version_desc_key" ON "vault_backups"("user_id", "version" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "recovery_requests_cancel_token_hash_key" ON "recovery_requests"("cancel_token_hash");

-- CreateIndex
CREATE UNIQUE INDEX "recovery_requests_ticket_hash_key" ON "recovery_requests"("ticket_hash");

-- CreateIndex
CREATE INDEX "recovery_requests_status_requested_at_idx" ON "recovery_requests"("status", "requested_at" DESC);

-- CreateIndex
CREATE INDEX "recovery_requests_user_id_requested_at_idx" ON "recovery_requests"("user_id", "requested_at" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "recovery_requests_one_open_per_user" ON "recovery_requests"("user_id") WHERE (status IN ('pending', 'approved'));

-- AddForeignKey
ALTER TABLE "vault_backups" ADD CONSTRAINT "vault_backups_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vault_backups" ADD CONSTRAINT "vault_backups_created_by_device_id_fkey" FOREIGN KEY ("created_by_device_id") REFERENCES "devices"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "recovery_requests" ADD CONSTRAINT "recovery_requests_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "recovery_requests" ADD CONSTRAINT "recovery_requests_decided_by_fkey" FOREIGN KEY ("decided_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- HAND-EDITED: sanity constraints Prisma cannot express.
ALTER TABLE "vault_backups"
    ADD CONSTRAINT "vault_backups_version_positive" CHECK ("version" >= 1),
    ADD CONSTRAINT "vault_backups_size_positive" CHECK ("size_bytes" > 0),
    ADD CONSTRAINT "vault_backups_size_matches" CHECK ("size_bytes" = octet_length("ciphertext"));
ALTER TABLE "recovery_requests"
    ADD CONSTRAINT "recovery_requests_delay_after_request" CHECK ("delay_until" >= "requested_at"),
    ADD CONSTRAINT "recovery_requests_ticket_consistent" CHECK (("ticket_hash" IS NULL) = ("ticket_expires_at" IS NULL));
