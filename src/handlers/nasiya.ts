/**
 * Nasiya (bo'lib to'lash) oqimi:
 * 1) «💳 Nasiya»  2) shartlar (tartib raqami bilan) → «Roziman»  3) tovar nomi  4) narxi (so'm)
 * 5) muddat (har bir oy uchun admin belgilagan foiz)  6) hisob-kitob → tasdiqlash / bekor qilish
 * 7) tasdiqlangan ariza nasiya kanaliga yuboriladi
 * Kalkulyator (shartlar ekranidan): narx → muddat → oyma-oy jadval → xohlasa shu hisob bilan ariza (faqat tovar nomi so'raladi).
 */
import { Composer, InlineKeyboard, Keyboard } from "grammy";
import type { Ctx } from "../context.ts";
import { prisma } from "../db.ts";
import { escapeHtml, findBannedWord } from "../lib/text.ts";
import { ack, navRow, render } from "../lib/ui.ts";
import { logger } from "../logger.ts";
import {
  activePlan,
  calcNasiya,
  countNasiyaToday,
  fmtPercent,
  fmtSum,
  isNasiyaDuplicate,
  listConditions,
  listExamples,
  listPlans,
  nasiyaAvailability,
  nasiyaConfig,
  NasiyaChannelError,
  parseAmount,
  PRODUCT_MAX,
  nasiyaSchedule,
  sendNasiyaToChannel,
} from "../services/nasiya.ts";
import { getNumberSetting, getSetting } from "../services/settings.ts";
import type { NasiyaPlan } from "../generated/prisma/client.ts";
import { clearState, getState, setState, type State } from "../services/state.ts";
import { notifyAdmins } from "../services/users.ts";

export const nasiyaHandlers = new Composer<Ctx>();
const priv = nasiyaHandlers.chatType("private");

const home = (ctx: Ctx, back?: string) => navRow(ctx, new InlineKeyboard(), back);

/** Ariza berish mumkinmi (bloklanmagan, kunlik limit). Mumkin bo'lmasa — sababi (matn). */
async function blockedReason(ctx: Ctx): Promise<string | null> {
  if (ctx.dbUser.isBanned) return ctx.t("order-banned");
  const limit = await getNumberSetting("daily_limit");
  if ((await countNasiyaToday(ctx.dbUser.id)) >= limit) return ctx.t("order-limit", { limit });
  return null;
}

// ───────────── 1–2. Kirish va shartlar ─────────────

/** «💳 Nasiya» bosildi: tekshiruvlar, keyin shartlar (bo'lmasa — darhol tovar nomi). */
export async function startNasiya(ctx: Ctx): Promise<void> {
  await clearState(ctx.dbUser.id);
  if ((await nasiyaAvailability()) !== "ok") return void (await render(ctx, ctx.t("nasiya-off"), home(ctx)));
  const reason = await blockedReason(ctx);
  if (reason) return void (await render(ctx, reason, home(ctx)));

  if (!ctx.dbUser.phone) {
    await setState(ctx.dbUser.id, { step: "phone", data: { next: "nasiya" } });
    const kb = new Keyboard().requestContact(ctx.t("btn-send-phone")).resized().oneTime();
    await ctx.reply(ctx.t("phone-ask"), { reply_markup: kb });
    return;
  }

  const [conditions, examples, plans] = await Promise.all([listConditions(), listExamples(), listPlans()]);
  await setState(ctx.dbUser.id, { step: "n_terms", data: {} });
  const lines = [ctx.t("nasiya-terms-title")];
  if (conditions.length) {
    lines.push("", ctx.t("nasiya-terms-subtitle"));
    conditions.forEach((c, i) => lines.push(`<b>${i + 1}.</b> ${escapeHtml(c.text)}`));
  }
  if (examples.length && plans.length) {
    lines.push("", ctx.t("nasiya-examples-title"));
    for (const ex of examples) {
      lines.push("", ctx.t("nasiya-example-item", { name: escapeHtml(ex.name), price: fmtSum(ex.price) }));
      lines.push(termTable(ctx, plans, ex.price));
    }
  }
  lines.push("", ctx.t(conditions.length ? "nasiya-terms-footer" : "nasiya-intro-footer"));
  const kb = new InlineKeyboard()
    .text(ctx.t(conditions.length ? "btn-nasiya-agree" : "btn-nasiya-apply"), "n:ok")
    .row()
    .text(ctx.t("btn-nasiya-calc"), "n:c")
    .row();
  await render(ctx, lines.join("\n"), navRow(ctx, kb));
}

