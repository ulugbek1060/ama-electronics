/**
 * Mijoz oqimi:
 * 1) Instagram → bot (?start=ig)  2) til  3) Telegram raqamini ulashish
 * 4) bo'lim  5) mahsulot nomi  6) tasdiqlash → zakaz sotuvchilar kanaliga
 * «💳 Nasiya» oqimi — handlers/nasiya.ts, «🔄 Trade In» — handlers/tradein.ts
 */
import { fileURLToPath } from "node:url";
import { Composer, InlineKeyboard, InputFile, Keyboard } from "grammy";
import type { Ctx } from "../context.ts";
import { prisma } from "../db.ts";
import { isLang, LANG_LABELS, LANGS, t } from "../i18n.ts";
import { escapeHtml, findBannedWord } from "../lib/text.ts";
import { ack, grid, idArg, navRow, render } from "../lib/ui.ts";
import { logger } from "../logger.ts";
import { categories, categoryLabel, getCategory, getCategoryBySlug, groupForCategory } from "../services/catalog.ts";
import {
  countToday,
  GroupUnavailableError,
  isDuplicate,
  markCancelledInGroup,
  contactDmRecentlySent,
  sendClientContact,
  sendOrderToGroup,
} from "../services/orders.ts";
import { fmtSum, nasiyaAvailability, orderTerms, refreshNasiyaPost, termMonths } from "../services/nasiya.ts";
import { getNumberSetting, getSetting } from "../services/settings.ts";
import { clearState, getState, setState } from "../services/state.ts";
import { notifyAdmins, setSourceOnce } from "../services/users.ts";
import { refreshTradeinPost, tradeinAvailability } from "../services/tradein.ts";
import { handleNasiyaText, startNasiya } from "./nasiya.ts";
import { handleTradeinText, startTradein } from "./tradein.ts";

export const clientHandlers = new Composer<Ctx>();
const priv = clientHandlers.chatType("private");

/** Til tanlanmagan bo'lsa deep link dagi bo'lim shu yerda kutib turadi. */
const pendingCategory = new Map<string, number>();

// ───────────── Ekranlar ─────────────

export async function showMainMenu(ctx: Ctx): Promise<void> {
  const kb = new InlineKeyboard().text(ctx.t("btn-order"), "order").row();
  if ((await nasiyaAvailability()) === "ok") kb.text(ctx.t("btn-nasiya"), "n").row();
  if ((await tradeinAvailability()) === "ok") kb.text(ctx.t("btn-tradein"), "ti").row();
  kb.text(ctx.t("btn-my"), "my")
    .text(ctx.t("btn-settings"), "set")
    .row();
  await render(ctx, ctx.t("main-title"), kb);
}

/**
 * Pastki doimiy menyu (reply keyboard). «💳 Nasiya» va «🔄 Trade In» — admin yoqqan va sozlangan bo'lsa,
 * «☎️ Aloqa» — admin matn kiritgan bo'lsa ko'rinadi.
 */
async function mainKeyboard(ctx: Ctx): Promise<Keyboard> {
  const kb = new Keyboard().text(ctx.t("btn-order")).row();
  if ((await nasiyaAvailability()) === "ok") kb.text(ctx.t("btn-nasiya")).row();
  if ((await tradeinAvailability()) === "ok") kb.text(ctx.t("btn-tradein")).row();
  kb.text(ctx.t("btn-my")).text(ctx.t("btn-settings")).row();
  if (await getSetting("support_text")) kb.text(ctx.t("btn-support")).row();
  return kb.resized().persistent();
}

/** Bosh ekran banneri (assets/ — src/ va dist/ dan bir xil masofada). */
const WELCOME_IMAGE = fileURLToPath(new URL("../../assets/welcome.jpg", import.meta.url));
/** Birinchi yuklashdan keyin Telegram file_id — rasm qayta yuklanmaydi. */
let welcomePhotoId: string | undefined;

