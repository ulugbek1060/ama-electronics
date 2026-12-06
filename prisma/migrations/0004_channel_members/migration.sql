-- CreateTable
CREATE TABLE "channel_members" (
    "chat_id" BIGINT NOT NULL,
    "user_id" BIGINT NOT NULL,
    "username" TEXT,
    "full_name" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "is_active" BOOLEAN NOT NULL,
    "joined_at" TIMESTAMP(3),
    "left_at" TIMESTAMP(3),
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "channel_members_pkey" PRIMARY KEY ("chat_id","user_id")
);

-- CreateTable
CREATE TABLE "channel_events" (
    "id" SERIAL NOT NULL,
    "chat_id" BIGINT NOT NULL,
    "user_id" BIGINT NOT NULL,
    "username" TEXT,
    "full_name" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "actor_id" BIGINT,
    "actor_name" TEXT,
    "invite_link" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "channel_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "channel_members_chat_id_is_active_idx" ON "channel_members"("chat_id", "is_active");
CREATE INDEX "channel_members_user_id_idx" ON "channel_members"("user_id");
CREATE INDEX "channel_events_created_at_idx" ON "channel_events"("created_at");
CREATE INDEX "channel_events_chat_id_created_at_idx" ON "channel_events"("chat_id", "created_at");
CREATE INDEX "channel_events_user_id_idx" ON "channel_events"("user_id");
