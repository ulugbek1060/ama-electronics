/**
 * Nasiya (bo'lib to'lash) — bir nechta nasiya kompaniyasi.
 * Har bir kompaniyaning o'z shartlari, muddat/foizlari, narx chegarasi, eng kam boshlang'ich to'lovi
 * va arizalar tushadigan o'z Telegram kanali bor. Panelda umumiy yoqish/o'chirish ham bor.
 * Mijoz tasdiqlagan kompaniyaga ariza (barcha muddatlar hisobi bilan) shu kompaniya kanaliga post bo'lib tushadi;
 * muddatni kompaniya mijoz bilan kelishadi.
 * Foizlar mijozga ko'rsatilmaydi — faqat oylik va jami to'lov.
 */
import { GrammyError, type Api } from "grammy";
import { config } from "../config.ts";
import { prisma } from "../db.ts";
import type { NasiyaCompany, NasiyaCondition, NasiyaOrder, NasiyaPlan, Prisma, User } from "../generated/prisma/client.ts";
import { t } from "../i18n.ts";
import { escapeHtml } from "../lib/text.ts";
import { logger } from "../logger.ts";
import { clientUrls, mention, normalizeProduct, startOfTashkentDay, withClientButton } from "./orders.ts";
import { getRawSetting, setRawSettings } from "./settings.ts";

/** Mijoz kiritadigan summaning texnik chegarasi (kompaniya chegarasi bo'lmasa ham). */
export const AMOUNT_HARD_MAX = 10_000_000_000;
export const MONTHS_MAX = 60;
export const PERCENT_MAX = 500;
export const CONDITION_MAX = 1000;
export const PRODUCT_MAX = 200;
export const COMPANY_NAME_MAX = 60;
/** Admin belgilaydigan eng kam boshlang'ich to'lov foizi chegarasi. */
export const MIN_DOWN_MAX = 90;

// ───────────── Umumiy yoqish/o'chirish ─────────────

const ENABLED = "nasiya_enabled";

export async function nasiyaEnabled(): Promise<boolean> {
  return (await getRawSetting(ENABLED)) === "1";
}

export async function setNasiyaEnabled(on: boolean): Promise<void> {
  await setRawSettings({ [ENABLED]: on ? "1" : "0" });
}

// ───────────── Kompaniyalar ─────────────

export type CompanyFull = NasiyaCompany & { plans: NasiyaPlan[]; conditions: NasiyaCondition[] };

const FULL = {
  plans: { orderBy: { months: "asc" } },
  conditions: { orderBy: [{ sortOrder: "asc" }, { id: "asc" }] },
} satisfies Prisma.NasiyaCompanyInclude;

/** Panel uchun: barcha kompaniyalar (o'chiqlari ham), barcha muddatlari bilan. */
export function listCompanies(): Promise<CompanyFull[]> {
  return prisma.nasiyaCompany.findMany({ orderBy: [{ sortOrder: "asc" }, { id: "asc" }], include: FULL });
}

export function getCompany(id: number): Promise<CompanyFull | null> {
  return prisma.nasiyaCompany.findUnique({ where: { id }, include: FULL });
}

/** Kompaniya mijozga ko'rsatiladimi: yoqilgan, kanali ulangan (bot admin) va kamida bitta faol muddati bor. */
export function companyReady(c: CompanyFull): boolean {
  return c.isActive && c.channelChatId !== null && c.botIsAdmin && c.plans.some((p) => p.isActive);
}

/** Mijozga ko'rsatiladigan kompaniyalar, faqat faol muddatlari bilan. */
export async function readyCompanies(): Promise<CompanyFull[]> {
  const list = await prisma.nasiyaCompany.findMany({
    where: { isActive: true, botIsAdmin: true, channelChatId: { not: null } },
    orderBy: [{ sortOrder: "asc" }, { id: "asc" }],
    include: { conditions: FULL.conditions, plans: { where: { isActive: true }, orderBy: { months: "asc" } } },
  });
  return list.filter((c) => c.plans.length > 0);
}

/** Bitta tayyor kompaniya (faol muddatlari bilan) yoki null. */
export async function readyCompany(id: number): Promise<CompanyFull | null> {
  const c = await getCompany(id);
  if (!c || !companyReady(c)) return null;
  return { ...c, plans: c.plans.filter((p) => p.isActive) };
}

export type Availability = "ok" | "disabled" | "no_companies";

/** Mijozga «💳 Rasrochka» ko'rsatsa bo'ladimi: yoqilgan va kamida bitta tayyor kompaniya bor. */
export async function nasiyaAvailability(): Promise<Availability> {
  if (!(await nasiyaEnabled())) return "disabled";
  return (await readyCompanies()).length ? "ok" : "no_companies";
}

