import type { Api } from "grammy";
import type { User as TgUser } from "grammy/types";
import { config } from "../config.ts";
import { prisma } from "../db.ts";
import type { User } from "../generated/prisma/client.ts";
import { logger } from "../logger.ts";

export async function touchUser(from: TgUser): Promise<User> {
  const fullName = [from.first_name, from.last_name].filter(Boolean).join(" ").slice(0, 128);
  return prisma.user.upsert({
    where: { id: BigInt(from.id) },
    create: { id: BigInt(from.id), username: from.username ?? null, fullName },
    update: { username: from.username ?? null, fullName, lastSeenAt: new Date(), botBlocked: false },
  });
}

/** Qayerdan kelganini faqat birinchi marta yozadi (masalan Instagram: ?start=ig). */
export async function setSourceOnce(user: User, source: string): Promise<void> {
  if (user.source) return;
  await prisma.user.update({ where: { id: user.id }, data: { source } });
  user.source = source;
}

export async function findUsers(query: string): Promise<User[]> {
  const q = query.trim().replace(/^@/, "");
  const or: object[] = [{ username: { equals: q, mode: "insensitive" } }];
  if (/^\d{5,15}$/.test(q)) or.push({ id: BigInt(q) });
  const digits = q.replace(/\D/g, "");
  if (digits.length >= 7) or.push({ phone: { contains: digits.slice(-9) } });
  return prisma.user.findMany({ where: { OR: or }, take: 5 });
}

/** Ban bitta joydan: bot bloklaydi va barcha sotuvchi kanallaridan chiqaradi. */
export async function setBanned(api: Api, userId: bigint, banned: boolean): Promise<void> {
  await prisma.user.update({ where: { id: userId }, data: { isBanned: banned } });
  const groups = await prisma.group.findMany({ select: { chatId: true } });
  for (const id of new Set(groups.map((g) => g.chatId.toString()))) {
    try {
      if (banned) await api.banChatMember(Number(id), Number(userId));
      else await api.unbanChatMember(Number(id), Number(userId), { only_if_banned: true });
    } catch (err) {
      logger.warn({ err, chatId: id, userId: userId.toString() }, "ban/unban in group failed");
    }
  }
}

export async function isAdmin(id: bigint): Promise<boolean> {
  if (config.ADMIN_IDS.includes(id)) return true;
  return Boolean(await prisma.admin.findUnique({ where: { userId: id } }));
}

export async function allAdminIds(): Promise<bigint[]> {
  const rows = await prisma.admin.findMany();
  return [...new Set([...config.ADMIN_IDS, ...rows.map((r) => r.userId)].map(String))].map((s) => BigInt(s));
}

export async function notifyAdmins(api: Api, text: string): Promise<void> {
  for (const id of await allAdminIds()) {
    await api.sendMessage(Number(id), text, { parse_mode: "HTML" }).catch(() => {});
  }
}
