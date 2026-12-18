-- Nasiya arizasi endi kompaniya bo'yicha (muddat tanlanmaydi): barcha muddatlar hisobi terms da saqlanadi.
ALTER TABLE "nasiya_orders" ADD COLUMN "terms" JSONB NOT NULL DEFAULT '[]';
ALTER TABLE "nasiya_orders" ALTER COLUMN "months" SET DEFAULT 0;
ALTER TABLE "nasiya_orders" ALTER COLUMN "percent" SET DEFAULT 0;
ALTER TABLE "nasiya_orders" ALTER COLUMN "total" SET DEFAULT 0;
ALTER TABLE "nasiya_orders" ALTER COLUMN "monthly" SET DEFAULT 0;
