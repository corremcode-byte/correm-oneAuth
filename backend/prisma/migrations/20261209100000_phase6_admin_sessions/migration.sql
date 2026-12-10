-- CreateTable
CREATE TABLE "admin_sessions" (
    "id" UUID NOT NULL,
    "session_hash" TEXT NOT NULL,
    "user_id" UUID NOT NULL,
    "approved_by_device_id" UUID,
    "auth_method" TEXT NOT NULL,
    "ip" TEXT,
    "user_agent" TEXT,
    "idle_expires_at" TIMESTAMPTZ(3) NOT NULL,
    "absolute_expires_at" TIMESTAMPTZ(3) NOT NULL,
    "last_seen_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "reauthenticated_at" TIMESTAMPTZ(3),
    "revoked_at" TIMESTAMPTZ(3),
    "revoke_reason" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "admin_sessions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "admin_sessions_session_hash_key" ON "admin_sessions"("session_hash");

-- CreateIndex
CREATE INDEX "admin_sessions_user_id_idx" ON "admin_sessions"("user_id");

-- CreateIndex
CREATE INDEX "admin_sessions_active_idx" ON "admin_sessions"("absolute_expires_at") WHERE (revoked_at IS NULL);

-- AddForeignKey
ALTER TABLE "admin_sessions" ADD CONSTRAINT "admin_sessions_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "admin_sessions" ADD CONSTRAINT "admin_sessions_approved_by_device_id_fkey" FOREIGN KEY ("approved_by_device_id") REFERENCES "devices"("id") ON DELETE SET NULL ON UPDATE CASCADE;
