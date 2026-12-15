/**
 * Nasiya (bo'lib to'lash) oqimi:
 * 1) «💳 Rasrochka»  2) shartlar (tartib raqami bilan) → «Roziman»  3) tovar nomi  4) narxi (so'm)
 * 5) boshlang'ich to'lov (summa yoki «boshlang'ich to'lovsiz»; admin eng kam % belgilashi mumkin)
 * 6) muddat (har bir oy uchun admin belgilagan foiz)  7) hisob-kitob → tasdiqlash / bekor qilish
 * 8) tasdiqlangan ariza nasiya kanaliga yuboriladi
 * Ustama faqat nasiyaga qolgan summaga (narx − boshlang'ich to'lov) qo'shiladi.
 * Kalkulyator (shartlar ekranidan): narx → muddat → oyma-oy jadval (boshlang'ich to'lovni o'zgartirsa bo'ladi)
 * → xohlasa shu hisob bilan ariza (faqat tovar nomi so'raladi).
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
  listPlans,
  minDownFor,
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

// ───────────── Boshlang'ich to'lov ─────────────

/** Eng kam boshlang'ich to'lov (admin belgilagan foiz bo'yicha; 0 — majburiy emas). */
async function minDown(amount: number): Promise<number> {
  return minDownFor(amount, (await nasiyaConfig()).minDownPercent);
}

/** Boshlang'ich to'lov noto'g'ri bo'lsa — xato matni. */
async function downError(ctx: Ctx, amount: number, down: number): Promise<string | null> {
  const min = await minDown(amount);
  if (down < min) return ctx.t("nasiya-down-min", { min: fmtSum(min) });
  if (down >= amount) return ctx.t("nasiya-down-max", { amount: fmtSum(amount) });
  return null;
}