// ───────────── Kanallar ─────────────

export function companyByChannel(chatId: bigint): Promise<NasiyaCompany | null> {
  return prisma.nasiyaCompany.findUnique({ where: { channelChatId: chatId } });
}

export async function isNasiyaChannel(chatId: bigint): Promise<boolean> {
  return (await prisma.nasiyaCompany.count({ where: { channelChatId: chatId } })) > 0;
}

/**
 * Kanalni kompaniyaga ulaydi. Bu kanal boshqa kompaniyaga ulangan bo'lsa — u yerdan uziladi.
 * Avvalgi holat qaytariladi (xabar uchun).
 */
export async function setCompanyChannel(
  companyId: number,
  ch: { chatId: bigint; title: string; link: string },
): Promise<{ prevTitle: string | null; movedFrom: string | null }> {
  return prisma.$transaction(async (tx) => {
    const company = await tx.nasiyaCompany.findUniqueOrThrow({ where: { id: companyId } });
    const other = await tx.nasiyaCompany.findUnique({ where: { channelChatId: ch.chatId } });
    if (other && other.id !== companyId) {
      await tx.nasiyaCompany.update({ where: { id: other.id }, data: { channelChatId: null, channelTitle: "", channelLink: "", botIsAdmin: false } });
    }
    await tx.nasiyaCompany.update({
      where: { id: companyId },
      data: { channelChatId: ch.chatId, channelTitle: ch.title, channelLink: ch.link, botIsAdmin: true },
    });
    const prevTitle = company.channelChatId !== null && company.channelChatId !== ch.chatId ? company.channelTitle || String(company.channelChatId) : null;
    return { prevTitle, movedFrom: other && other.id !== companyId ? other.name : null };
  });
}

/** Bot kanalda admin bo'ldi / huquqi olindi. O'zgargan kompaniyalar nomi qaytariladi. */
export async function setChannelBotAdmin(chatId: bigint, ok: boolean): Promise<string[]> {
  const list = await prisma.nasiyaCompany.findMany({ where: { channelChatId: chatId }, select: { name: true } });
  await prisma.nasiyaCompany.updateMany({ where: { channelChatId: chatId }, data: { botIsAdmin: ok } });
  return list.map((c) => c.name);
}

