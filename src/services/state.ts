import { prisma } from "../db.ts";

/** Mijoz qaysi qadamda turgani (bot qayta ishga tushsa ham saqlanadi). */
export type State =
  | { step: "phone"; data: { categoryId?: number; next?: "nasiya" | "tradein" } } // telefon kutilmoqda, keyin shu bo'limga (yoki nasiya / Trade In ga) o'tiladi
  | { step: "product"; data: { categoryId: number } } // mahsulot nomi kutilmoqda
  | { step: "confirm"; data: { categoryId: number; product: string } }
  // Nasiya: narx → boshlang'ich to'lov (bor — summasi / yo'q) → barcha kompaniyalar (har biri alohida xabar,
  // «✅ Tasdiqlash» tugmasi bilan) → ariza kompaniya kanaliga. Eski bosqichlar (n_product, n_confirm, …) — nasiya boshidan.
  | { step: "n_amount"; data: Record<string, never> }
  | { step: "n_down"; data: { amount: number } }
  | { step: "n_offers"; data: NasiyaDraft & { msgs?: number[] } } // msgs — kompaniya xabarlari va umumiy xabar
  // Trade In: tovar nomi → tasdiqlash → Trade In kanaliga. (Avvalgi t_condition / t_photos bosqichlari — boshidan.)
  | { step: "t_product"; data: Record<string, never> }
  | { step: "t_confirm"; data: { product: string } };

export type NasiyaDraft = { amount: number; down: number };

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
