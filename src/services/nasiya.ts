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
  minDown: "nasiya_min_down_percent",
} as const;

/** Mijoz kiritadigan summaning texnik chegarasi (admin chegarasi bo'lmasa ham). */
export const AMOUNT_HARD_MAX = 10_000_000_000;
export const MONTHS_MAX = 60;
export const PERCENT_MAX = 500;
export const CONDITION_MAX = 1000;
export const PRODUCT_MAX = 200;
/** Admin belgilaydigan eng kam boshlang'ich to'lov foizi chegarasi. */
export const MIN_DOWN_MAX = 90;

export type NasiyaChannel = { chatId: bigint; title: string; link: string; botIsAdmin: boolean };
export type NasiyaConfig = {
  enabled: boolean;
  minAmount: number;
  maxAmount: number;
  /** Eng kam boshlang'ich to'lov, narxdan % (0 — boshlang'ich to'lovsiz ham mumkin). */
  minDownPercent: number;
  channel: NasiyaChannel | null;
};

const int = (v: string) => {
  const n = Number.parseInt(v, 10);
  return Number.isFinite(n) && n > 0 ? n : 0;
};

export async function nasiyaConfig(): Promise<NasiyaConfig> {
  const [enabled, min, max, chatId, title, link, admin, minDown] = await Promise.all(
    [K.enabled, K.min, K.max, K.chatId, K.title, K.link, K.admin, K.minDown].map((k) => getRawSetting(k)),
  );
  const downPct = Number(minDown);
  const channel = /^-?\d+$/.test(chatId ?? "")
    ? { chatId: BigInt(chatId!), title: title || chatId!, link: link ?? "", botIsAdmin: admin !== "0" }
    : null;
  return {
    enabled: enabled === "1",
    minAmount: int(min!),
    maxAmount: int(max!),
    minDownPercent: Number.isFinite(downPct) && downPct > 0 && downPct <= MIN_DOWN_MAX ? downPct : 0,
    channel,
  };
}

export async function setNasiyaEnabled(on: boolean): Promise<void> {
  await setRawSettings({ [K.enabled]: on ? "1" : "0" });
}

/** 0 — boshlang'ich to'lov majburiy emas. */
export async function setNasiyaMinDown(percent: number): Promise<void> {
  await setRawSettings({ [K.minDown]: String(percent) });
}

/** Narx uchun eng kam boshlang'ich to'lov (so'm, yuqoriga yaxlitlanadi). */
export function minDownFor(amount: number, percent: number): number {
  return percent > 0 ? Math.ceil((amount * percent) / 100) : 0;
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

export type Calc = {
  /** nasiyaga qoladigan summa: narx − boshlang'ich to'lov */
  financed: number;
  markup: number;
  /** oylab to'lanadigan summa: qoldiq + ustama */
  credit: number;
  /** mijoz jami to'laydi: boshlang'ich + oylab to'lanadigan */
  total: number;
  monthly: number;
};

/**
 * Ustama — nasiyaga qolgan summaga (narx − boshlang'ich to'lov) bir martalik foiz.
 * Oylab = qoldiq + qoldiq × foiz / 100 (so'mgacha yaxlitlanadi); oylik = oylab / oy (yuqoriga yaxlitlanadi);
 * jami = boshlang'ich + oylab.
 */
export function calcNasiya(amount: number, percent: number, months: number, down = 0): Calc {
  const financed = Math.max(0, amount - down);
  const markup = Math.round((financed * percent) / 100);
  const credit = financed + markup;
  return { financed, markup, credit, total: down + credit, monthly: Math.ceil(credit / Math.max(1, months)) };
}

/**
 * Oyma-oy to'lov jadvali, yig'indisi aniq oylab to'lanadigan summaga teng: birinchi oylar `monthly` (yuqoriga yaxlitlangan),
 * qolganlari 1 so'm kam. Masalan 1 000 000 / 3 → 333 334, 333 333, 333 333.
 */
export function nasiyaSchedule(amount: number, percent: number, months: number, down = 0): number[] {
  const { credit } = calcNasiya(amount, percent, months, down);
  const n = Math.max(1, months);
  const base = Math.floor(credit / n);
  const extra = credit - base * n;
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
    down: o.downPayment > 0n
      ? t(config.GROUP_LOCALE, "nasiya-down-sum", { sum: fmtSum(o.downPayment) })
      : t(config.GROUP_LOCALE, "nasiya-down-none"),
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