export async function clearCompanyChannel(companyId: number): Promise<void> {
  await prisma.nasiyaCompany.updateMany({
    where: { id: companyId },
    data: { channelChatId: null, channelTitle: "", channelLink: "", botIsAdmin: false },
  });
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
 * Oyma-oy to'lov grafigi, yig'indisi aniq oylab to'lanadigan summaga teng: birinchi oylar `monthly` (yuqoriga yaxlitlangan),
 * qolganlari 1 so'm kam. Masalan 1 000 000 / 3 → 333 334, 333 333, 333 333.
 */
export function nasiyaSchedule(amount: number, percent: number, months: number, down = 0): number[] {
  const { credit } = calcNasiya(amount, percent, months, down);
  const n = Math.max(1, months);
  const base = Math.floor(credit / n);
  const extra = credit - base * n;
  return Array.from({ length: n }, (_, i) => base + (i < extra ? 1 : 0));
}

/** Narx uchun eng kam boshlang'ich to'lov (so'm, yuqoriga yaxlitlanadi). */
export function minDownFor(amount: number, percent: number): number {
  return percent > 0 ? Math.ceil((amount * percent) / 100) : 0;
}

/** Kompaniya bu narx va boshlang'ich to'lov bilan nasiya beradimi; bermasa — sababi. */
export type Eligibility =
  | { ok: true }
  | { ok: false; reason: "amount_min"; min: number }
  | { ok: false; reason: "amount_max"; max: number }
  | { ok: false; reason: "down_min"; min: number };

export function eligibility(c: Pick<NasiyaCompany, "minAmount" | "maxAmount" | "minDownPercent">, amount: number, down: number): Eligibility {
  const min = Number(c.minAmount);
  const max = Number(c.maxAmount);
  if (min && amount < min) return { ok: false, reason: "amount_min", min };
  if (max && amount > max) return { ok: false, reason: "amount_max", max };
  const minDown = minDownFor(amount, c.minDownPercent);
  if (down < minDown) return { ok: false, reason: "down_min", min: minDown };
  return { ok: true };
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

/** Bir xil tovar va summani shu kompaniyaga 24 soat ichida qayta yuborishni aniqlaydi. */
export async function isNasiyaDuplicate(userId: bigint, companyId: number, product: string, amount: number): Promise<boolean> {
  const recent = await prisma.nasiyaOrder.findMany({
    where: { userId, companyId, status: "new", createdAt: { gte: new Date(Date.now() - 24 * 3600 * 1000) } },
    select: { product: true, amount: true },
  });
  const key = normalizeProduct(product);
  return recent.some((o) => normalizeProduct(o.product) === key && o.amount === BigInt(amount));
}

// ───────────── Kanalga yuborish ─────────────

export class NasiyaChannelError extends Error {}

type Client = Pick<User, "id" | "fullName" | "username">;

/** Bir muddat bo'yicha hisob (ariza vaqtidagi foiz bilan). */
export type NasiyaTerm = { months: number; percent: number; monthly: number; total: number };

/** Kompaniyaning barcha faol muddatlari bo'yicha hisob. */
export function companyTerms(plans: Array<Pick<NasiyaPlan, "months" | "percent">>, amount: number, down: number): NasiyaTerm[] {
  return plans.map((p) => {
    const x = calcNasiya(amount, p.percent, p.months, down);
    return { months: p.months, percent: p.percent, monthly: x.monthly, total: x.total };
  });
}

/** Arizadagi muddatlar: yangi arizalarda — terms, avvalgilarida — tanlangan bitta muddat. */
export function orderTerms(o: Pick<NasiyaOrder, "terms" | "months" | "percent" | "monthly" | "total">): NasiyaTerm[] {
  if (Array.isArray(o.terms) && o.terms.length) return o.terms as unknown as NasiyaTerm[];
  return o.months > 0 ? [{ months: o.months, percent: o.percent, monthly: Number(o.monthly), total: Number(o.total) }] : [];
}

/** «6, 12» */
export const termMonths = (terms: NasiyaTerm[]) => terms.map((x) => x.months).join(", ");

export function nasiyaChannelText(o: NasiyaOrder, client: Client, footer?: string): string {
  const L = config.GROUP_LOCALE;
  const common = {
    id: o.id,
    company: escapeHtml(o.companyName),
    amount: fmtSum(o.amount),
    down: o.downPayment > 0n ? t(L, "nasiya-down-sum", { sum: fmtSum(o.downPayment) }) : t(L, "nasiya-down-none"),
    rest: fmtSum(o.amount - o.downPayment),
    client: mention(client),
    phone: escapeHtml(o.phone),
    userId: String(client.id),
  };
  let body: string;
  if (o.months > 0) {
    // avvalgi versiya: mijoz bitta muddat tanlagan
    const schedule = nasiyaSchedule(Number(o.amount), o.percent, o.months, Number(o.downPayment));
    body = t(L, "nasiya-channel-order", {
      ...common,
      months: String(o.months),
      percent: fmtPercent(o.percent),
      total: fmtSum(o.total),
      monthly: fmtSum(o.monthly),
      schedule: schedule.map((sum, i) => t(L, "nasiya-schedule-row", { n: String(i + 1), sum: fmtSum(sum) })).join("\n"),
    });
  } else {
    const terms = orderTerms(o)
      .map((x) =>
        t(L, "nasiya-channel-term", { months: String(x.months), percent: fmtPercent(x.percent), monthly: fmtSum(x.monthly), total: fmtSum(x.total) }),
      )
      .join("\n");
    body = t(L, "nasiya-channel-order-terms", { ...common, terms });
  }
  // Tovar nomi endi so'ralmaydi; avvalgi arizalarda bo'lsa — sarlavhadan keyin ko'rsatiladi
  const lines = body.split("\n");
  if (o.product) lines.splice(2, 0, `📦 <b>${escapeHtml(o.product)}</b>`);
  const text = lines.join("\n");
  return footer ? `${text}\n\n${footer}` : text;
}

/** Arizani tanlangan kompaniya kanaliga «📞 Mijoz bilan bog'lanish» tugmasi bilan yuboradi. */
export async function sendNasiyaToChannel(api: Api, orderId: number): Promise<void> {
  const o = await prisma.nasiyaOrder.findUnique({ where: { id: orderId }, include: { user: true, company: true } });
  if (!o) throw new Error(`nasiya order ${orderId} not found`);
  const ch = o.company;
  if (!ch?.channelChatId || !ch.botIsAdmin) throw new NasiyaChannelError();
  const chatId = ch.channelChatId;

  const m = await withClientButton(clientUrls(o.user, o.phone), t(config.GROUP_LOCALE, "btn-contact-client"), (kb) =>
    api.sendMessage(Number(chatId), nasiyaChannelText(o, o.user), {
      parse_mode: "HTML",
      link_preview_options: { is_disabled: true },
      ...(kb ? { reply_markup: kb } : {}),
    }),
  );
  await prisma.nasiyaOrder.update({ where: { id: o.id }, data: { channelChatId: chatId, channelMessageId: m.message_id } });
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
