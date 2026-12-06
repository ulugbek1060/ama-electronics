/**
 * Ma'lumotlarni bir bazadan boshqasiga ko'chirish (pg_dump kerak emas).
 *
 *   Eksport:  npx tsx scripts/transfer-data.ts export ama-data.json
 *   Import:   npx tsx scripts/transfer-data.ts import ama-data.json
 *
 * Import bo'sh bazaga qilinadi (`prisma migrate deploy` dan keyin, seed'dan OLDIN).
 * Mijozlar, bo'limlar, guruhlar, zakazlar, adminlar va sozlamalar ko'chadi;
 * vaqtinchalik holatlar (user_state) ko'chirilmaydi.
 */
import "dotenv/config";
import { readFileSync, writeFileSync } from "node:fs";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../src/generated/prisma/client.ts";

const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL! }) });

// Bog'liqlik tartibida: avval ota jadvallar
const TABLES = ["user", "category", "group", "order", "orderContact", "joinRequest", "admin", "setting"] as const;
const SERIAL = ["categories", "groups", "orders", "join_requests"]; // autoincrement id li jadvallar

type Dump = { version: 1; exportedAt: string; data: Record<string, unknown[]> };

const replacer = (_k: string, v: unknown) => (typeof v === "bigint" ? { $bigint: v.toString() } : v);
const reviver = (_k: string, v: unknown) =>
  v && typeof v === "object" && "$bigint" in v ? BigInt((v as { $bigint: string }).$bigint) : v;

async function exportData(file: string): Promise<void> {
  const data: Record<string, unknown[]> = {};
  for (const t of TABLES) data[t] = await (prisma[t] as any).findMany();
  const dump: Dump = { version: 1, exportedAt: new Date().toISOString(), data };
  writeFileSync(file, JSON.stringify(dump, replacer), { mode: 0o600 });
  console.log(`Eksport: ${file}`);
  for (const t of TABLES) console.log(`  ${t}: ${data[t]!.length}`);
}

async function importData(file: string): Promise<void> {
  const dump = JSON.parse(readFileSync(file, "utf8"), reviver) as Dump;
  if (dump.version !== 1) throw new Error("Noma'lum fayl formati");

  const [users, orders, cats] = await Promise.all([prisma.user.count(), prisma.order.count(), prisma.category.count()]);
  if (users || orders || cats) {
    throw new Error(`Baza bo'sh emas (users=${users}, orders=${orders}, categories=${cats}). Import faqat bo'sh bazaga qilinadi.`);
  }

  await prisma.$transaction(
    async (tx) => {
      for (const t of TABLES) {
        const rows = dump.data[t] ?? [];
        if (rows.length) await (tx[t] as any).createMany({ data: rows });
        console.log(`  ${t}: ${rows.length}`);
      }
      // id hisoblagichlarini davom ettirish (keyingi zakaz #12 bo'lsin, #1 emas)
      for (const table of SERIAL) {
        await tx.$executeRawUnsafe(
          `SELECT setval(pg_get_serial_sequence('"${table}"', 'id'), COALESCE(MAX(id), 1), MAX(id) IS NOT NULL) FROM "${table}"`,
        );
      }
    },
    { timeout: 120_000 },
  );
  console.log(`Import tayyor (eksport vaqti: ${dump.exportedAt})`);
}

const [cmd, file] = process.argv.slice(2);
const run = cmd === "export" ? exportData : cmd === "import" ? importData : null;
if (!run || !file) {
  console.error("Foydalanish: tsx scripts/transfer-data.ts export|import <fayl.json>");
  process.exit(1);
}
run(file)
  .catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