/** Bosh ekran: banner + matn + pastki menyu (yangi xabar sifatida). */
async function sendMainMenu(ctx: Ctx): Promise<void> {
  const caption = ctx.t("main-title");
  const reply_markup = await mainKeyboard(ctx);
  try {
    const sent = await ctx.replyWithPhoto(welcomePhotoId ?? new InputFile(WELCOME_IMAGE), {
      caption,
      parse_mode: "HTML",
      reply_markup,
    });
    welcomePhotoId ??= sent.photo?.at(-1)?.file_id;
  } catch (err) {
    logger.warn({ err }, "welcome photo failed, sending text");
    welcomePhotoId = undefined;
    await ctx.reply(caption, { parse_mode: "HTML", reply_markup });
  }
}

function langKeyboard(): InlineKeyboard {
  const kb = new InlineKeyboard();
  LANGS.forEach((l) => kb.text(LANG_LABELS[l], `lang:${l}`).row());
  return kb;
}

/** 3-qadam: faqat o'z Telegram raqamini ulashish tugmasi (request_contact). */
async function askPhone(ctx: Ctx, categoryId?: number): Promise<void> {
  await setState(ctx.dbUser.id, { step: "phone", data: { categoryId } });
  const kb = new Keyboard().requestContact(ctx.t("btn-send-phone")).resized().oneTime();
  await ctx.reply(ctx.t("phone-ask"), { reply_markup: kb });
}

/** 4-qadam: bo'lim tanlash. */
async function showCategories(ctx: Ctx): Promise<void> {
  const list = await categories();
  const kb = grid(new InlineKeyboard(), list.map((c) => [categoryLabel(c, ctx.lang), `oc:${c.id}`]));
  navRow(ctx, kb);
  await render(ctx, ctx.t("choose-cat"), kb);
}

/** 5-qadam: mahsulot nomini so'rash (oldin cheklovlar tekshiriladi). */
async function askProduct(ctx: Ctx, categoryId: number): Promise<void> {
  const cat = await getCategory(categoryId);
  if (!cat?.isActive) return showCategories(ctx);
  const back = navRow(ctx, new InlineKeyboard(), "order");

  if (ctx.dbUser.isBanned) return void (await render(ctx, ctx.t("order-banned"), navRow(ctx, new InlineKeyboard())));
  const group = await groupForCategory(cat.id);
  if (!group?.botIsAdmin) return void (await render(ctx, ctx.t("order-no-group"), back));
  const limit = await getNumberSetting("daily_limit");
  if ((await countToday(ctx.dbUser.id)) >= limit) {
    return void (await render(ctx, ctx.t("order-limit", { limit }), navRow(ctx, new InlineKeyboard())));
  }

  await setState(ctx.dbUser.id, { step: "product", data: { categoryId: cat.id } });
  await render(ctx, ctx.t("ask-product", { category: escapeHtml(categoryLabel(cat, ctx.lang)) }), back);
}

/** Telefon bor-yo'qligiga qarab keyingi qadam. */
async function continueFlow(ctx: Ctx, categoryId?: number): Promise<void> {
  if (!ctx.dbUser.phone) return askPhone(ctx, categoryId);
  if (categoryId) return askProduct(ctx, categoryId);
  await sendMainMenu(ctx);
}

// ───────────── /start va til ─────────────