/** «▫️ 3 oy — oyiga 1 650 000 so'm» qatorlari. */
function termTable(ctx: Ctx, plans: NasiyaPlan[], amount: number): string {
  return plans
    .map((p) => ctx.t("nasiya-term-line", { months: String(p.months), monthly: fmtSum(calcNasiya(amount, p.percent, p.months).monthly) }))
    .join("\n");
}

/** Muddat tugmalari (3 tadan qatorda); tanlangani ✅ bilan. */
function termButtons(ctx: Ctx, kb: InlineKeyboard, plans: NasiyaPlan[], prefix: string, selected?: number): InlineKeyboard {
  plans.forEach((p, i) => {
    const label = ctx.t("btn-nasiya-term", { months: String(p.months) });
    kb.text(p.months === selected ? `✅ ${label.replace(/^\S+\s/, "")}` : label, `${prefix}${p.months}`);
    if (i % 3 === 2) kb.row();
  });
  if (plans.length % 3) kb.row();
  return kb;
}

// ───────────── Kalkulyator ─────────────

async function askCalcAmount(ctx: Ctx): Promise<void> {
  await setState(ctx.dbUser.id, { step: "n_calc", data: {} });
  await render(ctx, ctx.t("nasiya-calc-ask"), home(ctx, "n"));
}

/** Narx kiritilgan: barcha muddatlar bo'yicha oylik to'lov; muddat tanlansa — oyma-oy jadval. */
async function showCalc(ctx: Ctx, amount: number, months?: number): Promise<void> {
  const plans = await listPlans();
  if (!plans.length) {
    await clearState(ctx.dbUser.id);
    return void (await render(ctx, ctx.t("nasiya-off"), home(ctx)));
  }
  const plan = months ? plans.find((p) => p.months === months) : undefined;
  await setState(ctx.dbUser.id, { step: "n_calc_term", data: plan ? { amount, months: plan.months } : { amount } });
  const lines = [ctx.t("nasiya-calc-title", { amount: fmtSum(amount) }), "", termTable(ctx, plans, amount)];
  if (plan) {
    const c = calcNasiya(amount, plan.percent, plan.months);
    lines.push(
      "",
      ctx.t("nasiya-calc-plan", {
        months: String(plan.months),
        percent: fmtPercent(plan.percent),
        markup: fmtSum(c.markup),
        total: fmtSum(c.total),
      }),
    );
    nasiyaSchedule(amount, plan.percent, plan.months).forEach((pay, i) =>
      lines.push(ctx.t("nasiya-calc-row", { n: String(i + 1), sum: fmtSum(pay) })),
    );
    lines.push("", ctx.t("nasiya-calc-note"));
  } else {
    lines.push("", ctx.t("nasiya-calc-pick"));
  }
  const kb = termButtons(ctx, new InlineKeyboard(), plans, "n:ct:", plan?.months);
  if (plan) kb.text(ctx.t("btn-nasiya-calc-apply"), "n:cy").row();
  kb.text(ctx.t("btn-nasiya-change-amount"), "n:c").row();
  await render(ctx, lines.join("\n"), navRow(ctx, kb, "n"));
}

// ───────────── 3. Tovar nomi ─────────────

