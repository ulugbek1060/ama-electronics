/**
 * Ommaviy xabar (skidka, yangiliklar): paneldan botning barcha foydalanuvchilariga matn va/yoki rasm.
 * Fon rejimida yuboriladi; har 50 ta xabardan keyin natija bazaga yoziladi, shuning uchun
 * server qayta ishga tushsa, qolgan joyidan davom etadi.
 */
import { GrammyError, InputFile, type Api } from "grammy";
import { prisma } from "../db.ts";
import type { Prisma } from "../generated/prisma/client.ts";
import { logger } from "../logger.ts";
import { allAdminIds } from "./users.ts";

export type Audience = "all" | "clients" | "admins";
export const AUDIENCES: Record<Audience, string> = {
  all: "Barcha bot foydalanuvchilari",
  clients: "Faqat mijozlar (raqam ulashganlar)",
  admins: "Sinov: faqat adminlarga",
};
export const isAudience = (v: string): v is Audience => v in AUDIENCES;

export const TEXT_MAX = 4096;
export const CAPTION_MAX = 1024; // rasm ostidagi matn chegarasi (Telegram)
export const PHOTO_MAX_BYTES = 10 * 1024 * 1024;

const BATCH = 50;
const DELAY_MS = 40; // ~25 xabar/soniya — Telegram chegarasi (30/s) ichida

export async function audienceWhere(a: Audience): Promise<Prisma.UserWhereInput> {
  if (a === "admins") return { id: { in: await allAdminIds() } };
  const base: Prisma.UserWhereInput = { isBanned: false, botBlocked: false };
  return a === "clients" ? { ...base, phone: { not: null } } : base;
}

export async function countAudience(a: Audience): Promise<number> {
  return prisma.user.count({ where: await audienceWhere(a) });
}

/** Rasm baytlari file_id olinmaguncha xotirada turadi (birinchi muvaffaqiyatli yuborishgacha). */
const pendingPhotos = new Map<number, InputFile>();
const running = new Set<number>();

export async function activeBroadcast() {
  return prisma.broadcast.findFirst({ where: { status: "sending" } });
}

export async function startBroadcast(
  api: Api,
  input: { text: string; audience: Audience; photo?: { data: Uint8Array; name: string } },
): Promise<number> {
  const total = await countAudience(input.audience);
  const b = await prisma.broadcast.create({
    data: { text: input.text, audience: input.audience, hasPhoto: Boolean(input.photo), total },
  });
  if (input.photo) pendingPhotos.set(b.id, new InputFile(input.photo.data, input.photo.name));
  logger.info({ id: b.id, audience: input.audience, total, photo: Boolean(input.photo) }, "broadcast started");
  void run(api, b.id);
  return b.id;
}

export async function cancelBroadcast(id: number): Promise<boolean> {
  const r = await prisma.broadcast.updateMany({ where: { id, status: "sending" }, data: { status: "cancelled", finishedAt: new Date() } });
  pendingPhotos.delete(id);
  return r.count > 0;
}

/** Server qayta ishga tushganda tugamay qolgan yuborishlarni davom ettiradi. */
export async function resumeBroadcasts(api: Api): Promise<void> {
  const rows = await prisma.broadcast.findMany({ where: { status: "sending" } });
  for (const b of rows) {
    if (b.hasPhoto && !b.photoFileId && !pendingPhotos.has(b.id)) {
      await prisma.broadcast.update({
        where: { id: b.id },
        data: { status: "failed", error: "Server qayta ishga tushdi, rasm saqlanib qolmadi — qaytadan yuboring", finishedAt: new Date() },
      });
      continue;
    }
    logger.info({ id: b.id }, "broadcast resumed");
    void run(api, b.id);
  }
}

type Outcome = "sent" | "blocked" | "failed";

async function sendOne(api: Api, id: number, chatId: number, text: string, photo: string | InputFile | null): Promise<{ outcome: Outcome; fileId?: string }> {
  try {
    if (photo) {
      const m = await api.sendPhoto(chatId, photo, text ? { caption: text } : {});
      return { outcome: "sent", fileId: m.photo.at(-1)?.file_id };
    }
    await api.sendMessage(chatId, text);
    return { outcome: "sent" };
  } catch (err) {
    if (err instanceof GrammyError && (err.error_code === 403 || /chat not found|user is deactivated/i.test(err.description))) {
      return { outcome: "blocked" };
    }
    logger.warn({ err, id, chatId }, "broadcast send failed");
    return { outcome: "failed" };
  }
}

async function run(api: Api, id: number): Promise<void> {
  if (running.has(id)) return;
  running.add(id);
  try {
    let b = await prisma.broadcast.findUnique({ where: { id } });
    if (!b) return;
    const where = await audienceWhere(b.audience as Audience);
    let cursor = b.cursor;
    let photo: string | InputFile | null = b.photoFileId ?? pendingPhotos.get(id) ?? null;
    if (b.hasPhoto && !photo) throw new Error("rasm topilmadi");

    for (;;) {
      const users = await prisma.user.findMany({
        where: { AND: [where, { id: { gt: cursor } }] },
        orderBy: { id: "asc" },
        take: BATCH,
        select: { id: true },
      });
      if (!users.length) break;

      const n = { sent: 0, failed: 0, blocked: 0 };
      const blockedIds: bigint[] = [];
      let fileId: string | undefined;
      for (const u of users) {
        const r = await sendOne(api, id, Number(u.id), b.text, photo);
        n[r.outcome]++;
        if (r.outcome === "blocked") blockedIds.push(u.id);
        if (r.fileId && !(typeof photo === "string")) {
          fileId = r.fileId;
          photo = r.fileId; // keyingilarga qayta yuklamasdan
          pendingPhotos.delete(id);
        }
        cursor = u.id;
        await new Promise((r) => setTimeout(r, DELAY_MS));
      }
      // Admin sinovi botni bloklagan deb belgilamaydi (ro'yxat filtrlanmagan)
      if (blockedIds.length && b.audience !== "admins") {
        await prisma.user.updateMany({ where: { id: { in: blockedIds } }, data: { botBlocked: true } });
      }
      b = await prisma.broadcast.update({
        where: { id },
        data: {
          cursor,
          sent: { increment: n.sent },
          failed: { increment: n.failed },
          blocked: { increment: n.blocked },
          ...(fileId ? { photoFileId: fileId } : {}),
        },
      });
      if (b.status !== "sending") {
        logger.info({ id, status: b.status }, "broadcast stopped");
        return;
      }
    }
    await prisma.broadcast.updateMany({ where: { id, status: "sending" }, data: { status: "done", finishedAt: new Date() } });
    logger.info({ id, sent: b.sent, failed: b.failed, blocked: b.blocked }, "broadcast done");
  } catch (err) {
    logger.error({ err, id }, "broadcast crashed");
    await prisma.broadcast
      .updateMany({ where: { id, status: "sending" }, data: { status: "failed", error: String((err as Error).message ?? err).slice(0, 300), finishedAt: new Date() } })
      .catch(() => {});
  } finally {
    running.delete(id);
    pendingPhotos.delete(id);
  }
}
