/**
 * Trade In (narxlash) oqimi:
 * 1) «🔄 Trade In»  2) tovar nomi  3) holati (mijoz o'zi tasvirlaydi)
 * 4) rasmlar — ixtiyoriy (1–10 ta, albom ham bo'ladi; «⏭ Rasmsiz davom etish»)
 * 5) tasdiqlash ekrani (nomi / holati / rasmlarni o'zgartirish) → «✅ Yuborish»
 * 6) ariza Trade In kanaliga tushadi: rasmlar + matn «📞 Mijoz bilan bog'lanish» tugmasi bilan.
 * Holatni rasm izohi (caption) bilan ham yozsa bo'ladi.
 */
import { Composer, InlineKeyboard, Keyboard } from "grammy";
import type { Ctx } from "../context.ts";
import { prisma } from "../db.ts";
import { escapeHtml, findBannedWord } from "../lib/text.ts";
import { ack, navRow, render } from "../lib/ui.ts";
import { logger } from "../logger.ts";
import { getNumberSetting, getSetting } from "../services/settings.ts";
import { clearState, getState, setState, type State, type TradeinDraft } from "../services/state.ts";
import {
  CONDITION_MAX,
  CONDITION_MIN,
  countTradeinToday,
  PHOTOS_MAX,
  PRODUCT_MAX,
  PRODUCT_MIN,
  sendTradeinToChannel,
  TradeinChannelError,
  tradeinAvailability,
} from "../services/tradein.ts";
import { notifyAdmins } from "../services/users.ts";

export const tradeinHandlers = new Composer<Ctx>();
const priv = tradeinHandlers.chatType("private");

const home = (ctx: Ctx, back?: string) => navRow(ctx, new InlineKeyboard(), back);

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

// ───────────── Holatdan qoralama ─────────────

const isTradeinStep = (s: State | null): s is Extract<State, { step: `t_${string}` }> => !!s && s.step.startsWith("t_");

/** Joriy bosqichdagi qoralama (bor maydonlari). */
function partial(s: State | null): Partial<TradeinDraft> {
  if (!isTradeinStep(s)) return {};
  const d = s.data as Partial<TradeinDraft>;
  return {
    ...(typeof d.product === "string" ? { product: d.product } : {}),
    ...(typeof d.condition === "string" ? { condition: d.condition } : {}),
    photos: Array.isArray(d.photos) ? d.photos.filter((x): x is string => typeof x === "string") : [],
  };
}

/** To'liq qoralama (nomi va holati bor) yoki null. */
function full(s: State | null): TradeinDraft | null {
  const d = partial(s);
  return d.product && d.condition ? { product: d.product, condition: d.condition, photos: d.photos ?? [] } : null;
}

// ───────────── Matnni tekshirish ─────────────

/** Tovar nomi: bitta qator. */
const cleanProduct = (text: string) => text.trim().replace(/\s+/g, " ");
/** Holati: qatorlar saqlanadi, ortiqcha bo'shliq va bo'sh qatorlar qisqaradi. */
const cleanCondition = (text: string) =>
  text
    .split("\n")
    .map((l) => l.trim().replace(/\s+/g, " "))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

/** Xato bo'lsa — mijozga aytiladigan matn. */
async function invalid(ctx: Ctx, text: string, min: number, max: number, key: string): Promise<string | null> {
  if (text.length < min || text.length > max) return ctx.t(key, { min: String(min), max: String(max) });
  const bad = findBannedWord(text, await getSetting("banned_words"));
  return bad ? ctx.t("order-bad-word", { word: bad }) : null;
}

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
  await askProduct(ctx, {}, false);
}

/** `edit` — tasdiqlash ekranidan kelindi: javobdan keyin yana tasdiqlashga qaytiladi. */
async function askProduct(ctx: Ctx, d: Partial<TradeinDraft>, edit: boolean): Promise<void> {
  await setState(ctx.dbUser.id, { step: "t_product", data: { ...d, edit } });
  const text = edit && d.product ? `${ctx.t("tradein-ask-product")}\n\n${ctx.t("tradein-current", { value: escapeHtml(d.product) })}` : ctx.t("tradein-ask-product");
  await render(ctx, text, home(ctx, edit ? "ti:cf" : undefined));
}

