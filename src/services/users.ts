import type { Api } from "grammy";
import type { User as TgUser } from "grammy/types";
import { config } from "../config.ts";
import { prisma } from "../db.ts";
import type { User } from "../generated/prisma/client.ts";
import { logger } from "../logger.ts";

/** lastSeenAt har update'da emas, shuncha vaqtda bir marta yangilanadi (bazaga yozish kamayadi). */
const SEEN_EVERY_MS = 5 * 60_000;

/** Foydalanuvchini bazadan oladi; yangi bo'lsa yaratadi, ismi/username o'zgargan bo'lsagina yozadi. */
export async function touchUser(from: TgUser): Promise<User> {
  const id = BigInt(from.id);
  const fullName = [from.first_name, from.last_name].filter(Boolean).join(" ").slice(0, 128);
  const username = from.username ?? null;
  const u = await prisma.user.findUnique({ where: { id } });
  if (!u) {
    return prisma.user.upsert({ where: { id }, create: { id, username, fullName }, update: { username, fullName, lastSeenAt: new Date(), botBlocked: false } });
  }
  const stale = Date.now() - u.lastSeenAt.getTime() > SEEN_EVERY_MS;
  if (!stale && !u.botBlocked && u.username === username && u.fullName === fullName) return u;
  return prisma.user.update({ where: { id }, data: { username, fullName, lastSeenAt: new Date(), botBlocked: false } });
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

/** Bot ishlaydigan barcha kanallar: bo'lim kanallari, nasiya kompaniyalari va Trade In kanali. */
async function allChannelIds(): Promise<Set<string>> {
  const [groups, companies, tradein] = await Promise.all([
    prisma.group.findMany({ select: { chatId: true } }),
    prisma.nasiyaCompany.findMany({ where: { channelChatId: { not: null } }, select: { channelChatId: true } }),
    prisma.setting.findUnique({ where: { key: "tradein_channel_id" } }),
  ]);
  const ids = [...groups.map((g) => g.chatId), ...companies.map((c) => c.channelChatId)].map(String);
  if (tradein && /^-?\d+$/.test(tradein.value)) ids.push(tradein.value);
  return new Set(ids);
}

/** Ban bitta joydan: bot bloklaydi va barcha kanallardan (sotuvchilar, nasiya, Trade In) chiqaradi. */
export async function setBanned(api: Api, userId: bigint, banned: boolean): Promise<void> {
  await prisma.user.update({ where: { id: userId }, data: { isBanned: banned } });
  for (const id of await allChannelIds()) {
    try {
      if (banned) await api.banChatMember(Number(id), Number(userId));
      else await api.unbanChatMember(Number(id), Number(userId), { only_if_banned: true });
    } catch (err) {
      logger.warn({ err, chatId: id, userId: userId.toString() }, "ban/unban in group failed");
    }
  }
}

/** Adminlar ro'yxati har update'da bazadan o'qilmasligi uchun 1 daqiqa xotirada turadi. */
let adminCache: { ids: Set<string>; at: number } | null = null;
const ADMIN_TTL_MS = 60_000;

async function adminIdSet(): Promise<Set<string>> {
  if (adminCache && Date.now() - adminCache.at < ADMIN_TTL_MS) return adminCache.ids;
  const rows = await prisma.admin.findMany({ select: { userId: true } });
  const ids = new Set([...config.ADMIN_IDS, ...rows.map((r) => r.userId)].map(String));
  adminCache = { ids, at: Date.now() };
  return ids;
}

export async function addAdmin(userId: bigint): Promise<void> {
  await prisma.admin.upsert({ where: { userId }, create: { userId }, update: {} });
  adminCache = null;
}

export async function removeAdmin(userId: bigint): Promise<void> {
  await prisma.admin.deleteMany({ where: { userId } });
  adminCache = null;
}

export async function isAdmin(id: bigint): Promise<boolean> {
  return (await adminIdSet()).has(String(id));
}

export async function allAdminIds(): Promise<bigint[]> {
  return [...(await adminIdSet())].map((s) => BigInt(s));
}

export async function notifyAdmins(api: Api, text: string): Promise<void> {
  for (const id of await allAdminIds()) {
    await api.sendMessage(Number(id), text, { parse_mode: "HTML" }).catch(() => {});
  }
}
