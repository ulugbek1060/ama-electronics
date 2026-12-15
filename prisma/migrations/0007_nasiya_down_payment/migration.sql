-- Nasiya: boshlang'ich to'lov (0 — boshlang'ich to'lovsiz)
ALTER TABLE "nasiya_orders" ADD COLUMN "down_payment" BIGINT NOT NULL DEFAULT 0;
