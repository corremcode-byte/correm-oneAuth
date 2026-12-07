-- Schema v1 (research doc Section 8) + signing_keys (Key Service B11).
-- Generated with: prisma migrate diff --from-empty --to-schema prisma/schema.prisma --script
-- then hand-edited (see the HAND-EDITED blocks): audit_logs partitioning,
-- UNIQUE (lower(email)), append-only triggers, partition helper function.

-- CreateEnum
CREATE TYPE "user_role" AS ENUM ('user', 'superadmin');

-- CreateEnum
CREATE TYPE "user_status" AS ENUM ('invited', 'active', 'locked', 'disabled', 'deleted');

-- CreateEnum
CREATE TYPE "device_platform" AS ENUM ('android', 'ios');

-- CreateEnum
CREATE TYPE "device_status" AS ENUM ('active', 'revoked');

-- CreateEnum
CREATE TYPE "key_hardware_level" AS ENUM ('secure_enclave', 'strongbox', 'tee', 'software');

-- CreateEnum
CREATE TYPE "push_provider" AS ENUM ('fcm', 'apns');

-- CreateEnum
CREATE TYPE "attestation_status" AS ENUM ('not_checked', 'passed', 'failed', 'unverified');

-- CreateEnum
CREATE TYPE "attestation_mode" AS ENUM ('off', 'monitor', 'enforce');

-- CreateEnum
CREATE TYPE "action_token_type" AS ENUM ('invite', 'password_reset');

-- CreateEnum
CREATE TYPE "signing_key_status" AS ENUM ('active', 'retired');