priv.command("start", async (ctx) => {
  const payload = (typeof ctx.match === "string" ? ctx.match : "").trim().toLowerCase();
  // Guruhdagi «💬 Mijozga yozish» → botni ochgan sotuvchiga mijoz kontakti
  const ow = payload.match(/^ow_(\d+)$/);
  if (ow) {
    const orderId = Number(ow[1]);
    const pressed = await prisma.orderContact.count({ where: { orderId, userId: ctx.dbUser.id } });
    if (pressed) {
      if (!contactDmRecentlySent(ctx.from.id, orderId)) await sendClientContact(ctx.api, ctx.from.id, orderId, ctx.lang);
      return;
    }
  }
  let categoryId: number | undefined;
  if (!ow && /^[a-z0-9_-]{1,64}$/.test(payload)) {
    // ?start=ig → manba; ?start=cat_smartfon yoki ?start=ig_cat_smartfon → bo'lim ham
    const m = payload.match(/(?:^|_)cat_([a-z0-9-]+)$/);
    if (m) categoryId = (await getCategoryBySlug(m[1]))?.id;
    const source = payload.replace(/_?cat_[a-z0-9-]+$/, "") || "link";
    await setSourceOnce(ctx.dbUser, source);
  }
  await clearState(ctx.dbUser.id);

  if (!ctx.dbUser.lang) {
    if (categoryId) pendingCategory.set(ctx.dbUser.id.toString(), categoryId);
    await ctx.reply(t("uz", "lang-choose"), { reply_markup: langKeyboard() });
    return;
  }
  await continueFlow(ctx, categoryId);
});

priv.callbackQuery(/^lang:(.+)$/, async (ctx) => {
  const lang = ctx.match[1];
  if (!isLang(lang)) return ack(ctx);
  const first = !ctx.dbUser.lang;
  await prisma.user.update({ where: { id: ctx.dbUser.id }, data: { lang } });
  ctx.dbUser.lang = lang;
  ctx.lang = lang;
  ctx.t = (key, vars) => t(lang, key, vars);
  await ack(ctx);
  const key = ctx.dbUser.id.toString();
  const categoryId = pendingCategory.get(key);
  pendingCategory.delete(key);
  if (first || categoryId) {
    await ctx.deleteMessage().catch(() => {});
    if (!ctx.dbUser.phone) return askPhone(ctx, categoryId);
    return categoryId ? askProduct(ctx, categoryId) : showCategories(ctx);
  }
  await showSettings(ctx);
  await ctx.reply(ctx.t("menu-hint"), { reply_markup: await mainKeyboard(ctx) });
});

priv.callbackQuery("m", async (ctx) => {
  await ack(ctx);
  await clearState(ctx.dbUser.id);
  await showMainMenu(ctx);
});

// ───────────── Zakaz ─────────────

priv.callbackQuery("order", async (ctx) => {
  await ack(ctx);
  await clearState(ctx.dbUser.id);
  if (!ctx.dbUser.phone) return askPhone(ctx);
  await showCategories(ctx);
});

priv.callbackQuery(/^oc:(\d+)$/, async (ctx) => {
  await ack(ctx);
  if (!ctx.dbUser.phone) return askPhone(ctx, idArg(ctx));
  await askProduct(ctx, idArg(ctx));
});

/** 6-qadam: mijoz zakazni tasdiqlaydi. */
async function showConfirm(ctx: Ctx, categoryId: number, product: string): Promise<void> {
  const cat = await getCategory(categoryId);
  if (!cat) return showCategories(ctx);
  await setState(ctx.dbUser.id, { step: "confirm", data: { categoryId, product } });
  const kb = new InlineKeyboard()
    .text(ctx.t("btn-confirm"), "oy")
    .row()
    .text(ctx.t("btn-change-product"), "oe")
    .text(ctx.t("btn-cancel"), "m")
    .row();
  const text = ctx.t("confirm", {
    category: escapeHtml(categoryLabel(cat, ctx.lang)),
    product: escapeHtml(product),
    phone: escapeHtml(ctx.dbUser.phone ?? ""),
  });
  await ctx.reply(text, { parse_mode: "HTML", reply_markup: kb });
}

priv.callbackQuery("oe", async (ctx) => {
  await ack(ctx);
  const s = await getState(ctx.dbUser.id);
  if (s?.step !== "confirm") return showMainMenu(ctx);
  await askProduct(ctx, s.data.categoryId);
});

