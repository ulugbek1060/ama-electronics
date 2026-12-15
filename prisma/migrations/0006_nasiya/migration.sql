-- CreateTable
CREATE TABLE "nasiya_conditions" (
    "id" SERIAL NOT NULL,
    "text" TEXT NOT NULL,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "nasiya_conditions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "nasiya_plans" (
    "id" SERIAL NOT NULL,
    "months" INTEGER NOT NULL,
    "percent" DOUBLE PRECISION NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "nasiya_plans_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "nasiya_orders" (
    "id" SERIAL NOT NULL,
    "user_id" BIGINT NOT NULL,
    "product" TEXT NOT NULL,
    "phone" TEXT NOT NULL,
    "amount" BIGINT NOT NULL,
    "months" INTEGER NOT NULL,
    "percent" DOUBLE PRECISION NOT NULL,
    "total" BIGINT NOT NULL,
    "monthly" BIGINT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'new',
    "channel_chat_id" BIGINT,
    "channel_message_id" INTEGER,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "nasiya_orders_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "nasiya_conditions_sort_order_idx" ON "nasiya_conditions"("sort_order");

-- CreateIndex
CREATE UNIQUE INDEX "nasiya_plans_months_key" ON "nasiya_plans"("months");

-- CreateIndex
CREATE INDEX "nasiya_orders_user_id_created_at_idx" ON "nasiya_orders"("user_id", "created_at");

-- CreateIndex
CREATE INDEX "nasiya_orders_created_at_idx" ON "nasiya_orders"("created_at");

-- AddForeignKey
ALTER TABLE "nasiya_orders" ADD CONSTRAINT "nasiya_orders_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
