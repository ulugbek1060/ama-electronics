/**
 * Nasiya (bo'lib to'lash) oqimi — bir nechta nasiya kompaniyasi:
 * 1) «💳 Rasrochka»  2) tovar narxi (so'm) — tovar nomi so'ralmaydi
 * 3) boshlang'ich to'lov: «💵 Boshlang'ich to'lov bor» (summasi yoziladi) yoki «➡️ Boshlang'ich to'lovsiz»
 * 4) har bir mos kompaniya — alohida xabar: shartlari, har bir muddat bo'yicha oylik va jami to'lov
 *    (foizlar ko'rsatilmaydi) va bitta «✅ Tasdiqlash» tugmasi; oxirida — umumiy xabar
 *    (mos kelmaganlar, «Boshlang'ich to'lovni o'zgartirish», «Narxni o'zgartirish»)
 * 5) «✅ Tasdiqlash»: ariza (barcha muddatlar hisobi bilan) shu kompaniya kanaliga yuboriladi,
 *    kompaniya mijoz bilan bog'lanib muddatni kelishadi. Shu kompaniya xabari qoladi, qolgan takliflar o'chiriladi.
 * Ustama faqat nasiyaga qolgan summaga (narx − boshlang'ich to'lov) qo'shiladi.
 */
import { Composer, InlineKeyboard, Keyboard } from "grammy";
import type { Ctx } from "../context.ts";
import { prisma } from "../db.ts";
import { escapeHtml } from "../lib/text.ts";
import { ack, navRow, render } from "../lib/ui.ts";
import { logger } from "../logger.ts";
import {
  type CompanyFull,
  companyTerms,
  countNasiyaToday,
  eligibility,
  type Eligibility,
  fmtSum,
  isNasiyaDuplicate,
  nasiyaAvailability,
  NasiyaChannelError,
  parseAmount,
  readyCompanies,
  readyCompany,
  sendNasiyaToChannel,
} from "../services/nasiya.ts";
import { getNumberSetting } from "../services/settings.ts";
import { clearState, getState, setState, type NasiyaDraft, type State } from "../services/state.ts";
import { notifyAdmins } from "../services/users.ts";

export const nasiyaHandlers = new Composer<Ctx>();
const priv = nasiyaHandlers.chatType("private");

/** Telegram xabari 4096 belgi. */
const TEXT_LIMIT = 3900;
const SEND_OPTS = { parse_mode: "HTML" as const, link_preview_options: { is_disabled: true } };

const home = (ctx: Ctx, back?: string) => navRow(ctx, new InlineKeyboard(), back);
const clip = (text: string) => (text.length > TEXT_LIMIT ? `${text.slice(0, TEXT_LIMIT - 1)}…` : text);

/** Ariza berish mumkinmi (bloklanmagan, kunlik limit). Mumkin bo'lmasa — sababi (matn). */
async function blockedReason(ctx: Ctx): Promise<string | null> {
  if (ctx.dbUser.isBanned) return ctx.t("order-banned");
  const limit = await getNumberSetting("daily_limit");
  if ((await countNasiyaToday(ctx.dbUser.id)) >= limit) return ctx.t("order-limit", { limit });
  return null;
}

async function showOff(ctx: Ctx): Promise<void> {
  await clearState(ctx.dbUser.id);
  await render(ctx, ctx.t("nasiya-off"), home(ctx));
}

// ───────────── Matn yordamchilari ─────────────