priv.callbackQuery("oy", async (ctx) => {
  const s = await getState(ctx.dbUser.id);
  if (s?.step !== "confirm" || !ctx.dbUser.phone) {
    await ack(ctx);
    return showMainMenu(ctx);
  }
  const userId = ctx.dbUser.id;
  const { categoryId, product } = s.data;

  if (ctx.dbUser.isBanned) return ack(ctx, ctx.t("order-banned"), true);
  const limit = await getNumberSetting("daily_limit");
  if ((await countToday(userId)) >= limit) return ack(ctx, ctx.t("order-limit", { limit }), true);
  if (await isDuplicate(userId, product)) return ack(ctx, ctx.t("order-duplicate"), true);
  await ack(ctx);
  await clearState(userId);

  const order = await prisma.order.create({
    data: { userId, categoryId, product, phone: ctx.dbUser.phone, source: ctx.dbUser.source },
  });
  const kb = new InlineKeyboard().text(ctx.t("btn-order-again"), "order").row().text(ctx.t("btn-my"), "my").row();
  try {
    await sendOrderToGroup(ctx.api, order.id);
    await render(ctx, ctx.t("order-sent", { id: order.id }), kb);
  } catch (err) {
    logger.error({ err, orderId: order.id }, "send order to group failed");
    await prisma.order.update({ where: { id: order.id }, data: { status: "cancelled" } });
    const reason = err instanceof GroupUnavailableError ? "kanal ulanmagan yoki bot admin emas" : "Telegram xatosi";
    await notifyAdmins(ctx.api, `⚠️ Zakaz #${order.id} kanalga yuborilmadi (${reason}). Bo'lim #${categoryId}.`);
    await render(ctx, ctx.t("order-group-error"), kb);
  }
});

// ───────────── Mening zakazlarim ─────────────

async function showMyOrders(ctx: Ctx): Promise<void> {
  const [orders, nasiya, tradeins] = await Promise.all([
    prisma.order.findMany({ where: { userId: ctx.dbUser.id }, orderBy: { id: "desc" }, take: 10 }),
    // yuborilmay qolgan (failed) arizalar mijozga ko'rsatilmaydi — unga xato darhol aytilgan
    prisma.nasiyaOrder.findMany({ where: { userId: ctx.dbUser.id, status: { not: "failed" } }, orderBy: { id: "desc" }, take: 5 }),
    prisma.tradeInRequest.findMany({ where: { userId: ctx.dbUser.id, status: { not: "failed" } }, orderBy: { id: "desc" }, take: 5 }),
  ]);
  if (!orders.length && !nasiya.length && !tradeins.length) {
    await render(ctx, ctx.t("my-empty"), navRow(ctx, new InlineKeyboard().text(ctx.t("btn-order"), "order").row()));
    return;
  }
  const date = (d: Date) => d.toLocaleDateString("ru-RU", { timeZone: "Asia/Tashkent" });
  const lines: string[] = [];
  const kb = new InlineKeyboard();
  if (orders.length) lines.push(`<b>${ctx.t("my-title")}</b>`, "");
  for (const o of orders) {
    lines.push(`<b>#${o.id}</b> · ${escapeHtml(o.product)}`, `    ${ctx.t(`status-${o.status}`)} · ${date(o.createdAt)}`);
    if (o.status === "new") kb.text(ctx.t("btn-cancel-order", { id: o.id }), `ox:${o.id}`).row();
  }
  if (nasiya.length) lines.push(...(lines.length ? [""] : []), `<b>${ctx.t("my-nasiya-title")}</b>`, "");
  for (const o of nasiya) {
    lines.push(
      `<b>#${o.id}</b> · ${o.product ? `${escapeHtml(o.product)} · ` : ""}${fmtSum(o.amount)} so'm`,
      `    ${
        o.months > 0
          ? ctx.t("my-nasiya-line", { company: escapeHtml(o.companyName || "—"), months: String(o.months), monthly: fmtSum(o.monthly) })
          : ctx.t("my-nasiya-line-terms", { company: escapeHtml(o.companyName || "—"), months: termMonths(orderTerms(o)) })
      }`,
      `    ${ctx.t(`status-${o.status}`)} · ${date(o.createdAt)}`,
    );
    if (o.status === "new") kb.text(ctx.t("btn-cancel-nasiya", { id: o.id }), `nx:${o.id}`).row();
  }
  if (tradeins.length) lines.push(...(lines.length ? [""] : []), `<b>${ctx.t("my-tradein-title")}</b>`, "");
  for (const r of tradeins) {
    lines.push(
      `<b>#${r.id}</b> · ${escapeHtml(r.product)}${r.photos.length ? ` · 🖼 ${r.photos.length}` : ""}`,
      `    ${ctx.t(`tradein-status-${r.status}`)} · ${date(r.createdAt)}`,
    );
    if (r.status === "new") kb.text(ctx.t("btn-cancel-tradein", { id: String(r.id) }), `tx:${r.id}`).row();
  }
  navRow(ctx, kb);
  await render(ctx, lines.join("\n"), kb);
}