async function askProduct(ctx: Ctx, preset: { amount: number; months: number } | null = null): Promise<void> {
  await setState(ctx.dbUser.id, { step: "n_product", data: preset ?? {} });
  await render(ctx, ctx.t("nasiya-ask-product"), home(ctx, preset ? "n:cb" : undefined));
}

// ───────────── 4. Narx ─────────────

async function askAmount(ctx: Ctx, product: string): Promise<void> {
  await setState(ctx.dbUser.id, { step: "n_amount", data: { product } });
  await render(ctx, ctx.t("nasiya-ask-amount", { product: escapeHtml(product) }), home(ctx, "n:p"));
}

/** Narx chegaradan tashqarida bo'lsa — xato matni. */
async function amountError(ctx: Ctx, amount: number): Promise<string | null> {
  const { minAmount, maxAmount } = await nasiyaConfig();
  if (minAmount && amount < minAmount) return ctx.t("nasiya-amount-min", { min: fmtSum(minAmount) });
  if (maxAmount && amount > maxAmount) return ctx.t("nasiya-amount-max", { max: fmtSum(maxAmount) });
  return null;
}

// ───────────── 5. Muddat ─────────────

/** Har bir muddat uchun oylik to'lov jadvali + tanlash tugmalari. */
async function showTerms(ctx: Ctx, product: string, amount: number): Promise<void> {
  const plans = await listPlans();
  if (!plans.length) {
    await clearState(ctx.dbUser.id);
    return void (await render(ctx, ctx.t("nasiya-off"), home(ctx)));
  }
  await setState(ctx.dbUser.id, { step: "n_term", data: { product, amount } });
  const table = termTable(ctx, plans, amount);
  const kb = termButtons(ctx, new InlineKeyboard(), plans, "n:t:");
  kb.text(ctx.t("btn-nasiya-change-amount"), "n:a").row();
  navRow(ctx, kb);
  await render(ctx, ctx.t("nasiya-choose-term", { product: escapeHtml(product), amount: fmtSum(amount), table }), kb);
}

// ───────────── 6. Hisob-kitob va tasdiqlash ─────────────

async function showSummary(ctx: Ctx, product: string, amount: number, months: number, percent: number): Promise<void> {
  await setState(ctx.dbUser.id, { step: "n_confirm", data: { product, amount, months, percent } });
  const c = calcNasiya(amount, percent, months);
  const text = ctx.t("nasiya-summary", {
    product: escapeHtml(product),
    amount: fmtSum(amount),
    months: String(months),
    percent: fmtPercent(percent),
    markup: fmtSum(c.markup),
    total: fmtSum(c.total),
    monthly: fmtSum(c.monthly),
    phone: escapeHtml(ctx.dbUser.phone ?? ""),
  });
  const kb = new InlineKeyboard()
    .text(ctx.t("btn-confirm"), "n:y")
    .row()
    .text(ctx.t("btn-nasiya-change-term"), "n:b")
    .text(ctx.t("btn-cancel"), "n:x")
    .row();
  await render(ctx, text, kb);
}

// ───────────── Callbacklar ─────────────

priv.callbackQuery("n", async (ctx) => {
  await ack(ctx);
  await startNasiya(ctx);
});

priv.callbackQuery("n:ok", async (ctx) => {
  await ack(ctx);
  const s = await getState(ctx.dbUser.id);
  if (s?.step !== "n_terms") return startNasiya(ctx);
  await askProduct(ctx);
});

priv.callbackQuery("n:c", async (ctx) => {
  await ack(ctx);
  const s = await getState(ctx.dbUser.id);
  if (!s?.step.startsWith("n_")) return startNasiya(ctx);
  await askCalcAmount(ctx);
});

priv.callbackQuery(/^n:ct:(\d+)$/, async (ctx) => {
  const s = await getState(ctx.dbUser.id);
  if (s?.step !== "n_calc_term") {
    await ack(ctx);
    return startNasiya(ctx);
  }
  const months = Number(ctx.match[1]);
  if (!(await activePlan(months))) {
    await ack(ctx, ctx.t("nasiya-plan-changed"), true);
    return showCalc(ctx, s.data.amount);
  }
  await ack(ctx);
  await showCalc(ctx, s.data.amount, months);
});