/** «0», «yo'q», «нет» → 0 (boshlang'ich to'lovsiz); aks holda summa. */
function parseDown(text: string): number | null {
  if (/^(0|yo['ʻ‘’`]?q|йўқ|нет|без)$/i.test(text.trim())) return 0;
  return parseAmount(text);
}

const downLabel = (ctx: Ctx, down: number) =>
  down > 0 ? ctx.t("nasiya-down-sum", { sum: fmtSum(down) }) : ctx.t("nasiya-down-none");

/** Kompaniya bu narx bilan nasiya bermasa — sababi (matn). */
function ineligibleText(ctx: Ctx, e: Exclude<Eligibility, { ok: true }>): string {
  if (e.reason === "amount_min") return ctx.t("nasiya-company-min", { min: fmtSum(e.min) });
  if (e.reason === "amount_max") return ctx.t("nasiya-company-max", { max: fmtSum(e.max) });
  return ctx.t("nasiya-company-down", { min: fmtSum(e.min) });
}

// ───────────── 1. Kirish ─────────────

/** «💳 Rasrochka» bosildi: tekshiruvlar, keyin tovar narxi so'raladi. */
export async function startNasiya(ctx: Ctx): Promise<void> {
  await clearState(ctx.dbUser.id);
  if ((await nasiyaAvailability()) !== "ok") return showOff(ctx);
  const reason = await blockedReason(ctx);
  if (reason) return void (await render(ctx, reason, home(ctx)));

  if (!ctx.dbUser.phone) {
    await setState(ctx.dbUser.id, { step: "phone", data: { next: "nasiya" } });
    const kb = new Keyboard().requestContact(ctx.t("btn-send-phone")).resized().oneTime();
    await ctx.reply(ctx.t("phone-ask"), { reply_markup: kb });
    return;
  }
  await askAmount(ctx);
}

// ───────────── 2–3. Narx va boshlang'ich to'lov ─────────────

async function askAmount(ctx: Ctx): Promise<void> {
  await setState(ctx.dbUser.id, { step: "n_amount", data: {} });
  await render(ctx, ctx.t("nasiya-ask-amount"), home(ctx));
}

/** «Boshlang'ich to'lov qilasizmi?» — «bor» / «to'lovsiz». `sum` — summani yozishni so'rash. */
async function askDown(ctx: Ctx, amount: number, sum = false): Promise<void> {
  await setState(ctx.dbUser.id, { step: "n_down", data: { amount } });
  const text = [ctx.t("nasiya-line-amount", { amount: fmtSum(amount) }), "", ctx.t(sum ? "nasiya-ask-down-sum" : "nasiya-ask-down")].join("\n");
  const kb = new InlineKeyboard();
  if (!sum) kb.text(ctx.t("btn-nasiya-has-down"), "n:dy").row();
  kb.text(ctx.t("btn-nasiya-no-down"), "n:d0").row();
  await render(ctx, text, navRow(ctx, kb, sum ? "n:d" : "n:a"));
}

// ───────────── 4. Har bir kompaniya — alohida xabar ─────────────

/** Kompaniya xabari: shartlar, muddatlar (oylik + jami) va «✅ Tasdiqlash». */
function companyMessage(ctx: Ctx, c: CompanyFull, d: NasiyaDraft): { text: string; kb: InlineKeyboard } {
  const lines = [ctx.t("nasiya-company-title", { company: escapeHtml(c.name) }), ""];
  if (d.down > 0) lines.push(ctx.t("nasiya-line-rest", { rest: fmtSum(d.amount - d.down) }), "");
  lines.push(ctx.t("nasiya-terms-list"));
  for (const x of companyTerms(c.plans, d.amount, d.down)) {
    lines.push(ctx.t("nasiya-term-line-total", { months: String(x.months), monthly: fmtSum(x.monthly), total: fmtSum(x.total) }));
  }
  if (c.conditions.length) {
    lines.push("", ctx.t("nasiya-terms-subtitle"));
    c.conditions.forEach((x, i) => lines.push(`<b>${i + 1}.</b> ${escapeHtml(x.text)}`));
  }
  const kb = new InlineKeyboard().text(ctx.t("btn-nasiya-confirm"), `n:c:${c.id}`).row();
  return { text: clip(lines.join("\n")), kb };
}

/**
 * Barcha kompaniyalar: har bir mos kompaniya — alohida xabar («✅ Tasdiqlash» bilan), oxirida umumiy xabar.
 * Tugma bosilgan xabar (boshlang'ich to'lov ekrani) o'chiriladi.
 */
async function showOffers(ctx: Ctx, d: NasiyaDraft): Promise<void> {
  const companies = await readyCompanies();
  if (!companies.length) return showOff(ctx);

  const msg = ctx.callbackQuery?.message;
  if (msg) await ctx.api.deleteMessage(msg.chat.id, msg.message_id).catch(() => {});
  const msgs: number[] = [];

  const skipped: string[] = [];
  let okCount = 0;
  for (const c of companies) {
    const e = eligibility(c, d.amount, d.down);
    if (!e.ok) {
      skipped.push(`🏦 <b>${escapeHtml(c.name)}</b> — ${ineligibleText(ctx, e)}`);
      continue;
    }
    okCount++;
    const m = companyMessage(ctx, c, d);
    msgs.push((await ctx.reply(m.text, { ...SEND_OPTS, reply_markup: m.kb })).message_id);
  }

  const lines = [
    ctx.t("nasiya-offers-title"),
    "",
    ctx.t("nasiya-line-amount", { amount: fmtSum(d.amount) }),
    ctx.t("nasiya-line-down", { down: downLabel(ctx, d.down) }),
  ];
  if (skipped.length) lines.push("", ctx.t("nasiya-offers-skipped"), ...skipped);
  lines.push("", ctx.t(okCount ? "nasiya-offers-pick" : "nasiya-offers-none"));

  const kb = new InlineKeyboard()
    .text(ctx.t("btn-nasiya-change-down"), "n:d")
    .row()
    .text(ctx.t("btn-nasiya-change-amount"), "n:a")
    .row();
  msgs.push((await ctx.reply(clip(lines.join("\n")), { ...SEND_OPTS, reply_markup: navRow(ctx, kb) })).message_id);
  await setState(ctx.dbUser.id, { step: "n_offers", data: { ...d, msgs } });
}

/** Takliflar xabarlarini o'chiradi (`keep` — qoldiriladigan xabar). */
async function deleteOffers(ctx: Ctx, s: State | null, keep?: number): Promise<void> {
  if (s?.step !== "n_offers" || !Array.isArray(s.data.msgs) || !ctx.chat) return;
  const ids = s.data.msgs.filter((id) => id !== keep);
  if (ids.length) await ctx.api.deleteMessages(ctx.chat.id, ids).catch(() => {});
}

// ───────────── Callbacklar ─────────────

const amountOf = (s: State | null): number | null =>
  s && (s.step === "n_down" || s.step === "n_offers") && typeof s.data.amount === "number" ? s.data.amount : null;

const draftOf = (s: State | null): NasiyaDraft | null =>
  s?.step === "n_offers" && typeof s.data.amount === "number" && typeof s.data.down === "number"
    ? { amount: s.data.amount, down: s.data.down }
    : null;

priv.callbackQuery("n", async (ctx) => {
  await ack(ctx);
  await startNasiya(ctx);
});

/** Narxni o'zgartirish. */
priv.callbackQuery("n:a", async (ctx) => {
  await ack(ctx);
  const s = await getState(ctx.dbUser.id);
  if (amountOf(s) === null) return startNasiya(ctx);
  await deleteOffers(ctx, s, ctx.callbackQuery.message?.message_id);
  await askAmount(ctx);
});

/** Boshlang'ich to'lov: bor / yo'q tanlovi. */
priv.callbackQuery("n:d", async (ctx) => {
  await ack(ctx);
  const s = await getState(ctx.dbUser.id);
  const amount = amountOf(s);
  if (amount === null) return startNasiya(ctx);
  await deleteOffers(ctx, s, ctx.callbackQuery.message?.message_id);
  await askDown(ctx, amount);
});

/** «💵 Boshlang'ich to'lov bor» — summasi so'raladi. */
priv.callbackQuery("n:dy", async (ctx) => {
  await ack(ctx);
  const amount = amountOf(await getState(ctx.dbUser.id));
  if (amount === null) return startNasiya(ctx);
  await askDown(ctx, amount, true);
});

/** «➡️ Boshlang'ich to'lovsiz». */
priv.callbackQuery("n:d0", async (ctx) => {
  await ack(ctx);
  const s = await getState(ctx.dbUser.id);
  const amount = s?.step === "n_down" ? amountOf(s) : null;
  if (amount === null) return startNasiya(ctx);
  await showOffers(ctx, { amount, down: 0 });
});

/** «✅ Tasdiqlash»: hamma narsa qayta tekshiriladi, ariza shu kompaniya kanaliga yuboriladi. */
priv.callbackQuery(/^n:c:(\d+)$/, async (ctx) => {
  const s = await getState(ctx.dbUser.id);
  const d = draftOf(s);
  if (!d || !ctx.dbUser.phone) {
    await ack(ctx);
    return startNasiya(ctx);
  }
  const userId = ctx.dbUser.id;
  if ((await nasiyaAvailability()) !== "ok") {
    await ack(ctx);
    return showOff(ctx);
  }
  const reason = await blockedReason(ctx);
  if (reason) return ack(ctx, reason, true);

  const c = await readyCompany(Number(ctx.match[1]));
  if (!c) return ack(ctx, ctx.t("nasiya-company-gone"), true);
  const e = eligibility(c, d.amount, d.down);
  if (!e.ok) return ack(ctx, ineligibleText(ctx, e), true);
  // ikki marta bosish ham shu yerda to'xtaydi
  if (await isNasiyaDuplicate(userId, c.id, "", d.amount)) return ack(ctx, ctx.t("nasiya-duplicate"), true);
  await ack(ctx);

  const order = await prisma.nasiyaOrder.create({
    data: {
      userId,
      companyId: c.id,
      companyName: c.name,
      product: "",
      phone: ctx.dbUser.phone,
      amount: BigInt(d.amount),
      downPayment: BigInt(d.down),
      terms: companyTerms(c.plans, d.amount, d.down),
    },
  });
  const kb = new InlineKeyboard().text(ctx.t("btn-my"), "my").row().text(ctx.t("btn-home"), "m").row();
  try {
    await sendNasiyaToChannel(ctx.api, order.id);
    // shu kompaniya xabari qoladi (tagida «yuborildi»), qolgan takliflar o'chiriladi
    await clearState(userId);
    await deleteOffers(ctx, s, ctx.callbackQuery.message?.message_id);
    const sent = ctx.t("nasiya-sent", { id: order.id, company: escapeHtml(c.name) });
    await render(ctx, clip(`${companyMessage(ctx, c, d).text}\n\n${sent}`), kb);
  } catch (err) {
    logger.error({ err, orderId: order.id }, "send nasiya to channel failed");
    await prisma.nasiyaOrder.update({ where: { id: order.id }, data: { status: "failed" } });
    const why = err instanceof NasiyaChannelError ? "kompaniya kanali ulanmagan yoki bot admin emas" : "Telegram xatosi";
    await notifyAdmins(ctx.api, `⚠️ Nasiya arizasi #${order.id} «${escapeHtml(c.name)}» kanaliga yuborilmadi (${why}).`);
    await render(ctx, ctx.t("nasiya-send-error"), home(ctx));
  }
});

/** Eski xabarlardagi nasiya tugmalari (muddat tugmalari, «Zakaz berish», kalkulyator va h.k.) — nasiya boshidan. */
priv.callbackQuery(/^n:/, async (ctx) => {
  await ack(ctx);
  await startNasiya(ctx);
});

// ───────────── Matn (client.ts dagi umumiy matn handleridan chaqiriladi) ─────────────

/** Nasiya bosqichidagi matnni ishlaydi. Bu bosqich nasiyaga tegishli bo'lmasa — false. */
export async function handleNasiyaText(ctx: Ctx, s: State, text: string): Promise<boolean> {
  switch (s.step) {
    case "n_amount":
    case "n_offers": {
      // takliflar bosqichida yangi raqam yozilsa — yangi narx, boshlang'ich to'lov qayta so'raladi
      const amount = parseAmount(text);
      if (amount === null) {
        await ctx.reply(ctx.t("nasiya-amount-invalid"));
        return true;
      }
      await askDown(ctx, amount);
      return true;
    }
    case "n_down": {
      const amount = amountOf(s);
      if (amount === null) {
        await startNasiya(ctx);
        return true;
      }
      const down = parseDown(text);
      if (down === null) {
        await ctx.reply(ctx.t("nasiya-down-invalid"));
        return true;
      }
      if (down >= amount) {
        await ctx.reply(ctx.t("nasiya-down-max", { amount: fmtSum(amount) }));
        return true;
      }
      await showOffers(ctx, { amount, down });
      return true;
    }
    default:
      // avvalgi versiyadagi nasiya bosqichlari (n_product, n_company, n_confirm, n_calc, …)
      if ((s.step as string).startsWith("n_")) {
        await startNasiya(ctx);
        return true;
      }
      return false;
  }
}
