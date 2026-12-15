/**
 * Nasiya (bo'lib to'lash).
 * Admin panelda: yoqish/o'chirish, shartlar (tartib raqami bilan), muddatlar (oy + foiz), summa chegarasi.
 * Mijoz tasdiqlagan ariza nasiya uchun ulangan sotuvchilar kanaliga post bo'lib tushadi.
 */
import { GrammyError, type Api } from "grammy";
import { config } from "../config.ts";
import { prisma } from "../db.ts";
import type { NasiyaCondition, NasiyaOrder, NasiyaPlan, User } from "../generated/prisma/client.ts";
import { t } from "../i18n.ts";
import { escapeHtml } from "../lib/text.ts";
import { logger } from "../logger.ts";
import { clientUrls, mention, normalizeProduct, startOfTashkentDay, withClientButton } from "./orders.ts";
import { deleteRawSettings, getRawSetting, setRawSettings } from "./settings.ts";

// ───────────── Sozlamalar ─────────────

const K = {
  enabled: "nasiya_enabled",
  min: "nasiya_min_amount",
  max: "nasiya_max_amount",
  chatId: "nasiya_channel_id",
  title: "nasiya_channel_title",
  link: "nasiya_channel_link",
  admin: "nasiya_channel_admin",
  examples: "nasiya_examples",
} as const;

/** Mijoz kiritadigan summaning texnik chegarasi (admin chegarasi bo'lmasa ham). */
export const AMOUNT_HARD_MAX = 10_000_000_000;
export const MONTHS_MAX = 60;
export const PERCENT_MAX = 500;
export const CONDITION_MAX = 1000;
export const PRODUCT_MAX = 200;
export const EXAMPLES_MAX = 5;
export const EXAMPLE_NAME_MAX = 60;

export type NasiyaChannel = { chatId: bigint; title: string; link: string; botIsAdmin: boolean };
export type NasiyaConfig = { enabled: boolean; minAmount: number; maxAmount: number; channel: NasiyaChannel | null };

const int = (v: string) => {
  const n = Number.parseInt(v, 10);
  return Number.isFinite(n) && n > 0 ? n : 0;
};

export async function nasiyaConfig(): Promise<NasiyaConfig> {
  const [enabled, min, max, chatId, title, link, admin] = await Promise.all(
    [K.enabled, K.min, K.max, K.chatId, K.title, K.link, K.admin].map((k) => getRawSetting(k)),
  );
  const channel = /^-?\d+$/.test(chatId ?? "")
    ? { chatId: BigInt(chatId!), title: title || chatId!, link: link ?? "", botIsAdmin: admin !== "0" }
    : null;
  return { enabled: enabled === "1", minAmount: int(min!), maxAmount: int(max!), channel };
}

export async function setNasiyaEnabled(on: boolean): Promise<void> {
  await setRawSettings({ [K.enabled]: on ? "1" : "0" });
}

/** 0 — chegara yo'q. */
export async function setNasiyaLimits(min: number, max: number): Promise<void> {
  await setRawSettings({ [K.min]: String(min), [K.max]: String(max) });
}

export async function setNasiyaChannel(ch: Omit<NasiyaChannel, "botIsAdmin">): Promise<void> {
  await setRawSettings({ [K.chatId]: String(ch.chatId), [K.title]: ch.title, [K.link]: ch.link, [K.admin]: "1" });
}

export async function setNasiyaBotAdmin(ok: boolean): Promise<void> {
  await setRawSettings({ [K.admin]: ok ? "1" : "0" });
}

export async function clearNasiyaChannel(): Promise<void> {
  await deleteRawSettings([K.chatId, K.title, K.link, K.admin]);
}

export async function isNasiyaChannel(chatId: bigint): Promise<boolean> {
  return (await nasiyaConfig()).channel?.chatId === chatId;
}

// ───────────── Shartlar va muddatlar ─────────────

export function listConditions(): Promise<NasiyaCondition[]> {
  return prisma.nasiyaCondition.findMany({ orderBy: [{ sortOrder: "asc" }, { id: "asc" }] });
}

export function listPlans(includeInactive = false): Promise<NasiyaPlan[]> {
  return prisma.nasiyaPlan.findMany({ where: includeInactive ? {} : { isActive: true }, orderBy: { months: "asc" } });
}