/** «0», «yo'q», «нет» → 0 (boshlang'ich to'lovsiz); aks holda summa. */
function parseDown(text: string): number | null {
  if (/^(0|yo['ʻ‘’`]?q|йўқ|нет|без)$/i.test(text.trim())) return 0;
  return parseAmount(text);
}

const downLabel = (ctx: Ctx, down: number) =>
  down > 0 ? ctx.t("nasiya-down-sum", { sum: fmtSum(down) }) : ctx.t("nasiya-down-none");

/** «Narxi / Boshlang'ich to'lov / Nasiyaga qoladi» qatorlari. */
function priceLines(ctx: Ctx, amount: number, down: number): string[] {
  const lines = [ctx.t("nasiya-line-amount", { amount: fmtSum(amount) }), ctx.t("nasiya-line-down", { down: downLabel(ctx, down) })];
  if (down > 0) lines.push(ctx.t("nasiya-line-rest", { rest: fmtSum(amount - down) }));
  return lines;
}

// ───────────── 1–2. Kirish va shartlar ─────────────

/** «💳 Rasrochka» bosildi: tekshiruvlar, keyin shartlar va kalkulyator. */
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

  const [conditions, cfg] = await Promise.all([listConditions(), nasiyaConfig()]);
  await setState(ctx.dbUser.id, { step: "n_terms", data: {} });
  const lines = [ctx.t("nasiya-terms-title")];
  if (conditions.length) {
    lines.push("", ctx.t("nasiya-terms-subtitle"));
    conditions.forEach((c, i) => lines.push(`<b>${i + 1}.</b> ${escapeHtml(c.text)}`));
  }
  if (cfg.minDownPercent) lines.push("", ctx.t("nasiya-min-down-note", { percent: fmtPercent(cfg.minDownPercent) }));
  lines.push("", ctx.t(conditions.length ? "nasiya-terms-footer" : "nasiya-intro-footer"));
  const kb = new InlineKeyboard()
    .text(ctx.t(conditions.length ? "btn-nasiya-agree" : "btn-nasiya-apply"), "n:ok")
    .row()
    .text(ctx.t("btn-nasiya-calc"), "n:c")
    .row();
  await render(ctx, lines.join("\n"), navRow(ctx, kb));
}

/** «▫️ 3 oy — oyiga 1 650 000 so'm» qatorlari. */
function termTable(ctx: Ctx, plans: NasiyaPlan[], amount: number, down = 0): string {
  return plans
    .map((p) =>
      ctx.t("nasiya-term-line", { months: String(p.months), monthly: fmtSum(calcNasiya(amount, p.percent, p.months, down).monthly) }),
    )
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

/** Boshlang'ich to'lovni so'rash (ariza yoki kalkulyator uchun). */
async function askDown(ctx: Ctx, amount: number, opts: { product: string } | { calc: true; months?: number; down: number }): Promise<void> {
  const min = await minDown(amount);
  const { minDownPercent } = await nasiyaConfig();
  const lines: string[] = [];
  if ("product" in opts) {
    await setState(ctx.dbUser.id, { step: "n_down", data: { product: opts.product, amount } });
    lines.push(ctx.t("nasiya-line-product", { product: escapeHtml(opts.product) }));
  } else {
    await setState(ctx.dbUser.id, { step: "n_calc_down", data: { amount, months: opts.months, down: opts.down } });
  }
  lines.push(ctx.t("nasiya-line-amount", { amount: fmtSum(amount) }), "");
  lines.push(min ? ctx.t("nasiya-ask-down-min", { min: fmtSum(min), percent: fmtPercent(minDownPercent) }) : ctx.t("nasiya-ask-down"));
  const kb = new InlineKeyboard();
  if (min) kb.text(ctx.t("btn-nasiya-min-down", { min: fmtSum(min) }), "n:dm").row();
  else kb.text(ctx.t("btn-nasiya-no-down"), "n:d0").row();
  if ("product" in opts) {
    kb.text(ctx.t("btn-nasiya-change-amount"), "n:a").row();
    navRow(ctx, kb);
  } else {
    navRow(ctx, kb, "n:cb");
  }
  await render(ctx, lines.join("\n"), kb);
}

/** Boshlang'ich to'lov tanlandi / yozildi: ariza — muddatlarga, kalkulyator — jadvalga. */
async function afterDown(ctx: Ctx, s: State, down: number): Promise<void> {
  if (s.step === "n_down") return showTerms(ctx, s.data.product, s.data.amount, down);
  if (s.step === "n_calc_down") return showCalc(ctx, s.data.amount, down, s.data.months);
}

// ───────────── Kalkulyator ─────────────

async function askCalcAmount(ctx: Ctx): Promise<void> {
  await setState(ctx.dbUser.id, { step: "n_calc", data: {} });
  await render(ctx, ctx.t("nasiya-calc-ask"), home(ctx, "n"));
}

/** Narx kiritilgan: barcha muddatlar bo'yicha oylik to'lov; muddat tanlansa — oyma-oy jadval. */
async function showCalc(ctx: Ctx, amount: number, down: number, months?: number): Promise<void> {
  const plans = await listPlans();
  if (!plans.length) {
    await clearState(ctx.dbUser.id);
    return void (await render(ctx, ctx.t("nasiya-off"), home(ctx)));
  }
  const plan = months ? plans.find((p) => p.months === months) : undefined;
  await setState(ctx.dbUser.id, { step: "n_calc_term", data: { amount, down, ...(plan ? { months: plan.months } : {}) } });
  const lines = [ctx.t("nasiya-calc-title"), ...priceLines(ctx, amount, down), "", termTable(ctx, plans, amount, down)];
  if (plan) {
    const c = calcNasiya(amount, plan.percent, plan.months, down);
    lines.push(
      "",
      ctx.t("nasiya-calc-plan", {
        months: String(plan.months),
        percent: fmtPercent(plan.percent),
        markup: fmtSum(c.markup),
        total: fmtSum(c.total),
      }),
    );
    nasiyaSchedule(amount, plan.percent, plan.months, down).forEach((pay, i) =>
      lines.push(ctx.t("nasiya-calc-row", { n: String(i + 1), sum: fmtSum(pay) })),
    );
    lines.push("", ctx.t("nasiya-calc-note"));
  } else {
    lines.push("", ctx.t("nasiya-calc-pick"));
  }
  const kb = termButtons(ctx, new InlineKeyboard(), plans, "n:ct:", plan?.months);
  if (plan) kb.text(ctx.t("btn-nasiya-calc-apply"), "n:cy").row();
  kb.text(ctx.t("btn-nasiya-change-down"), "n:cd").row();
  kb.text(ctx.t("btn-nasiya-change-amount"), "n:c").row();
  await render(ctx, lines.join("\n"), navRow(ctx, kb, "n"));
}

/** Kalkulyatorda yangi narx: avvalgi boshlang'ich to'lov yaroqli bo'lsa saqlanadi, aks holda — eng kami. */
async function calcDownFor(amount: number, prev: number): Promise<number> {
  const min = await minDown(amount);
  return prev >= min && prev < amount ? prev : min;
}

// ───────────── 3. Tovar nomi ─────────────

type Preset = { amount: number; months: number; down: number };

async function askProduct(ctx: Ctx, preset: Preset | null = null): Promise<void> {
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

// ───────────── 6. Muddat ─────────────

/** Har bir muddat uchun oylik to'lov jadvali + tanlash tugmalari. */
async function showTerms(ctx: Ctx, product: string, amount: number, down: number): Promise<void> {
  const plans = await listPlans();
  if (!plans.length) {
    await clearState(ctx.dbUser.id);
    return void (await render(ctx, ctx.t("nasiya-off"), home(ctx)));
  }
  await setState(ctx.dbUser.id, { step: "n_term", data: { product, amount, down } });
  const head = [ctx.t("nasiya-line-product", { product: escapeHtml(product) }), ...priceLines(ctx, amount, down)].join("\n");
  const kb = termButtons(ctx, new InlineKeyboard(), plans, "n:t:");
  kb.text(ctx.t("btn-nasiya-change-down"), "n:d").row();
  kb.text(ctx.t("btn-nasiya-change-amount"), "n:a").row();
  navRow(ctx, kb);
  await render(ctx, ctx.t("nasiya-choose-term", { head, table: termTable(ctx, plans, amount, down) }), kb);
}

// ───────────── 7. Hisob-kitob va tasdiqlash ─────────────

async function showSummary(ctx: Ctx, product: string, amount: number, down: number, months: number, percent: number): Promise<void> {
  await setState(ctx.dbUser.id, { step: "n_confirm", data: { product, amount, down, months, percent } });
  const c = calcNasiya(amount, percent, months, down);
  const text = ctx.t("nasiya-summary", {
    product: escapeHtml(product),
    amount: fmtSum(amount),
    down: downLabel(ctx, down),
    rest: fmtSum(c.financed),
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
  const down = s.data.down ?? 0;
  if (!(await activePlan(months))) {
    await ack(ctx, ctx.t("nasiya-plan-changed"), true);
    return showCalc(ctx, s.data.amount, down);
  }
  await ack(ctx);
  await showCalc(ctx, s.data.amount, down, months);
});

/** Kalkulyatorda boshlang'ich to'lovni o'zgartirish. */
priv.callbackQuery("n:cd", async (ctx) => {
  await ack(ctx);
  const s = await getState(ctx.dbUser.id);
  if (s?.step !== "n_calc_term") return startNasiya(ctx);
  await askDown(ctx, s.data.amount, { calc: true, months: s.data.months, down: s.data.down ?? 0 });
});

/** Kalkulyatordagi hisob bilan ariza: narx va boshlang'ich to'lov tekshiriladi, keyin faqat tovar nomi so'raladi. */
priv.callbackQuery("n:cy", async (ctx) => {
  const s = await getState(ctx.dbUser.id);
  if (s?.step !== "n_calc_term" || !s.data.months) {
    await ack(ctx);
    return startNasiya(ctx);
  }
  const reason = await blockedReason(ctx);
  if (reason) return ack(ctx, reason, true);
  const down = s.data.down ?? 0;
  const err = (await amountError(ctx, s.data.amount)) ?? (await downError(ctx, s.data.amount, down));
  if (err) return ack(ctx, err, true);
  await ack(ctx);
  await askProduct(ctx, { amount: s.data.amount, months: s.data.months, down });
});

/** Tovar nomi / boshlang'ich to'lov bosqichidan kalkulyator jadvaliga qaytish. */
priv.callbackQuery("n:cb", async (ctx) => {
  await ack(ctx);
  const s = await getState(ctx.dbUser.id);
  if ((s?.step === "n_product" || s?.step === "n_calc_down") && s.data.amount) {
    return showCalc(ctx, s.data.amount, s.data.down ?? 0, s.data.months);
  }
  await startNasiya(ctx);
});

/** Boshlang'ich to'lovsiz. */
priv.callbackQuery("n:d0", async (ctx) => {
  const s = await getState(ctx.dbUser.id);
  if (s?.step !== "n_down" && s?.step !== "n_calc_down") {
    await ack(ctx);
    return startNasiya(ctx);
  }
  const err = await downError(ctx, s.data.amount, 0);
  if (err) {
    // admin shu orada eng kam boshlang'ich to'lovni kiritgan
    await ack(ctx, err, true);
    return askDown(ctx, s.data.amount, s.step === "n_down" ? { product: s.data.product } : { calc: true, months: s.data.months, down: 0 });
  }
  await ack(ctx);
  await afterDown(ctx, s, 0);
});

/** Eng kam boshlang'ich to'lov bilan. */
priv.callbackQuery("n:dm", async (ctx) => {
  const s = await getState(ctx.dbUser.id);
  if (s?.step !== "n_down" && s?.step !== "n_calc_down") {
    await ack(ctx);
    return startNasiya(ctx);
  }
  const down = await minDown(s.data.amount);
  const err = await downError(ctx, s.data.amount, down);
  if (err) return ack(ctx, err, true);
  await ack(ctx);
  await afterDown(ctx, s, down);
});

/** Muddat bosqichidan boshlang'ich to'lovni o'zgartirish. */
priv.callbackQuery("n:d", async (ctx) => {
  await ack(ctx);
  const s = await getState(ctx.dbUser.id);
  if (s?.step !== "n_term" && s?.step !== "n_confirm") return startNasiya(ctx);
  await askDown(ctx, s.data.amount, { product: s.data.product });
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
  if (s?.step !== "n_down" && s?.step !== "n_term" && s?.step !== "n_confirm") return startNasiya(ctx);
  await askAmount(ctx, s.data.product);
});

priv.callbackQuery("n:b", async (ctx) => {
  await ack(ctx);
  const s = await getState(ctx.dbUser.id);
  if (s?.step !== "n_confirm") return startNasiya(ctx);
  await showTerms(ctx, s.data.product, s.data.amount, s.data.down ?? 0);
});

priv.callbackQuery(/^n:t:(\d+)$/, async (ctx) => {
  const s = await getState(ctx.dbUser.id);
  if (s?.step !== "n_term" && s?.step !== "n_confirm") {
    await ack(ctx);
    return startNasiya(ctx);
  }
  const down = s.data.down ?? 0;
  const plan = await activePlan(Number(ctx.match[1]));
  if (!plan) {
    await ack(ctx, ctx.t("nasiya-plan-changed"), true);
    return showTerms(ctx, s.data.product, s.data.amount, down);
  }
  await ack(ctx);
  await showSummary(ctx, s.data.product, s.data.amount, down, plan.months, plan.percent);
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
  const down = s.data.down ?? 0;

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
    return plan ? showSummary(ctx, product, amount, down, months, plan.percent) : showTerms(ctx, product, amount, down);
  }
  const limitErr = await amountError(ctx, amount);
  if (limitErr) {
    await ack(ctx, limitErr, true);
    return askAmount(ctx, product);
  }
  const downErr = await downError(ctx, amount, down);
  if (downErr) {
    await ack(ctx, downErr, true);
    return askDown(ctx, amount, { product });
  }
  if (await isNasiyaDuplicate(userId, product, amount)) return ack(ctx, ctx.t("nasiya-duplicate"), true);
  await ack(ctx);
  await clearState(userId);

  const c = calcNasiya(amount, percent, months, down);
  const order = await prisma.nasiyaOrder.create({
    data: {
      userId,
      product,
      phone: ctx.dbUser.phone,
      amount: BigInt(amount),
      downPayment: BigInt(down),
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
        // kalkulyatordan: narx, boshlang'ich to'lov va muddat tanlangan — darhol hisob-kitob va tasdiqlash
        const down = s.data.down ?? 0;
        const plan = await activePlan(months);
        if (plan) await showSummary(ctx, text, amount, down, plan.months, plan.percent);
        else await showTerms(ctx, text, amount, down);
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
      const prev = s.step === "n_calc_term" ? (s.data.down ?? 0) : 0;
      await showCalc(ctx, amount, await calcDownFor(amount, prev), s.step === "n_calc_term" ? s.data.months : undefined);
      return true;
    }
    case "n_down":
    case "n_calc_down": {
      const down = parseDown(text);
      if (down === null) {
        await ctx.reply(ctx.t("nasiya-down-invalid"));
        return true;
      }
      const err = await downError(ctx, s.data.amount, down);
      if (err) {
        await ctx.reply(err);
        return true;
      }
      await afterDown(ctx, s, down);
      return true;
    }
    case "n_amount":
    case "n_term":
    case "n_confirm": {
      // muddat / tasdiqlash bosqichida yangi raqam yozilsa — narx almashtiriladi, boshlang'ich to'lov qayta so'raladi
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
      await askDown(ctx, amount, { product: s.data.product });
      return true;
    }
    case "n_terms":
      await startNasiya(ctx);
      return true;
    default:
      return false;
  }
}
