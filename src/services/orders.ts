import { GrammyError, InlineKeyboard, type Api } from "grammy";
import { config } from "../config.ts";
import { prisma } from "../db.ts";
import type { Category, Order, User } from "../generated/prisma/client.ts";
import { t, type Lang } from "../i18n.ts";
import { escapeHtml } from "../lib/text.ts";
import { logger } from "../logger.ts";
import { categoryLabel, getCategory, groupForCategory } from "./catalog.ts";

export class GroupUnavailableError extends Error {}

type Person = Pick<User, "id" | "fullName" | "username">;

/** Ism (bosilsa profil ochiladi) + @username */
export function mention(u: Person): string {
  const name = `<a href="tg://user?id=${u.id}">${escapeHtml(u.fullName || String(u.id))}</a>`;
  return u.username ? `${name} @${escapeHtml(u.username)}` : name;
}

/** Shaxsiy chatga havola: username bo'lsa t.me, aks holda tg://user */
export function chatUrl(u: Person): string {
  return u.username ? `https://t.me/${u.username}` : `tg://user?id=${u.id}`;
}

/** Toshkent vaqti bo'yicha bugungi kun boshlanishi (UTC+5, yozgi vaqt yo'q). */
export function startOfTashkentDay(now = new Date()): Date {
  const offset = 5 * 60 * 60 * 1000;
  const local = new Date(now.getTime() + offset);
  local.setUTCHours(0, 0, 0, 0);
  return new Date(local.getTime() - offset);
}

export function normalizeProduct(s: string): string {
  return s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
}

export async function countToday(userId: bigint): Promise<number> {
  return prisma.order.count({ where: { userId, createdAt: { gte: startOfTashkentDay() } } });
}

/** Bir xil mahsulotni 24 soat ichida qayta yuborishni aniqlaydi. */
export async function isDuplicate(userId: bigint, product: string): Promise<boolean> {
  const recent = await prisma.order.findMany({
    where: { userId, status: { not: "cancelled" }, createdAt: { gte: new Date(Date.now() - 24 * 3600 * 1000) } },
    select: { product: true },
  });
  const key = normalizeProduct(product);
  return recent.some((o) => normalizeProduct(o.product) === key);
}

/** Sotuvchilar guruhidagi zakaz matni (TZ: ID, mahsulot nomi, telefon). */
export function groupOrderText(o: Pick<Order, "id" | "product" | "phone">, category: Category, client: Person, footer?: string): string {
  const lang = config.GROUP_LOCALE;
  const body = t(lang, "group-order", {
    id: o.id,
    category: escapeHtml(categoryLabel(category, lang)),
    product: escapeHtml(o.product),
    phone: escapeHtml(o.phone),
    client: mention(client),
    userId: String(client.id),
  });
  return footer ? `${body}\n\n${footer}` : body;
}

/** Zakazni bo'limga ulangan guruhga «📞 Mijoz bilan bog'lanish» tugmasi bilan yuboradi. */
export async function sendOrderToGroup(api: Api, orderId: number): Promise<void> {
  const o = await prisma.order.findUnique({ where: { id: orderId }, include: { user: true } });
  if (!o) throw new Error(`order ${orderId} not found`);
  const category = await getCategory(o.categoryId);
  const group = await groupForCategory(o.categoryId);
  if (!category || !group || !group.botIsAdmin) throw new GroupUnavailableError();

  const m = await withClientButton(clientUrls(o.user, o.phone), t(config.GROUP_LOCALE, "btn-contact-client"), (kb) =>
    api.sendMessage(Number(group.chatId), groupOrderText(o, category, o.user), {
      parse_mode: "HTML",
      link_preview_options: { is_disabled: true },
      ...(kb ? { reply_markup: kb } : {}),
      ...(group.threadId ? { message_thread_id: group.threadId } : {}),
    }),
  );
  await prisma.order.update({ where: { id: o.id }, data: { groupChatId: group.chatId, groupMessageId: m.message_id } });
}

/** Birinchi bosgan sotuvchi oladi: status "new" bo'lsagina o'zgaradi (poyga holatidan himoya). */
export async function claimOrder(orderId: number, sellerId: bigint): Promise<boolean> {
  const res = await prisma.order.updateMany({
    where: { id: orderId, status: "new" },
    data: { status: "taken", sellerId, takenAt: new Date() },
  });
  return res.count === 1;
}

/*
 * Zakaz tagidagi yagona tugma «📞 Mijoz bilan bog'lanish» — havola-tugma:
 * bosilganda sotuvchi to'g'ridan-to'g'ri mijoz profiliga o'tadi, bot hech kimga xabar yubormaydi.
 */

/** Mijoz profiliga to'g'ridan-to'g'ri havolalar: username yoki ID, zaxira — telefon raqami orqali. */
export function clientUrls(client: Person, phone: string): string[] {
  const urls = [chatUrl(client)];
  const digits = phone.replace(/\D/g, "");
  if (digits) urls.push(`https://t.me/+${digits}`);
  return urls;
}

/**
 * Mijoz profiliga havola-tugma bilan yuboradi.
 * Mijozning maxfiylik sozlamasi tg://user havolasini taqiqlasa — keyingi havola sinab ko'riladi.
 */