/** Kalkulyatordagi hisob bilan ariza: narx chegarasi tekshiriladi, keyin faqat tovar nomi so'raladi. */
priv.callbackQuery("n:cy", async (ctx) => {
  const s = await getState(ctx.dbUser.id);
  if (s?.step !== "n_calc_term" || !s.data.months) {
    await ack(ctx);
    return startNasiya(ctx);
  }
  const reason = await blockedReason(ctx);
  if (reason) return ack(ctx, reason, true);
  const err = await amountError(ctx, s.data.amount);
  if (err) return ack(ctx, err, true);
  await ack(ctx);
  await askProduct(ctx, { amount: s.data.amount, months: s.data.months });
});

/** Tovar nomi bosqichidan kalkulyator jadvaliga qaytish. */
priv.callbackQuery("n:cb", async (ctx) => {
  await ack(ctx);
  const s = await getState(ctx.dbUser.id);
  if (s?.step !== "n_product" || !s.data.amount) return startNasiya(ctx);
  await showCalc(ctx, s.data.amount, s.data.months);
});

/** Narx bosqichidan orqaga — tovar nomini qayta yozish. */
priv.callbackQuery("n:p", async (ctx) => {
  await ack(ctx);
  const s = await getState(ctx.dbUser.id);
  if (!s?.step.startsWith("n_")) return startNasiya(ctx);
  await askProduct(ctx);
});

priv.callbackQuery("n:a", async (ctx) => {
  await ack(ctx);
  const s = await getState(ctx.dbUser.id);
  if (s?.step !== "n_term" && s?.step !== "n_confirm") return startNasiya(ctx);
  await askAmount(ctx, s.data.product);
});

priv.callbackQuery("n:b", async (ctx) => {
  await ack(ctx);
  const s = await getState(ctx.dbUser.id);
  if (s?.step !== "n_confirm") return startNasiya(ctx);
  await showTerms(ctx, s.data.product, s.data.amount);
});

priv.callbackQuery(/^n:t:(\d+)$/, async (ctx) => {
  const s = await getState(ctx.dbUser.id);
  if (s?.step !== "n_term" && s?.step !== "n_confirm") {
    await ack(ctx);
    return startNasiya(ctx);
  }
  const plan = await activePlan(Number(ctx.match[1]));
  if (!plan) {
    await ack(ctx, ctx.t("nasiya-plan-changed"), true);
    return showTerms(ctx, s.data.product, s.data.amount);
  }
  await ack(ctx);
  await showSummary(ctx, s.data.product, s.data.amount, plan.months, plan.percent);
});

priv.callbackQuery("n:x", async (ctx) => {
  await ack(ctx);
  await clearState(ctx.dbUser.id);
  await render(ctx, ctx.t("nasiya-cancelled"), home(ctx));
});