export async function activePlan(months: number): Promise<NasiyaPlan | null> {
  const p = await prisma.nasiyaPlan.findUnique({ where: { months } });
  return p?.isActive ? p : null;
}

// ───────────── Namuna tovarlar (shartlardan keyin taxminiy hisob) ─────────────

export type NasiyaExample = { name: string; price: number };

/** Admin hali hech narsa kiritmagan bo'lsa ko'rsatiladigan namunalar (panelda o'zgartiriladi / o'chiriladi). */
export const DEFAULT_EXAMPLES: NasiyaExample[] = [
  { name: "Samsung Galaxy A55", price: 4_500_000 },
  { name: "iPhone 15 128GB", price: 10_000_000 },
];

const validExample = (x: unknown): x is NasiyaExample =>
  typeof x === "object" && x !== null &&
  typeof (x as NasiyaExample).name === "string" && (x as NasiyaExample).name.trim().length > 0 &&
  Number.isSafeInteger((x as NasiyaExample).price) && (x as NasiyaExample).price > 0;

export async function listExamples(): Promise<NasiyaExample[]> {
  const raw = await getRawSetting(K.examples);
  if (!raw) return DEFAULT_EXAMPLES;
  try {
    const v: unknown = JSON.parse(raw);
    return Array.isArray(v) ? v.filter(validExample).slice(0, EXAMPLES_MAX) : [];
  } catch {
    return [];
  }
}

/** Bo'sh ro'yxat ham saqlanadi — namunalar ko'rsatilmaydi. */
export async function saveExamples(list: NasiyaExample[]): Promise<void> {
  await setRawSettings({ [K.examples]: JSON.stringify(list.slice(0, EXAMPLES_MAX)) });
}

export type Availability = "ok" | "disabled" | "no_plans" | "no_channel";

/** Mijozga nasiya ko'rsatsa bo'ladimi: yoqilgan, kamida bitta muddat va ishlaydigan kanal bor. */
export async function nasiyaAvailability(): Promise<Availability> {
  const cfg = await nasiyaConfig();
  if (!cfg.enabled) return "disabled";
  if (!cfg.channel?.botIsAdmin) return "no_channel";
  if (!(await prisma.nasiyaPlan.count({ where: { isActive: true } }))) return "no_plans";
  return "ok";
}

// ───────────── Hisob-kitob ─────────────

export type Calc = { markup: number; total: number; monthly: number };

/**
 * Ustama — tovar narxiga bir martalik foiz (muddat uchun belgilangan).
 * Jami = narx + narx × foiz / 100 (so'mgacha yaxlitlanadi); oylik = jami / oy (yuqoriga yaxlitlanadi).
 */
export function calcNasiya(amount: number, percent: number, months: number): Calc {
  const markup = Math.round((amount * percent) / 100);
  const total = amount + markup;
  return { markup, total, monthly: Math.ceil(total / Math.max(1, months)) };
}

/**
 * Oyma-oy to'lov jadvali, yig'indisi aniq jamiga teng: birinchi oylar `monthly` (yuqoriga yaxlitlangan),
 * qolganlari 1 so'm kam. Masalan 1 000 000 / 3 → 333 334, 333 333, 333 333.
 */
export function nasiyaSchedule(amount: number, percent: number, months: number): number[] {
  const { total } = calcNasiya(amount, percent, months);
  const n = Math.max(1, months);
  const base = Math.floor(total / n);
  const extra = total - base * n;
  return Array.from({ length: n }, (_, i) => base + (i < extra ? 1 : 0));
}