async function askCondition(ctx: Ctx, d: Partial<TradeinDraft> & { product: string }, edit: boolean): Promise<void> {
  await setState(ctx.dbUser.id, { step: "t_condition", data: { ...d, edit } });
  const lines = [ctx.t("tradein-line-product", { product: escapeHtml(d.product) }), "", ctx.t("tradein-ask-condition")];
  if (edit && d.condition) lines.push("", ctx.t("tradein-current", { value: escapeHtml(d.condition) }));
  await render(ctx, lines.join("\n"), home(ctx, edit ? "ti:cf" : "ti:p"));
}

/** Rasmlar bosqichi: matn va tugmalar (holat o'zgarmaydi). */
function photosScreen(ctx: Ctx, d: TradeinDraft): { text: string; kb: InlineKeyboard } {
  const n = d.photos.length;
  const text = n
    ? ctx.t(n >= PHOTOS_MAX ? "tradein-photos-full" : "tradein-photos-got", { n: String(n), max: String(PHOTOS_MAX) })
    : ctx.t("tradein-ask-photos", { max: String(PHOTOS_MAX) });
  const kb = new InlineKeyboard();
  if (n) kb.text(ctx.t("btn-tradein-photos-done", { n: String(n) }), "ti:ok").row().text(ctx.t("btn-tradein-photos-clear"), "ti:fx").row();
  else kb.text(ctx.t("btn-tradein-skip-photos"), "ti:ok").row();
  return { text, kb: navRow(ctx, kb, "ti:c") };
}

async function askPhotos(ctx: Ctx, d: TradeinDraft): Promise<void> {
  await setState(ctx.dbUser.id, { step: "t_photos", data: d });
  const s = photosScreen(ctx, d);
  await render(ctx, s.text, s.kb);
}

/** Albom rasmlari alohida-alohida keladi: javob oxirgi rasmdan keyin bir marta yuboriladi. */
const albumTimers = new Map<string, NodeJS.Timeout>();
const ALBUM_WAIT_MS = 1200;

function afterPhoto(ctx: Ctx, reply: () => Promise<unknown>): Promise<unknown> | void {
  if (!ctx.message?.media_group_id) return reply();
  const key = String(ctx.dbUser.id);
  clearTimeout(albumTimers.get(key));
  albumTimers.set(
    key,
    setTimeout(() => {
      albumTimers.delete(key);
      reply().catch((err) => logger.warn({ err }, "tradein album reply failed"));
    }, ALBUM_WAIT_MS),
  );
}

/** Tasdiqlash ekrani. */
async function showConfirm(ctx: Ctx, d: TradeinDraft, asNew = false): Promise<void> {
  await setState(ctx.dbUser.id, { step: "t_confirm", data: d });
  const text = ctx.t("tradein-confirm", {
    product: escapeHtml(d.product),
    condition: escapeHtml(d.condition),
    photos: d.photos.length ? ctx.t("tradein-photos-count", { n: String(d.photos.length) }) : ctx.t("tradein-photos-none"),
    phone: escapeHtml(ctx.dbUser.phone ?? ""),
  });
  const kb = new InlineKeyboard()
    .text(ctx.t("btn-tradein-send"), "ti:go")
    .row()
    .text(ctx.t("btn-tradein-edit-product"), "ti:p")
    .text(ctx.t("btn-tradein-edit-condition"), "ti:c")
    .row()
    .text(ctx.t("btn-tradein-edit-photos"), "ti:f")
    .row()
    .text(ctx.t("btn-cancel"), "m")
    .row();
  if (asNew) await ctx.reply(text, { parse_mode: "HTML", reply_markup: kb, link_preview_options: { is_disabled: true } });
  else await render(ctx, text, kb);
}

// ───────────── Callbacklar ─────────────

priv.callbackQuery("ti", async (ctx) => {
  await ack(ctx);
  await startTradein(ctx);
});

