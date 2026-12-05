-- AlterEnum
ALTER TYPE "OrderStatus" ADD VALUE 'sold';

-- AlterTable
ALTER TABLE "orders" ADD COLUMN "sold_at" TIMESTAMP(3);