/** «5 000 000», «5,000,000», «5000000 so'm», «5 mln», «2.5 млн» → so'm. Noto'g'ri bo'lsa null. */
export function parseAmount(input: string): number | null {
  const s = input.toLowerCase().replace(/\s+/g, " ").trim();
  const mln = s.match(/^(\d+(?:[.,]\d{1,3})?)\s*(?:mln|million|миллион|млн)\.?(?:\s*(?:so'?m|sum|сум|сўм))?$/);
  if (mln) {
    const n = Math.round(Number.parseFloat(mln[1]!.replace(",", ".")) * 1_000_000);
    return n > 0 && n <= AMOUNT_HARD_MAX ? n : null;
  }
  const plain = s.replace(/\s*(?:so['ʻ‘’]?m|sum|сум|сўм|uzs)\.?$/, "");
  if (!/^\d{1,3}(?:[ .,'’]?\d{3})*$|^\d+$/.test(plain)) return null;
  const n = Number(plain.replace(/\D/g, ""));
  return Number.isSafeInteger(n) && n > 0 && n <= AMOUNT_HARD_MAX ? n : null;
}

/** 5000000 → «5 000 000» */
export function fmtSum(n: number | bigint): string {
  return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, " ");
}

/** 12 → «12», 12.5 → «12.5» */
export function fmtPercent(p: number): string {
  return String(Math.round(p * 100) / 100);
}

// ───────────── Cheklovlar ─────────────

export async function countNasiyaToday(userId: bigint): Promise<number> {
  return prisma.nasiyaOrder.count({ where: { userId, createdAt: { gte: startOfTashkentDay() } } });
}

/** Bir xil tovar va summani 24 soat ichida qayta yuborishni aniqlaydi. */
export async function isNasiyaDuplicate(userId: bigint, product: string, amount: number): Promise<boolean> {
  const recent = await prisma.nasiyaOrder.findMany({
    where: { userId, status: "new", createdAt: { gte: new Date(Date.now() - 24 * 3600 * 1000) } },
    select: { product: true, amount: true },
  });
  const key = normalizeProduct(product);
  return recent.some((o) => normalizeProduct(o.product) === key && o.amount === BigInt(amount));
}

// ───────────── Kanalga yuborish ─────────────

export class NasiyaChannelError extends Error {}

type Client = Pick<User, "id" | "fullName" | "username">;

export function nasiyaChannelText(o: NasiyaOrder, client: Client, footer?: string): string {
  const body = t(config.GROUP_LOCALE, "nasiya-channel-order", {
    id: o.id,
    product: escapeHtml(o.product),
    amount: fmtSum(o.amount),
    months: String(o.months),
    percent: fmtPercent(o.percent),
    total: fmtSum(o.total),
    monthly: fmtSum(o.monthly),
    client: mention(client),
    phone: escapeHtml(o.phone),
    userId: String(client.id),
  });
  return footer ? `${body}\n\n${footer}` : body;
}

/** Arizani nasiya kanaliga «📞 Mijoz bilan bog'lanish» tugmasi bilan yuboradi. */
export async function sendNasiyaToChannel(api: Api, orderId: number): Promise<void> {
  const o = await prisma.nasiyaOrder.findUnique({ where: { id: orderId }, include: { user: true } });
  if (!o) throw new Error(`nasiya order ${orderId} not found`);
  const ch = (await nasiyaConfig()).channel;
  if (!ch?.botIsAdmin) throw new NasiyaChannelError();

  const m = await withClientButton(clientUrls(o.user, o.phone), t(config.GROUP_LOCALE, "btn-contact-client"), (kb) =>
    api.sendMessage(Number(ch.chatId), nasiyaChannelText(o, o.user), {
      parse_mode: "HTML",
      link_preview_options: { is_disabled: true },
      ...(kb ? { reply_markup: kb } : {}),
    }),
  );
  await prisma.nasiyaOrder.update({ where: { id: o.id }, data: { channelChatId: ch.chatId, channelMessageId: m.message_id } });
}

/** Kanal postini joriy holatga keltiradi (masalan, mijoz bekor qilsa — tugma olinadi). */
export async function refreshNasiyaPost(api: Api, orderId: number): Promise<void> {
  const o = await prisma.nasiyaOrder.findUnique({ where: { id: orderId }, include: { user: true } });
  if (!o?.channelChatId || !o.channelMessageId) return;
  const footer = o.status === "cancelled" ? t(config.GROUP_LOCALE, "nasiya-channel-cancelled") : undefined;
  const urls = o.status === "new" ? clientUrls(o.user, o.phone) : [];
  await withClientButton(urls, t(config.GROUP_LOCALE, "btn-contact-client"), (kb) =>
    api.editMessageText(Number(o.channelChatId), o.channelMessageId!, nasiyaChannelText(o, o.user, footer), {
      parse_mode: "HTML",
      link_preview_options: { is_disabled: true },
      ...(kb ? { reply_markup: kb } : {}),
    }),
  ).catch((err) => {
    if (err instanceof GrammyError && /message is not modified/i.test(err.description)) return;
    logger.warn({ err, orderId }, "refresh nasiya post failed");
  });
}