priv.command("my", showMyOrders);
priv.callbackQuery("my", async (ctx) => {
  await ack(ctx);
  await showMyOrders(ctx);
});

priv.callbackQuery(/^ox:(\d+)$/, async (ctx) => {
  const o = await prisma.order.findUnique({ where: { id: idArg(ctx) }, include: { user: true } });
  if (!o || o.userId !== ctx.dbUser.id || o.status !== "new") {
    await ack(ctx, ctx.t("order-not-found"), true);
    return showMyOrders(ctx);
  }
  const res = await prisma.order.updateMany({ where: { id: o.id, status: "new" }, data: { status: "cancelled" } });
  if (res.count) await markCancelledInGroup(ctx.api, o);
  await ack(ctx, ctx.t("order-cancelled"));
  await showMyOrders(ctx);
});

priv.callbackQuery(/^nx:(\d+)$/, async (ctx) => {
  const id = idArg(ctx);
  const res = await prisma.nasiyaOrder.updateMany({ where: { id, userId: ctx.dbUser.id, status: "new" }, data: { status: "cancelled" } });
  if (!res.count) {
    await ack(ctx, ctx.t("order-not-found"), true);
    return showMyOrders(ctx);
  }
  await refreshNasiyaPost(ctx.api, id);
  await ack(ctx, ctx.t("nasiya-cancelled"));
  await showMyOrders(ctx);
});

priv.callbackQuery(/^tx:(\d+)$/, async (ctx) => {
  const id = idArg(ctx);
  const res = await prisma.tradeInRequest.updateMany({ where: { id, userId: ctx.dbUser.id, status: "new" }, data: { status: "cancelled" } });
  if (!res.count) {
    await ack(ctx, ctx.t("order-not-found"), true);
    return showMyOrders(ctx);
  }
  await refreshTradeinPost(ctx.api, id);
  await ack(ctx, ctx.t("tradein-cancelled"));
  await showMyOrders(ctx);
});

// ───────────── Sozlamalar ─────────────

async function showSettings(ctx: Ctx): Promise<void> {
  const text = ctx.t("settings-title", { phone: ctx.dbUser.phone ? escapeHtml(ctx.dbUser.phone) : ctx.t("not-set") });
  const kb = new InlineKeyboard()
    .text(ctx.t("btn-change-lang"), "set:lang")
    .row()
    .text(ctx.t("btn-change-phone"), "set:phone")
    .row();
  await render(ctx, text, navRow(ctx, kb));
}

priv.command("settings", showSettings);
priv.callbackQuery("set", async (ctx) => {
  await ack(ctx);
  await showSettings(ctx);
});
priv.callbackQuery("set:lang", async (ctx) => {
  await ack(ctx);
  await render(ctx, ctx.t("lang-choose"), langKeyboard());
});
priv.callbackQuery("set:phone", async (ctx) => {
  await ack(ctx);
  await askPhone(ctx);
});

// ───────────── Kontakt va matn ─────────────

