-- Trade In (narxlash): mijoz tovar nomi, holati va ixtiyoriy rasmlarini yuboradi, ariza Trade In kanaliga tushadi.
CREATE TABLE "tradein_requests" (
    "id" SERIAL NOT NULL,
    "user_id" BIGINT NOT NULL,
    "product" TEXT NOT NULL,
    "condition" TEXT NOT NULL,
    "photos" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "phone" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'new',
    "channel_chat_id" BIGINT,
    "channel_message_id" INTEGER,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "tradein_requests_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "tradein_requests_user_id_created_at_idx" ON "tradein_requests"("user_id", "created_at");
CREATE INDEX "tradein_requests_created_at_idx" ON "tradein_requests"("created_at");

ALTER TABLE "tradein_requests" ADD CONSTRAINT "tradein_requests_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