/** Tovar nomini kiritish / o'zgartirish. */
priv.callbackQuery("ti:p", async (ctx) => {
  await ack(ctx);
  const s = await getState(ctx.dbUser.id);
  if (!isTradeinStep(s)) return startTradein(ctx);
  await askProduct(ctx, partial(s), s.step === "t_confirm");
});

/** Holatini kiritish / o'zgartirish. */
priv.callbackQuery("ti:c", async (ctx) => {
  await ack(ctx);
  const s = await getState(ctx.dbUser.id);
  const d = partial(s);
  if (!isTradeinStep(s) || !d.product) return startTradein(ctx);
  await askCondition(ctx, { ...d, product: d.product }, s.step === "t_confirm");
});

/** Rasmlarni o'zgartirish (tasdiqlash ekranidan). */
priv.callbackQuery("ti:f", async (ctx) => {
  await ack(ctx);
  const d = full(await getState(ctx.dbUser.id));
  if (!d) return startTradein(ctx);
  await askPhotos(ctx, d);
});

/** Rasmlarni o'chirish. */
priv.callbackQuery("ti:fx", async (ctx) => {
  await ack(ctx);
  const d = full(await getState(ctx.dbUser.id));
  if (!d) return startTradein(ctx);
  await askPhotos(ctx, { ...d, photos: [] });
});

/** Rasmlar tayyor / rasmsiz davom etish. */
priv.callbackQuery("ti:ok", async (ctx) => {
  await ack(ctx);
  const s = await getState(ctx.dbUser.id);
  const d = s?.step === "t_photos" ? full(s) : null;
  if (!d) return s?.step === "t_confirm" ? undefined : startTradein(ctx);
  await showConfirm(ctx, d);
});

/** Tasdiqlash ekraniga qaytish (o'zgartirishdan voz kechildi). */
priv.callbackQuery("ti:cf", async (ctx) => {
  await ack(ctx);
  const d = full(await getState(ctx.dbUser.id));
  if (!d) return startTradein(ctx);
  await showConfirm(ctx, d);
});

