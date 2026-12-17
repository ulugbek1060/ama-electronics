import { prisma } from "../db.ts";

/** Mijoz qaysi qadamda turgani (bot qayta ishga tushsa ham saqlanadi). */
export type State =
  | { step: "phone"; data: { categoryId?: number; next?: "nasiya" } } // telefon kutilmoqda, keyin shu bo'limga (yoki nasiyaga) o'tiladi
  | { step: "product"; data: { categoryId: number } } // mahsulot nomi kutilmoqda
  | { step: "confirm"; data: { categoryId: number; product: string } }
  // Nasiya: narx → barcha kompaniyalar (har biri alohida xabar, muddat tugmalari bilan) → to'lov grafigi → «Zakaz berish».
  // Boshlang'ich to'lov ixtiyoriy (n_down). Eski bosqichlar (n_product, n_company, n_calc*, …) — nasiya boshidan.
  | { step: "n_amount"; data: Record<string, never> }
  | { step: "n_down"; data: NasiyaDraft }
  | { step: "n_offers"; data: NasiyaDraft }
  | { step: "n_confirm"; data: NasiyaDraft & { companyId: number; months: number; percent: number; pay: number } };

/** down: null — mijoz kiritmagan, har bir kompaniyaning eng kam boshlang'ich to'lovi olinadi. */
export type NasiyaDraft = { amount: number; down: number | null };

const TTL_MS = 24 * 60 * 60 * 1000;

export async function getState(userId: bigint): Promise<State | null> {
  const row = await prisma.userState.findUnique({ where: { userId } });
  if (!row) return null;
  if (Date.now() - row.updatedAt.getTime() > TTL_MS) {
    await clearState(userId);
    return null;
  }
  return { step: row.step, data: row.data } as State;
}

export async function setState(userId: bigint, s: State): Promise<void> {
  const data = s.data as object;
  await prisma.userState.upsert({
    where: { userId },
    create: { userId, step: s.step, data },
    update: { step: s.step, data },
  });
}

export async function clearState(userId: bigint): Promise<void> {
  await prisma.userState.deleteMany({ where: { userId } });
}

export async function purgeOldStates(): Promise<number> {
  const res = await prisma.userState.deleteMany({ where: { updatedAt: { lt: new Date(Date.now() - TTL_MS) } } });
  return res.count;
}
