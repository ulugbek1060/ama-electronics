/**
 * Trade In (narxlash) oqimi:
 * 1) «🔄 Trade In»  2) tovar nomi  3) tasdiqlash («✅ Yuborish» / «✏️ Nomini o'zgartirish»)
 * 4) ariza Trade In kanaliga «📞 Mijoz bilan bog'lanish» tugmasi bilan tushadi.
 */
import { Composer, InlineKeyboard, Keyboard } from "grammy";
import type { Ctx } from "../context.ts";
import { prisma } from "../db.ts";
import { escapeHtml, findBannedWord } from "../lib/text.ts";
import { ack, navRow, render } from "../lib/ui.ts";
import { logger } from "../logger.ts";
import { getNumberSetting, getSetting } from "../services/settings.ts";
import { clearState, getState, setState, type State } from "../services/state.ts";
import { countTradeinToday, PRODUCT_MAX, PRODUCT_MIN, sendTradeinToChannel, TradeinChannelError, tradeinAvailability } from "../services/tradein.ts";
import { notifyAdmins } from "../services/users.ts";

export const tradeinHandlers = new Composer<Ctx>();
const priv = tradeinHandlers.chatType("private");

const home = (ctx: Ctx) => navRow(ctx, new InlineKeyboard());

/** Ariza berish mumkinmi (bloklanmagan, kunlik limit). Mumkin bo'lmasa — sababi (matn). */
async function blockedReason(ctx: Ctx): Promise<string | null> {
  if (ctx.dbUser.isBanned) return ctx.t("order-banned");
  const limit = await getNumberSetting("daily_limit");
  if ((await countTradeinToday(ctx.dbUser.id)) >= limit) return ctx.t("order-limit", { limit });
  return null;
}

async function showOff(ctx: Ctx): Promise<void> {
  await clearState(ctx.dbUser.id);
  await render(ctx, ctx.t("tradein-off"), home(ctx));
}

const productOf = (s: State | null): string | null =>
  s?.step === "t_confirm" && typeof s.data.product === "string" && s.data.product ? s.data.product : null;

// ───────────── Ekranlar ─────────────

/** «🔄 Trade In» bosildi: tekshiruvlar, keyin tovar nomi so'raladi. */
export async function startTradein(ctx: Ctx): Promise<void> {
  await clearState(ctx.dbUser.id);
  if ((await tradeinAvailability()) !== "ok") return showOff(ctx);
  const reason = await blockedReason(ctx);
  if (reason) return void (await render(ctx, reason, home(ctx)));

  if (!ctx.dbUser.phone) {
    await setState(ctx.dbUser.id, { step: "phone", data: { next: "tradein" } });
    const kb = new Keyboard().requestContact(ctx.t("btn-send-phone")).resized().oneTime();
    await ctx.reply(ctx.t("phone-ask"), { reply_markup: kb });
    return;
  }
  await askProduct(ctx);
}

async function askProduct(ctx: Ctx): Promise<void> {
  await setState(ctx.dbUser.id, { step: "t_product", data: {} });
  await render(ctx, ctx.t("tradein-ask-product"), home(ctx));
}

/** Tasdiqlash ekrani. */
async function showConfirm(ctx: Ctx, product: string): Promise<void> {
  await setState(ctx.dbUser.id, { step: "t_confirm", data: { product } });
  const text = ctx.t("tradein-confirm", { product: escapeHtml(product), phone: escapeHtml(ctx.dbUser.phone ?? "") });
  const kb = new InlineKeyboard()
    .text(ctx.t("btn-tradein-send"), "ti:go")
    .row()
    .text(ctx.t("btn-tradein-edit-product"), "ti:p")
    .text(ctx.t("btn-cancel"), "m")
    .row();
  await ctx.reply(text, { parse_mode: "HTML", reply_markup: kb, link_preview_options: { is_disabled: true } });
}

// ───────────── Callbacklar ─────────────

priv.callbackQuery("ti", async (ctx) => {
  await ack(ctx);
  await startTradein(ctx);
});

/** Nomini o'zgartirish. */
priv.callbackQuery("ti:p", async (ctx) => {
  await ack(ctx);
  if (!productOf(await getState(ctx.dbUser.id))) return startTradein(ctx);
  await askProduct(ctx);
});

/** «✅ Yuborish»: hamma narsa qayta tekshiriladi, ariza Trade In kanaliga yuboriladi. */
priv.callbackQuery("ti:go", async (ctx) => {
  const product = productOf(await getState(ctx.dbUser.id));
  // ariza allaqachon yuborilgan (ikki marta bosish) yoki eski xabar
  if (!product || !ctx.dbUser.phone) return ack(ctx);
  const userId = ctx.dbUser.id;
  if ((await tradeinAvailability()) !== "ok") {
    await ack(ctx);
    return showOff(ctx);
  }
  const reason = await blockedReason(ctx);
  if (reason) return ack(ctx, reason, true);
  await ack(ctx);
  await clearState(userId);

  const r = await prisma.tradeInRequest.create({ data: { userId, product, condition: "", phone: ctx.dbUser.phone } });
  const kb = new InlineKeyboard().text(ctx.t("btn-tradein-again"), "ti").row().text(ctx.t("btn-my"), "my").row();
  try {
    await sendTradeinToChannel(ctx.api, r.id);
    await render(ctx, ctx.t("tradein-sent", { id: String(r.id) }), kb);
  } catch (err) {
    logger.error({ err, requestId: r.id }, "send tradein to channel failed");
    await prisma.tradeInRequest.update({ where: { id: r.id }, data: { status: "failed" } });
    const why = err instanceof TradeinChannelError ? "kanal ulanmagan yoki bot admin emas" : "Telegram xatosi";
    await notifyAdmins(ctx.api, `⚠️ Trade In arizasi #${r.id} kanalga yuborilmadi (${why}).`);
    await render(ctx, ctx.t("tradein-send-error"), home(ctx));
  }
});

/** Eskirgan Trade In tugmalari (avvalgi versiyaning rasm/holat tugmalari ham) — boshidan. */
priv.callbackQuery(/^ti:/, async (ctx) => {
  await ack(ctx);
  await startTradein(ctx);
});

// ───────────── Matn (client.ts dagi umumiy matn handleridan chaqiriladi) ─────────────

/** Trade In bosqichidagi matnni ishlaydi. Bu bosqich Trade In ga tegishli bo'lmasa — false. */
export async function handleTradeinText(ctx: Ctx, s: State, raw: string): Promise<boolean> {
  if (!s.step.startsWith("t_")) return false;
  // avvalgi versiya bosqichlari (t_condition, t_photos) — boshidan
  if (s.step !== "t_product" && s.step !== "t_confirm") {
    await startTradein(ctx);
    return true;
  }
  // tasdiqlash bosqichida yangi matn — nomini almashtirish
  const product = raw.trim().replace(/\s+/g, " ");
  if (product.length < PRODUCT_MIN || product.length > PRODUCT_MAX) {
    await ctx.reply(ctx.t("tradein-product-invalid", { min: String(PRODUCT_MIN), max: String(PRODUCT_MAX) }));
    return true;
  }
  const bad = findBannedWord(product, await getSetting("banned_words"));
  if (bad) {
    await ctx.reply(ctx.t("order-bad-word", { word: bad }));
    return true;
  }
  await showConfirm(ctx, product);
  return true;
}