/** «✅ Yuborish»: hamma narsa qayta tekshiriladi, ariza Trade In kanaliga yuboriladi. */
priv.callbackQuery("ti:go", async (ctx) => {
  const s = await getState(ctx.dbUser.id);
  const d = s?.step === "t_confirm" ? full(s) : null;
  // ariza allaqachon yuborilgan (ikki marta bosish) yoki eski xabar
  if (!d || !ctx.dbUser.phone) return ack(ctx);
  const userId = ctx.dbUser.id;
  if ((await tradeinAvailability()) !== "ok") {
    await ack(ctx);
    return showOff(ctx);
  }
  const reason = await blockedReason(ctx);
  if (reason) return ack(ctx, reason, true);
  await ack(ctx);
  await clearState(userId);

  const r = await prisma.tradeInRequest.create({
    data: { userId, product: d.product, condition: d.condition, photos: d.photos.slice(0, PHOTOS_MAX), phone: ctx.dbUser.phone },
  });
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

/** Eskirgan Trade In tugmalari — boshidan. */
priv.callbackQuery(/^ti:/, async (ctx) => {
  await ack(ctx);
  await startTradein(ctx);
});

// ───────────── Rasmlar ─────────────

/** Rasmlar ekranini yangi xabar sifatida yuboradi (albomda — oxirgi rasmdan keyin, eng so'nggi holat bilan). */
function replyPhotos(ctx: Ctx) {
  return async () => {
    const s = await getState(ctx.dbUser.id);
    const d = s?.step === "t_photos" ? full(s) : null;
    if (!d) return;
    const scr = photosScreen(ctx, d);
    await ctx.reply(scr.text, { parse_mode: "HTML", reply_markup: scr.kb });
  };
}

priv.on("message:photo", async (ctx, next) => {
  const s = await getState(ctx.dbUser.id);
  if (!isTradeinStep(s)) return next();
  const d = partial(s);
  if (s.step === "t_product" || !d.product) return afterPhoto(ctx, () => ctx.reply(ctx.t("tradein-photo-early")));

  const prev = d.photos ?? [];
  if (prev.length >= PHOTOS_MAX) return afterPhoto(ctx, () => ctx.reply(ctx.t("tradein-photos-max", { max: String(PHOTOS_MAX) })));
  const photos = [...prev, ctx.message.photo.at(-1)!.file_id];

  if (s.step === "t_condition") {
    const edit = s.data.edit === true;
    const keep = () => setState(ctx.dbUser.id, { step: "t_condition", data: { ...d, product: d.product!, photos, edit } });
    const caption = cleanCondition(ctx.message.caption ?? "");
    if (!caption) {
      // izohsiz rasm — saqlanadi, holati hali so'raladi
      await keep();
      return afterPhoto(ctx, () => ctx.reply(ctx.t("tradein-photo-need-condition")));
    }
    // rasm izohi — holati sifatida
    const err = await invalid(ctx, caption, CONDITION_MIN, CONDITION_MAX, "tradein-condition-invalid");
    if (err) {
      await keep();
      return void (await ctx.reply(err));
    }
    await setState(ctx.dbUser.id, { step: "t_photos", data: { product: d.product, condition: caption, photos } });
    return afterPhoto(ctx, replyPhotos(ctx));
  }

  // t_photos yoki t_confirm: rasm qo'shiladi
  const draft = full(s);
  if (!draft) return startTradein(ctx);
  await setState(ctx.dbUser.id, { step: "t_photos", data: { ...draft, photos } });
  return afterPhoto(ctx, replyPhotos(ctx));
});

/** Rasm emas, fayl / video yuborildi. */
priv.on(["message:document", "message:video", "message:animation", "message:video_note"], async (ctx, next) => {
  const s = await getState(ctx.dbUser.id);
  if (!isTradeinStep(s)) return next();
  await ctx.reply(ctx.t("tradein-photo-only"));
});

// ───────────── Matn (client.ts dagi umumiy matn handleridan chaqiriladi) ─────────────

const DONE_WORDS = /^(yo['ʻ‘’`]?q|tayyor|skip|нет|готово|йўқ|тайёр|-)$/i;

/** Trade In bosqichidagi matnni ishlaydi. Bu bosqich Trade In ga tegishli bo'lmasa — false. */
export async function handleTradeinText(ctx: Ctx, s: State, raw: string): Promise<boolean> {
  if (!isTradeinStep(s)) return false;
  await tradeinText(ctx, s, raw);
  return true;
}

async function tradeinText(ctx: Ctx, s: Extract<State, { step: `t_${string}` }>, raw: string): Promise<void> {
  const d = partial(s);
  const edit = "edit" in s.data && s.data.edit === true;

  if (s.step === "t_product") {
    const product = cleanProduct(raw);
    const err = await invalid(ctx, product, PRODUCT_MIN, PRODUCT_MAX, "tradein-product-invalid");
    if (err) return void (await ctx.reply(err));
    if (edit && d.condition) return showConfirm(ctx, { product, condition: d.condition, photos: d.photos ?? [] }, true);
    return askCondition(ctx, { ...d, product }, false);
  }

  if (s.step === "t_condition") {
    if (!d.product) return startTradein(ctx);
    const condition = cleanCondition(raw);
    const err = await invalid(ctx, condition, CONDITION_MIN, CONDITION_MAX, "tradein-condition-invalid");
    if (err) return void (await ctx.reply(err));
    const draft = { product: d.product, condition, photos: d.photos ?? [] };
    return edit ? showConfirm(ctx, draft, true) : askPhotos(ctx, draft);
  }

  const draft = full(s);
  if (!draft) return startTradein(ctx);
  if (s.step === "t_photos") {
    if (DONE_WORDS.test(raw.trim())) return showConfirm(ctx, draft, true);
    const scr = photosScreen(ctx, draft);
    await ctx.reply(`${ctx.t("tradein-photos-hint")}\n\n${scr.text}`, { parse_mode: "HTML", reply_markup: scr.kb });
    return;
  }
  // t_confirm: tugmalar eslatiladi
  await ctx.reply(ctx.t("tradein-use-buttons"));
  await showConfirm(ctx, draft, true);
}