priv.callbackQuery("n:y", async (ctx) => {
  const s = await getState(ctx.dbUser.id);
  // ikki marta bosish yoki eski xabar: ariza allaqachon yuborilgan / bekor qilingan — ekran o'zgarmaydi
  if (s?.step !== "n_confirm" || !ctx.dbUser.phone) return ack(ctx);
  const userId = ctx.dbUser.id;
  const { product, amount, months, percent } = s.data;

  if ((await nasiyaAvailability()) !== "ok") {
    await ack(ctx);
    await clearState(userId);
    return void (await render(ctx, ctx.t("nasiya-off"), home(ctx)));
  }
  const reason = await blockedReason(ctx);
  if (reason) return ack(ctx, reason, true);
  // Admin shu orada foizni o'zgartirgan / muddatni o'chirgan bo'lsa — mijoz yangi hisobni ko'rib tasdiqlaydi
  const plan = await activePlan(months);
  if (!plan || plan.percent !== percent) {
    await ack(ctx, ctx.t("nasiya-plan-changed"), true);
    return plan ? showSummary(ctx, product, amount, months, plan.percent) : showTerms(ctx, product, amount);
  }
  const limitErr = await amountError(ctx, amount);
  if (limitErr) {
    await ack(ctx, limitErr, true);
    return askAmount(ctx, product);
  }
  if (await isNasiyaDuplicate(userId, product, amount)) return ack(ctx, ctx.t("nasiya-duplicate"), true);
  await ack(ctx);
  await clearState(userId);

  const c = calcNasiya(amount, percent, months);
  const order = await prisma.nasiyaOrder.create({
    data: {
      userId,
      product,
      phone: ctx.dbUser.phone,
      amount: BigInt(amount),
      months,
      percent,
      total: BigInt(c.total),
      monthly: BigInt(c.monthly),
    },
  });
  const kb = new InlineKeyboard().text(ctx.t("btn-my"), "my").row().text(ctx.t("btn-home"), "m").row();
  try {
    await sendNasiyaToChannel(ctx.api, order.id);
    await render(ctx, ctx.t("nasiya-sent", { id: order.id }), kb);
  } catch (err) {
    logger.error({ err, orderId: order.id }, "send nasiya to channel failed");
    await prisma.nasiyaOrder.update({ where: { id: order.id }, data: { status: "failed" } });
    const why = err instanceof NasiyaChannelError ? "nasiya kanali ulanmagan yoki bot admin emas" : "Telegram xatosi";
    await notifyAdmins(ctx.api, `⚠️ Nasiya arizasi #${order.id} kanalga yuborilmadi (${why}).`);
    await render(ctx, ctx.t("nasiya-send-error"), home(ctx));
  }
});

// ───────────── Matn (client.ts dagi umumiy matn handleridan chaqiriladi) ─────────────

/** Nasiya bosqichidagi matnni ishlaydi. Bu bosqich nasiyaga tegishli bo'lmasa — false. */
export async function handleNasiyaText(ctx: Ctx, s: State, text: string): Promise<boolean> {
  switch (s.step) {
    case "n_product": {
      if (text.length < 2 || text.length > PRODUCT_MAX) {
        await ctx.reply(ctx.t("product-invalid"));
        return true;
      }
      const bad = findBannedWord(text, await getSetting("banned_words"));
      if (bad) {
        await ctx.reply(ctx.t("order-bad-word", { word: bad }));
        return true;
      }
      const { amount, months } = s.data;
      if (amount && months) {
        // kalkulyatordan: narx va muddat tanlangan — darhol hisob-kitob va tasdiqlash
        const plan = await activePlan(months);
        if (plan) await showSummary(ctx, text, amount, plan.months, plan.percent);
        else await showTerms(ctx, text, amount);
        return true;
      }
      await askAmount(ctx, text);
      return true;
    }
    case "n_calc":
    case "n_calc_term": {
      const amount = parseAmount(text);
      if (amount === null) {
        await ctx.reply(ctx.t("nasiya-amount-invalid"));
        return true;
      }
      await showCalc(ctx, amount, s.step === "n_calc_term" ? s.data.months : undefined);
      return true;
    }
    case "n_amount":
    case "n_term":
    case "n_confirm": {
      // muddat / tasdiqlash bosqichida yangi raqam yozilsa — narx almashtiriladi
      const amount = parseAmount(text);
      if (amount === null) {
        await ctx.reply(ctx.t("nasiya-amount-invalid"));
        return true;
      }
      const err = await amountError(ctx, amount);
      if (err) {
        await ctx.reply(err);
        return true;
      }
      await showTerms(ctx, s.data.product, amount);
      return true;
    }
    case "n_terms":
      await startNasiya(ctx);
      return true;
    default:
      return false;
  }
}