-- CreateTable
CREATE TABLE "users" (
    "id" UUID NOT NULL,
    "email" TEXT NOT NULL,
    "email_verified_at" TIMESTAMPTZ(3),
    "name" TEXT,
    "role" "user_role" NOT NULL DEFAULT 'user',
    "status" "user_status" NOT NULL DEFAULT 'invited',
    "password_hash" TEXT,
    "password_changed_at" TIMESTAMPTZ(3),
    "failed_login_count" INTEGER NOT NULL DEFAULT 0,
    "locked_until" TIMESTAMPTZ(3),
    "last_login_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "users_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "devices" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "platform" "device_platform" NOT NULL,
    "model" TEXT,
    "os_version" TEXT,
    "app_version" TEXT,
    "display_name" TEXT,
    "public_key" TEXT NOT NULL,
    "key_hardware_level" "key_hardware_level" NOT NULL,
    "push_provider" "push_provider",
    "push_token" TEXT,
    "attestation_status" "attestation_status" NOT NULL DEFAULT 'not_checked',
    "attested_at" TIMESTAMPTZ(3),
    "last_seen_at" TIMESTAMPTZ(3),
    "status" "device_status" NOT NULL DEFAULT 'active',
    "revoked_at" TIMESTAMPTZ(3),
    "revoke_reason" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "devices_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "refresh_tokens" (
    "id" UUID NOT NULL,
    "token_hash" TEXT NOT NULL,
    "family_id" UUID NOT NULL,
    "parent_id" UUID,
    "user_id" UUID NOT NULL,
    "device_id" UUID NOT NULL,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "absolute_expires_at" TIMESTAMPTZ(3) NOT NULL,
    "used_at" TIMESTAMPTZ(3),
    "revoked_at" TIMESTAMPTZ(3),
    "revoke_reason" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "refresh_tokens_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "recovery_codes" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "code_hash" TEXT NOT NULL,
    "batch_id" UUID NOT NULL,
    "used_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "recovery_codes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "action_tokens" (
    "id" UUID NOT NULL,
    "token_hash" TEXT NOT NULL,
    "type" "action_token_type" NOT NULL,
    "user_id" UUID NOT NULL,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "consumed_at" TIMESTAMPTZ(3),
    "created_by" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "action_tokens_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "security_policies" (
    "id" UUID NOT NULL,
    "self_signup" BOOLEAN NOT NULL DEFAULT false,
    "allowed_email_domains" JSONB NOT NULL DEFAULT '[]',
    "max_devices" INTEGER NOT NULL DEFAULT 3,
    "attestation_mode" "attestation_mode" NOT NULL DEFAULT 'off',
    "password_policy" JSONB NOT NULL,
    "lockout_policy" JSONB NOT NULL,
    "session_policy" JSONB NOT NULL,
    "min_app_version" JSONB NOT NULL,
    "updated_by" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "security_policies_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "audit_logs" (
    "id" UUID NOT NULL,
    "occurred_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "actor_type" TEXT NOT NULL,
    "actor_id" UUID,
    "event_type" TEXT NOT NULL,
    "target_type" TEXT,
    "target_id" UUID,
    "device_id" UUID,
    "application_id" UUID,
    "ip" INET,
    "request_id" TEXT,
    "result" TEXT NOT NULL,
    "metadata" JSONB NOT NULL DEFAULT '{}',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "audit_logs_pkey" PRIMARY KEY ("id","occurred_at")
-- HAND-EDITED: monthly range partitions on occurred_at (doc 8.2 "Monthly partitions").
) PARTITION BY RANGE ("occurred_at");

-- CreateTable
CREATE TABLE "signing_keys" (
    "id" UUID NOT NULL,
    "alg" TEXT NOT NULL DEFAULT 'ES256',
    "public_jwk" JSONB NOT NULL,
    "private_key_ciphertext" BYTEA NOT NULL,
    "kek_id" TEXT NOT NULL,
    "status" "signing_key_status" NOT NULL,
    "activated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "retired_at" TIMESTAMPTZ(3),
    "verify_until" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "signing_keys_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "users_email_key" ON "users"("email");

-- CreateIndex
CREATE INDEX "devices_user_id_active_idx" ON "devices"("user_id") WHERE (status = 'active');

-- CreateIndex
CREATE UNIQUE INDEX "devices_push_token_key" ON "devices"("push_token") WHERE (push_token IS NOT NULL);

-- CreateIndex
CREATE UNIQUE INDEX "refresh_tokens_token_hash_key" ON "refresh_tokens"("token_hash");

-- CreateIndex
CREATE INDEX "refresh_tokens_family_id_idx" ON "refresh_tokens"("family_id");

-- CreateIndex
CREATE INDEX "refresh_tokens_user_id_idx" ON "refresh_tokens"("user_id");

-- CreateIndex
CREATE INDEX "refresh_tokens_device_id_active_idx" ON "refresh_tokens"("device_id") WHERE (revoked_at IS NULL);

-- CreateIndex
CREATE UNIQUE INDEX "recovery_codes_user_id_code_hash_key" ON "recovery_codes"("user_id", "code_hash");

-- CreateIndex
CREATE UNIQUE INDEX "action_tokens_token_hash_key" ON "action_tokens"("token_hash");

-- CreateIndex
CREATE INDEX "action_tokens_user_id_type_idx" ON "action_tokens"("user_id", "type");

-- CreateIndex
CREATE INDEX "audit_logs_actor_id_occurred_at_idx" ON "audit_logs"("actor_id", "occurred_at" DESC);

-- CreateIndex
CREATE INDEX "audit_logs_event_type_occurred_at_idx" ON "audit_logs"("event_type", "occurred_at" DESC);

-- CreateIndex
CREATE INDEX "audit_logs_target_id_occurred_at_idx" ON "audit_logs"("target_id", "occurred_at" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "signing_keys_single_active_key" ON "signing_keys"("status") WHERE (status = 'active');

-- AddForeignKey
ALTER TABLE "devices" ADD CONSTRAINT "devices_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "refresh_tokens" ADD CONSTRAINT "refresh_tokens_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "refresh_tokens" ADD CONSTRAINT "refresh_tokens_device_id_fkey" FOREIGN KEY ("device_id") REFERENCES "devices"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "refresh_tokens" ADD CONSTRAINT "refresh_tokens_parent_id_fkey" FOREIGN KEY ("parent_id") REFERENCES "refresh_tokens"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "recovery_codes" ADD CONSTRAINT "recovery_codes_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "action_tokens" ADD CONSTRAINT "action_tokens_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "action_tokens" ADD CONSTRAINT "action_tokens_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- =============================================================================
-- HAND-EDITED: everything below cannot be expressed in schema.prisma.
-- Future migrations: create with --create-only and make sure they do NOT drop
-- any of these objects.
-- =============================================================================

-- Doc 8.5: users(lower(email)) unique. The app also stores emails lower-case,
-- so users_email_key (from the schema) and this index agree.
CREATE UNIQUE INDEX "users_email_lower_key" ON "users" (lower("email"));

-- audit_logs partitions live in their own schema so Prisma (which only manages
-- "public") never sees them as unknown tables.
CREATE SCHEMA IF NOT EXISTS "audit_partitions";

-- Doc 8.2: audit_logs is insert/select only. Enforced for every role by
-- triggers (production should additionally GRANT only INSERT, SELECT to the
-- application role).
CREATE OR REPLACE FUNCTION "audit_partitions"."audit_logs_append_only"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'audit_logs is append-only: % is not allowed', TG_OP
    USING ERRCODE = 'insufficient_privilege';
END;
$$;

-- Row-level triggers on a partitioned table are cloned to every existing and
-- future partition (PostgreSQL docs, CREATE TRIGGER notes).
CREATE TRIGGER "audit_logs_no_update_delete"
  BEFORE UPDATE OR DELETE ON "audit_logs"
  FOR EACH ROW EXECUTE FUNCTION "audit_partitions"."audit_logs_append_only"();

-- Statement-level TRUNCATE triggers are not cloned, so the parent and every
-- partition get their own.
CREATE TRIGGER "audit_logs_no_truncate"
  BEFORE TRUNCATE ON "audit_logs"
  FOR EACH STATEMENT EXECUTE FUNCTION "audit_partitions"."audit_logs_append_only"();

-- Creates the monthly partitions (UTC) for the current month and the next
-- `months_ahead` months, each with its own TRUNCATE guard. Idempotent; returns
-- how many partitions were created. Called by this migration and daily by the
-- worker (maintenance queue).
CREATE OR REPLACE FUNCTION "audit_partitions"."ensure_audit_log_partitions"(months_ahead integer DEFAULT 3)
RETURNS integer
LANGUAGE plpgsql
AS $$
DECLARE
  first_month date := date_trunc('month', now() AT TIME ZONE 'UTC')::date;
  month_start date;
  part_name text;
  created integer := 0;
BEGIN
  IF months_ahead < 0 OR months_ahead > 24 THEN
    RAISE EXCEPTION 'months_ahead must be between 0 and 24';
  END IF;
  FOR i IN 0..months_ahead LOOP
    month_start := (first_month + make_interval(months => i))::date;
    part_name := format('audit_logs_y%sm%s', to_char(month_start, 'YYYY'), to_char(month_start, 'MM'));
    IF to_regclass(format('audit_partitions.%I', part_name)) IS NULL THEN
      EXECUTE format(
        'CREATE TABLE audit_partitions.%I PARTITION OF public.audit_logs FOR VALUES FROM (%L) TO (%L)',
        part_name,
        to_char(month_start, 'YYYY-MM-DD') || ' 00:00:00+00',
        to_char((month_start + interval '1 month')::date, 'YYYY-MM-DD') || ' 00:00:00+00'
      );
      EXECUTE format(
        'CREATE TRIGGER audit_logs_no_truncate BEFORE TRUNCATE ON audit_partitions.%I '
        'FOR EACH STATEMENT EXECUTE FUNCTION audit_partitions.audit_logs_append_only()',
        part_name
      );
      created := created + 1;
    END IF;
  END LOOP;
  RETURN created;
END;
$$;

-- Safety net: rows outside the prepared months (e.g. a wrong clock) are kept
-- instead of failing the insert. The maintenance job keeps months ahead ready,
-- so this partition stays empty in normal operation.
CREATE TABLE "audit_partitions"."audit_logs_default" PARTITION OF "audit_logs" DEFAULT;
CREATE TRIGGER "audit_logs_no_truncate"
  BEFORE TRUNCATE ON "audit_partitions"."audit_logs_default"
  FOR EACH STATEMENT EXECUTE FUNCTION "audit_partitions"."audit_logs_append_only"();

SELECT "audit_partitions"."ensure_audit_log_partitions"(3);
