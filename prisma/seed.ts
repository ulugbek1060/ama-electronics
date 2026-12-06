/**
 * Boshlang'ich bo'limlar — faqat baza bo'sh bo'lsa (birinchi ishga tushirishda).
 * Keyin bo'limlar paneldan boshqariladi: o'chirilgani qayta paydo bo'lmaydi, o'zgartirilgani tegilmaydi.
 */
import "dotenv/config";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../src/generated/prisma/client.ts";

const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL! }) });

const categories: Array<[slug: string, emoji: string, uz: string, uzCyrl: string, ru: string]> = [
  ["smartfon", "📱", "Smartfonlar", "Смартфонлар", "Смартфоны"],
  ["noutbuk", "💻", "Noutbuklar", "Ноутбуклар", "Ноутбуки"],
  ["aksessuar", "🎧", "Aksessuarlar", "Аксессуарлар", "Аксессуары"],
  ["gadjet", "⌚", "Gadjetlar", "Гаджетлар", "Гаджеты"],
];

async function main(): Promise<void> {
  if (await prisma.category.count()) {
    console.log("Seed o'tkazib yuborildi: bo'limlar allaqachon bor");
    return;
  }
  let order = 10;
  for (const [slug, emoji, nameUz, nameUzCyrl, nameRu] of categories) {
    await prisma.category.upsert({
      where: { slug },
      update: {},
      create: { slug, emoji, nameUz, nameUzCyrl, nameRu, sortOrder: order },
    });
    order += 10;
  }
  console.log(`Seed tayyor: ${categories.length} ta bo'lim`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