priv.on("message:contact", async (ctx, next) => {
  const s = await getState(ctx.dbUser.id);
  if (s?.step !== "phone") return next();
  const c = ctx.message.contact;
  if (c.user_id !== ctx.from.id) {
    await ctx.reply(ctx.t("phone-own-only"));
    return;
  }
  const phone = c.phone_number.startsWith("+") ? c.phone_number : `+${c.phone_number}`;
  await prisma.user.update({ where: { id: ctx.dbUser.id }, data: { phone } });
  ctx.dbUser.phone = phone;
  await clearState(ctx.dbUser.id);
  await ctx.reply(ctx.t("phone-saved"), { reply_markup: await mainKeyboard(ctx) });
  if (s.data.next === "nasiya") return startNasiya(ctx);
  if (s.data.next === "tradein") return startTradein(ctx);
  if (s.data.categoryId) return askProduct(ctx, s.data.categoryId);
  await showCategories(ctx);
});

/** Pastki menyu tugmalari — til almashtirilgan bo'lsa ham har uchala tildagi yozuv tushuniladi. */
const menuLabel = (key: string, ...legacy: string[]) => new Set([...LANGS.map((l) => t(l, key)), ...legacy]);
/** Oldingi yozuvlar: /start bosmagan mijozlarning eski pastki menyusi ham ishlaydi. */
const MENU = {
  order: menuLabel("btn-order", "🛒 Zakaz berish", "🛒 Заказ бериш", "🛒 Оставить заказ"),
  my: menuLabel("btn-my"),
  settings: menuLabel("btn-settings"),
  support: menuLabel("btn-support"),
  nasiya: menuLabel("btn-nasiya", "💳 Nasiya", "💳 Насия", "💳 Рассрочка"),
  tradein: menuLabel("btn-tradein"),
};

priv.on("message:text", async (ctx, next) => {
  const txt = ctx.message.text;
  if (MENU.order.has(txt)) {
    await clearState(ctx.dbUser.id);
    if (!ctx.dbUser.phone) return askPhone(ctx);
    return showCategories(ctx);
  }
  if (MENU.nasiya.has(txt)) return startNasiya(ctx);
  if (MENU.tradein.has(txt)) return startTradein(ctx);
  if (MENU.my.has(txt)) return showMyOrders(ctx);
  if (MENU.settings.has(txt)) return showSettings(ctx);
  if (MENU.support.has(txt)) {
    const support = await getSetting("support_text");
    if (support) return void (await ctx.reply(escapeHtml(support), { parse_mode: "HTML", link_preview_options: { is_disabled: true } }));
  }
  return next();
});

priv.on("message:text", async (ctx, next) => {
  if (ctx.message.text.startsWith("/")) return next();
  const s = await getState(ctx.dbUser.id);
  if (!s) return next();
  const text = ctx.message.text.trim().replace(/\s+/g, " ");

  if (s.step === "phone") {
    await ctx.reply(ctx.t("phone-own-only"), {
      reply_markup: new Keyboard().requestContact(ctx.t("btn-send-phone")).resized().oneTime(),
    });
    return;
  }
  if (await handleNasiyaText(ctx, s, text)) return;
  // holati ko'p qatorli bo'lishi mumkin — asl matn beriladi
  if (await handleTradeinText(ctx, s, ctx.message.text)) return;
  if (s.step === "product") {
    if (text.length < 2 || text.length > 200) {
      await ctx.reply(ctx.t("product-invalid"));
      return;
    }
    const bad = findBannedWord(text, await getSetting("banned_words"));
    if (bad) {
      await ctx.reply(ctx.t("order-bad-word", { word: bad }));
      return;
    }
    return showConfirm(ctx, s.data.categoryId, text);
  }
  // tasdiqlash bosqichida yangi matn — mahsulot nomini almashtirish
  if (s.step === "confirm" && text.length >= 2 && text.length <= 200) {
    return showConfirm(ctx, s.data.categoryId, text);
  }
  return next();
});
