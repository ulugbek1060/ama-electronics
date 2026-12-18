/**
 * Trade In (narxlash): mijoz eski tovarining nomini yozadi va tasdiqlaydi —
 * ariza Trade In kanaliga post bo'lib tushadi, kanal xodimlari mijoz bilan bog'lanib narxini aytadi.
 * (Jadvaldagi condition / photos ustunlari avvalgi versiyadan qolgan — endi to'ldirilmaydi.)
 * Yoqish/o'chirish va kanal — settings jadvalida (tradein_*), kanal botni admin qilib yoki /link orqali ulanadi.
 */
import { GrammyError, type Api } from "grammy";
import { config } from "../config.ts";
import { prisma } from "../db.ts";
import type { TradeInRequest, User } from "../generated/prisma/client.ts";
import { t } from "../i18n.ts";
import { escapeHtml } from "../lib/text.ts";
import { logger } from "../logger.ts";
import { clientUrls, mention, startOfTashkentDay, withClientButton } from "./orders.ts";
import { deleteRawSettings, getRawSetting, setRawSettings } from "./settings.ts";

export const PRODUCT_MIN = 2;
export const PRODUCT_MAX = 200;

// ───────────── Sozlamalar ─────────────

const K = {
  enabled: "tradein_enabled",
  chatId: "tradein_channel_id",
  title: "tradein_channel_title",
  link: "tradein_channel_link",
  botAdmin: "tradein_bot_admin",
} as const;

export async function tradeinEnabled(): Promise<boolean> {
  return (await getRawSetting(K.enabled)) === "1";
}

export async function setTradeinEnabled(on: boolean): Promise<void> {
  await setRawSettings({ [K.enabled]: on ? "1" : "0" });
}

export type TradeinChannel = { chatId: bigint; title: string; link: string; botIsAdmin: boolean };

export async function tradeinChannel(): Promise<TradeinChannel | null> {
  const raw = await getRawSetting(K.chatId);
  if (!/^-?\d+$/.test(raw)) return null;
  return {
    chatId: BigInt(raw),
    title: await getRawSetting(K.title),
    link: await getRawSetting(K.link),
    botIsAdmin: (await getRawSetting(K.botAdmin)) === "1",
  };
}

/** Kanalni ulaydi; avval boshqa kanal ulangan bo'lsa — uning nomi qaytariladi. */
export async function setTradeinChannel(ch: { chatId: bigint; title: string; link: string }): Promise<string | null> {
  const prev = await tradeinChannel();
  await setRawSettings({ [K.chatId]: String(ch.chatId), [K.title]: ch.title, [K.link]: ch.link, [K.botAdmin]: "1" });
  return prev && prev.chatId !== ch.chatId ? prev.title || String(prev.chatId) : null;
}

export async function clearTradeinChannel(): Promise<void> {
  await deleteRawSettings([K.chatId, K.title, K.link, K.botAdmin]);
}

export async function isTradeinChannel(chatId: bigint): Promise<boolean> {
  return (await tradeinChannel())?.chatId === chatId;
}

/** Bot kanalda admin bo'ldi / huquqi olindi. Bu Trade In kanali bo'lsa — true. */
export async function setTradeinBotAdmin(chatId: bigint, ok: boolean): Promise<boolean> {
  if (!(await isTradeinChannel(chatId))) return false;
  await setRawSettings({ [K.botAdmin]: ok ? "1" : "0" });
  return true;
}

export type TradeinAvailability = "ok" | "disabled" | "no_channel";

/** Mijozga «🔄 Trade In» ko'rsatsa bo'ladimi: yoqilgan va kanal ulangan (bot admin). */
export async function tradeinAvailability(): Promise<TradeinAvailability> {
  if (!(await tradeinEnabled())) return "disabled";
  const ch = await tradeinChannel();
  return ch?.botIsAdmin ? "ok" : "no_channel";
}

// ───────────── Cheklovlar ─────────────

export async function countTradeinToday(userId: bigint): Promise<number> {
  return prisma.tradeInRequest.count({ where: { userId, createdAt: { gte: startOfTashkentDay() } } });
}

// ───────────── Kanalga yuborish ─────────────

export class TradeinChannelError extends Error {}

type Client = Pick<User, "id" | "fullName" | "username">;

export function tradeinChannelText(r: TradeInRequest, client: Client, footer?: string): string {
  const L = config.GROUP_LOCALE;
  const text = t(L, "tradein-channel", {
    id: String(r.id),
    product: escapeHtml(r.product),
    phone: escapeHtml(r.phone),
    client: mention(client),
    userId: String(client.id),
  });
  return footer ? `${text}\n\n${footer}` : text;
}

/** Arizani Trade In kanaliga «📞 Mijoz bilan bog'lanish» tugmasi bilan yuboradi. */
export async function sendTradeinToChannel(api: Api, requestId: number): Promise<void> {
  const r = await prisma.tradeInRequest.findUnique({ where: { id: requestId }, include: { user: true } });
  if (!r) throw new Error(`tradein request ${requestId} not found`);
  const ch = await tradeinChannel();
  if (!ch?.botIsAdmin) throw new TradeinChannelError();
  const chatId = Number(ch.chatId);

  const m = await withClientButton(clientUrls(r.user, r.phone), t(config.GROUP_LOCALE, "btn-contact-client"), (kb) =>
    api.sendMessage(chatId, tradeinChannelText(r, r.user), {
      parse_mode: "HTML",
      link_preview_options: { is_disabled: true },
      ...(kb ? { reply_markup: kb } : {}),
    }),
  );
  await prisma.tradeInRequest.update({ where: { id: r.id }, data: { channelChatId: ch.chatId, channelMessageId: m.message_id } });
}

/** Kanal postini joriy holatga keltiradi (mijoz bekor qilsa — izoh qo'shiladi, tugma olinadi). */
export async function refreshTradeinPost(api: Api, requestId: number): Promise<void> {
  const r = await prisma.tradeInRequest.findUnique({ where: { id: requestId }, include: { user: true } });
  if (!r?.channelChatId || !r.channelMessageId) return;
  const footer = r.status === "cancelled" ? t(config.GROUP_LOCALE, "tradein-channel-cancelled") : undefined;
  const urls = r.status === "new" ? clientUrls(r.user, r.phone) : [];
  await withClientButton(urls, t(config.GROUP_LOCALE, "btn-contact-client"), (kb) =>
    api.editMessageText(Number(r.channelChatId), r.channelMessageId!, tradeinChannelText(r, r.user, footer), {
      parse_mode: "HTML",
      link_preview_options: { is_disabled: true },
      ...(kb ? { reply_markup: kb } : {}),
    }),
  ).catch((err) => {
    if (err instanceof GrammyError && /message is not modified/i.test(err.description)) return;
    logger.warn({ err, requestId }, "refresh tradein post failed");
  });
}
