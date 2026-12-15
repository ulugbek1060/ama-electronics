import { prisma } from "../db.ts";

/** Mijoz qaysi qadamda turgani (bot qayta ishga tushsa ham saqlanadi). */
export type State =
  | { step: "phone"; data: { categoryId?: number; next?: "nasiya" } } // telefon kutilmoqda, keyin shu bo'limga (yoki nasiyaga) o'tiladi
  | { step: "product"; data: { categoryId: number } } // mahsulot nomi kutilmoqda
  | { step: "confirm"; data: { categoryId: number; product: string } }
  // Nasiya: shartlar → tovar nomi → narx → boshlang'ich to'lov → muddat → tasdiqlash
  // (`down` bo'lmagan eski holatlar — boshlang'ich to'lovsiz deb olinadi)
  | { step: "n_terms"; data: Record<string, never> }
  | { step: "n_product"; data: { amount?: number; months?: number; down?: number } } // kalkulyatordan kelsa — hisob tayyor
  | { step: "n_amount"; data: { product: string } }
  | { step: "n_down"; data: { product: string; amount: number } }
  | { step: "n_term"; data: { product: string; amount: number; down?: number } }
  | { step: "n_confirm"; data: { product: string; amount: number; down?: number; months: number; percent: number } }
  // Kalkulyator: narx → muddat → oyma-oy jadval (boshlang'ich to'lovni o'zgartirish, ariza berish ixtiyoriy)
  | { step: "n_calc"; data: Record<string, never> }
  | { step: "n_calc_term"; data: { amount: number; down?: number; months?: number } }
  | { step: "n_calc_down"; data: { amount: number; months?: number; down?: number } };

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