export async function withClientButton<T>(urls: string[], label: string, send: (kb?: InlineKeyboard) => Promise<T>): Promise<T> {
  for (const url of urls) {
    try {
      return await send(new InlineKeyboard().url(label, url));
    } catch (err) {
      if (err instanceof GrammyError && /BUTTON_USER_PRIVACY|BUTTON_URL_INVALID|BUTTON_TYPE_INVALID/i.test(err.description)) continue;
      throw err;
    }
  }
  return send(undefined);
}

/** Guruhdagi zakaz xabari holatiga qarab: matn + tugmalar. */
export async function renderGroupOrder(orderId: number): Promise<{ chatId: number; messageId: number; text: string; urls: string[] } | null> {
  const o = await prisma.order.findUnique({
    where: { id: orderId },
    include: { user: true, seller: true, contacts: { include: { user: true }, orderBy: { createdAt: "asc" } } },
  });
  if (!o?.groupChatId || !o.groupMessageId) return null;
  const category = await getCategory(o.categoryId);
  if (!category) return null;
  const lang = config.GROUP_LOCALE;

  const footer: string[] = [];
  if (o.status === "cancelled") footer.push(t(lang, "group-order-cancelled"));
  if (o.status === "sold") footer.push(t(lang, "group-order-sold"));
  if (o.contacts.length) {
    footer.push(t(lang, "group-order-contacted", { names: o.contacts.map((c) => mention(c.user)).join(", ") }));
  }

  const urls = o.status === "new" || o.status === "taken" ? clientUrls(o.user, o.phone) : [];
  const text = groupOrderText(o, category, o.user, footer.join("\n") || undefined);
  return { chatId: Number(o.groupChatId), messageId: o.groupMessageId, text, urls };
}

/** Guruhdagi zakaz xabarini joriy holatga keltiradi. */
export async function refreshGroupOrder(api: Api, orderId: number): Promise<void> {
  const r = await renderGroupOrder(orderId);
  if (!r) return;
  await withClientButton(r.urls, t(config.GROUP_LOCALE, "btn-contact-client"), (kb) =>
    api.editMessageText(r.chatId, r.messageId, r.text, {
      parse_mode: "HTML",
      link_preview_options: { is_disabled: true },
      ...(kb ? { reply_markup: kb } : {}),
    }),
  ).catch((err) => {
      if (err instanceof GrammyError && /message is not modified/i.test(err.description)) return;
      logger.warn({ err, orderId }, "refresh group order failed");
    });
}

/** «📞 Mijoz bilan bog'lanish» bosgan foydalanuvchini yozib qo'yadi. Yangi bo'lsa true. */
export async function addContact(orderId: number, userId: bigint): Promise<boolean> {
  const res = await prisma.orderContact.createMany({ data: [{ orderId, userId }], skipDuplicates: true });
  return res.count === 1;
}


export async function markCancelledInGroup(api: Api, o: Order): Promise<void> {
  await refreshGroupOrder(api, o.id);
}

/** Xabarni «yozish» tugmasi bilan yuboradi; tg://user tugmasi taqiqlansa — tugmasiz. Yetib borsa true. */
export async function sendWithChatButton(api: Api, chatId: number, text: string, label: string, url: string): Promise<boolean> {
  const opts = { parse_mode: "HTML" as const, link_preview_options: { is_disabled: true } };
  try {
    await api.sendMessage(chatId, text, { ...opts, reply_markup: new InlineKeyboard().url(label, url) });
    return true;
  } catch (err) {
    if (err instanceof GrammyError && /BUTTON_USER_PRIVACY|BUTTON_URL_INVALID/i.test(err.description)) {
      return api.sendMessage(chatId, text, opts).then(() => true, () => false);
    }
    return false; // "bot was blocked" / "chat not found" — botga /start bosmagan
  }
}

/**
 * «📞 Mijoz bilan bog'lanish» bosgan sotuvchiga bot chatida mijoz profiliga tugma yuboradi.
 * Mijozga hech narsa yuborilmaydi. Sotuvchi botga /start bosmagan bo'lsa — false.
 */
export async function sendClientContact(api: Api, toUserId: number, orderId: number, lang: Lang): Promise<boolean> {
  const o = await prisma.order.findUnique({ where: { id: orderId }, include: { user: true } });
  if (!o) return false;
  const text = t(lang, "contact-dm", { id: o.id, product: escapeHtml(o.product), phone: escapeHtml(o.phone), client: mention(o.user) });
  return withClientButton(clientUrls(o.user, o.phone), t(lang, "btn-open-client"), (kb) =>
    api.sendMessage(toUserId, text, { parse_mode: "HTML", link_preview_options: { is_disabled: true }, ...(kb ? { reply_markup: kb } : {}) }),
  ).then(
    () => true,
    () => false,
  );
}

/** Guruhdan bosilganda yuborilgan kontaktlar: /start ow_<id> ikkinchi marta yubormasligi uchun. */
const recentContactDm = new Map<string, number>();
export function rememberContactDm(userId: number, orderId: number): void {
  const now = Date.now();
  for (const [k, at] of recentContactDm) if (now - at > 120_000) recentContactDm.delete(k);
  recentContactDm.set(`${userId}:${orderId}`, now);
}
export function contactDmRecentlySent(userId: number, orderId: number): boolean {
  const at = recentContactDm.get(`${userId}:${orderId}`);
  return at !== undefined && Date.now() - at < 120_000;
}
