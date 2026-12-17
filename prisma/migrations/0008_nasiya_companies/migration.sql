-- Nasiya: bir nechta nasiya kompaniyasi, har birining o'z shartlari, muddat/foizlari va kanali.
-- Avvalgi yagona sozlama (shartlar, muddatlar, kanal, chegaralar) bo'lsa — birinchi kompaniyaga ko'chiriladi.

-- CreateTable
CREATE TABLE "nasiya_companies" (
    "id" SERIAL NOT NULL,
    "name" TEXT NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "min_amount" BIGINT NOT NULL DEFAULT 0,
    "max_amount" BIGINT NOT NULL DEFAULT 0,
    "min_down_percent" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "channel_chat_id" BIGINT,
    "channel_title" TEXT NOT NULL DEFAULT '',
    "channel_link" TEXT NOT NULL DEFAULT '',
    "bot_is_admin" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "nasiya_companies_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "nasiya_companies_channel_chat_id_key" ON "nasiya_companies"("channel_chat_id");
CREATE INDEX "nasiya_companies_sort_order_idx" ON "nasiya_companies"("sort_order");

-- Avvalgi sozlamalar → birinchi kompaniya
INSERT INTO "nasiya_companies" ("name", "sort_order", "min_amount", "max_amount", "min_down_percent", "channel_chat_id", "channel_title", "channel_link", "bot_is_admin")
SELECT
    COALESCE(NULLIF((SELECT "value" FROM "settings" WHERE "key" = 'nasiya_channel_title'), ''), 'Nasiya'),
    10,
    COALESCE((SELECT "value"::BIGINT FROM "settings" WHERE "key" = 'nasiya_min_amount' AND "value" ~ '^[0-9]{1,15}$'), 0),
    COALESCE((SELECT "value"::BIGINT FROM "settings" WHERE "key" = 'nasiya_max_amount' AND "value" ~ '^[0-9]{1,15}$'), 0),
    COALESCE((SELECT "value"::DOUBLE PRECISION FROM "settings" WHERE "key" = 'nasiya_min_down_percent' AND "value" ~ '^[0-9]+(\.[0-9]+)?$'), 0),
    (SELECT "value"::BIGINT FROM "settings" WHERE "key" = 'nasiya_channel_id' AND "value" ~ '^-?[0-9]{1,19}$'),
    COALESCE((SELECT "value" FROM "settings" WHERE "key" = 'nasiya_channel_title'), ''),
    COALESCE((SELECT "value" FROM "settings" WHERE "key" = 'nasiya_channel_link'), ''),
    EXISTS (SELECT 1 FROM "settings" WHERE "key" = 'nasiya_channel_id' AND "value" ~ '^-?[0-9]{1,19}$')
        AND COALESCE((SELECT "value" FROM "settings" WHERE "key" = 'nasiya_channel_admin'), '1') <> '0'
WHERE EXISTS (SELECT 1 FROM "nasiya_plans")
   OR EXISTS (SELECT 1 FROM "nasiya_conditions")
   OR EXISTS (SELECT 1 FROM "nasiya_orders")
   OR EXISTS (SELECT 1 FROM "settings" WHERE "key" = 'nasiya_channel_id');

DELETE FROM "settings" WHERE "key" IN (
    'nasiya_min_amount', 'nasiya_max_amount', 'nasiya_min_down_percent',
    'nasiya_channel_id', 'nasiya_channel_title', 'nasiya_channel_link', 'nasiya_channel_admin'
);

-- Shartlar
ALTER TABLE "nasiya_conditions" ADD COLUMN "company_id" INTEGER;
UPDATE "nasiya_conditions" SET "company_id" = (SELECT MIN("id") FROM "nasiya_companies");
ALTER TABLE "nasiya_conditions" ALTER COLUMN "company_id" SET NOT NULL;
DROP INDEX "nasiya_conditions_sort_order_idx";
CREATE INDEX "nasiya_conditions_company_id_sort_order_idx" ON "nasiya_conditions"("company_id", "sort_order");
ALTER TABLE "nasiya_conditions" ADD CONSTRAINT "nasiya_conditions_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "nasiya_companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Muddatlar
ALTER TABLE "nasiya_plans" ADD COLUMN "company_id" INTEGER;
UPDATE "nasiya_plans" SET "company_id" = (SELECT MIN("id") FROM "nasiya_companies");
ALTER TABLE "nasiya_plans" ALTER COLUMN "company_id" SET NOT NULL;
DROP INDEX "nasiya_plans_months_key";
CREATE UNIQUE INDEX "nasiya_plans_company_id_months_key" ON "nasiya_plans"("company_id", "months");
ALTER TABLE "nasiya_plans" ADD CONSTRAINT "nasiya_plans_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "nasiya_companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Arizalar
ALTER TABLE "nasiya_orders" ADD COLUMN "company_id" INTEGER;
ALTER TABLE "nasiya_orders" ADD COLUMN "company_name" TEXT NOT NULL DEFAULT '';
UPDATE "nasiya_orders" SET
    "company_id" = (SELECT MIN("id") FROM "nasiya_companies"),
    "company_name" = COALESCE((SELECT "name" FROM "nasiya_companies" ORDER BY "id" LIMIT 1), '');
CREATE INDEX "nasiya_orders_company_id_idx" ON "nasiya_orders"("company_id");
ALTER TABLE "nasiya_orders" ADD CONSTRAINT "nasiya_orders_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "nasiya_companies"("id") ON DELETE SET NULL ON UPDATE CASCADE;
