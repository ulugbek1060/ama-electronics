/**
 * Nasiya (bo'lib to'lash) oqimi — bir nechta nasiya kompaniyasi:
 * 1) «💳 Rasrochka»  2) tovar nomi  3) narxi (so'm)  4) boshlang'ich to'lov (summa yoki «boshlang'ich to'lovsiz»)
 * 5) barcha kompaniyalar takliflari: har bir muddat bo'yicha oylik to'lov (foizlar ko'rsatilmaydi)
 * 6) kompaniya tanlanadi: uning shartlari va muddatlari (oylik + jami)
 * 7) muddat tanlanadi: oyma-oy to'lov grafigi → «✅ Zakaz berish»
 * 8) ariza shu kompaniyaning kanaliga yuboriladi, kompaniya mijoz bilan bog'lanadi.
 * Ustama faqat nasiyaga qolgan summaga (narx − boshlang'ich to'lov) qo'shiladi.
 */
import { Composer, InlineKeyboard, Keyboard } from "grammy";
import type { Ctx } from "../context.ts";
import { prisma } from "../db.ts";
import { escapeHtml, findBannedWord } from "../lib/text.ts";
import { ack, navRow, render } from "../lib/ui.ts";
import { logger } from "../logger.ts";
import {
  calcNasiya,
  type CompanyFull,
  countNasiyaToday,
  eligibility,
  type Eligibility,
  fmtSum,
  isNasiyaDuplicate,
  nasiyaAvailability,
  NasiyaChannelError,
  nasiyaSchedule,
  parseAmount,
  PRODUCT_MAX,
  readyCompanies,
  readyCompany,
  sendNasiyaToChannel,
} from "../services/nasiya.ts";
import { getNumberSetting, getSetting } from "../services/settings.ts";
import { clearState, getState, setState, type NasiyaDraft, type State } from "../services/state.ts";
import { notifyAdmins } from "../services/users.ts";

export const nasiyaHandlers = new Composer<Ctx>();
const priv = nasiyaHandlers.chatType("private");

/** Telegram xabari 4096 belgi; takliflar ro'yxati bundan oshsa — ixcham ko'rinish. */
const TEXT_LIMIT = 3900;

const home = (ctx: Ctx, back?: string) => navRow(ctx, new InlineKeyboard(), back);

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

/** «Tovar / Narxi / Boshlang'ich to'lov / Nasiyaga qoladi» qatorlari. */
function draftLines(ctx: Ctx, d: NasiyaDraft): string[] {
  const lines = [
    ctx.t("nasiya-line-product", { product: escapeHtml(d.product) }),
    ctx.t("nasiya-line-amount", { amount: fmtSum(d.amount) }),
    ctx.t("nasiya-line-down", { down: downLabel(ctx, d.down) }),
  ];
  if (d.down > 0) lines.push(ctx.t("nasiya-line-rest", { rest: fmtSum(d.amount - d.down) }));
  return lines;
}

/** Kompaniya bu narx bilan nasiya bermasa — sababi (matn). */
function ineligibleText(ctx: Ctx, e: Exclude<Eligibility, { ok: true }>): string {
  if (e.reason === "amount_min") return ctx.t("nasiya-company-min", { min: fmtSum(e.min) });
  if (e.reason === "amount_max") return ctx.t("nasiya-company-max", { max: fmtSum(e.max) });
  return ctx.t("nasiya-company-down", { min: fmtSum(e.min) });
}

/** Kompaniya muddatlari: «▫️ 6 oy — oyiga 1 000 000 so'm». */
function termLines(ctx: Ctx, c: CompanyFull, d: NasiyaDraft, withTotal = false): string[] {
  return c.plans.map((p) => {
    const x = calcNasiya(d.amount, p.percent, p.months, d.down);
    const args = { months: String(p.months), monthly: fmtSum(x.monthly), total: fmtSum(x.total) };
    return ctx.t(withTotal ? "nasiya-term-line-total" : "nasiya-term-line", args);
  });
}

/** Ixcham: «3–12 oy · oyiga 500 000 – 1 650 000 so'm». */
function compactLine(ctx: Ctx, c: CompanyFull, d: NasiyaDraft): string {
  const monthly = c.plans.map((p) => calcNasiya(d.amount, p.percent, p.months, d.down).monthly);
  const months = c.plans.map((p) => p.months);
  return ctx.t("nasiya-term-compact", {
    months: months.length > 1 ? `${Math.min(...months)}–${Math.max(...months)}` : String(months[0]),
    monthly: monthly.length > 1 ? `${fmtSum(Math.min(...monthly))} – ${fmtSum(Math.max(...monthly))}` : fmtSum(monthly[0]!),
  });
}

// ───────────── 1. Kirish ─────────────

/** «💳 Rasrochka» bosildi: tekshiruvlar, keyin tovar nomi so'raladi. */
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
  await askProduct(ctx);
}

// ───────────── 2–4. Tovar, narx, boshlang'ich to'lov ─────────────

async function askProduct(ctx: Ctx): Promise<void> {
  await setState(ctx.dbUser.id, { step: "n_product", data: {} });
  await render(ctx, ctx.t("nasiya-ask-product"), home(ctx));
}

async function askAmount(ctx: Ctx, product: string): Promise<void> {
  await setState(ctx.dbUser.id, { step: "n_amount", data: { product } });
  await render(ctx, ctx.t("nasiya-ask-amount", { product: escapeHtml(product) }), home(ctx, "n:p"));
}

async function askDown(ctx: Ctx, product: string, amount: number): Promise<void> {
  await setState(ctx.dbUser.id, { step: "n_down", data: { product, amount } });
  const text = [
    ctx.t("nasiya-line-product", { product: escapeHtml(product) }),
    ctx.t("nasiya-line-amount", { amount: fmtSum(amount) }),
    "",
    ctx.t("nasiya-ask-down"),
  ].join("\n");
  const kb = new InlineKeyboard().text(ctx.t("btn-nasiya-no-down"), "n:d0").row();
  await render(ctx, text, navRow(ctx, kb, "n:a"));
}

// ───────────── 5. Barcha kompaniyalar takliflari ─────────────

async function showOffers(ctx: Ctx, d: NasiyaDraft): Promise<void> {
  const companies = await readyCompanies();
  if (!companies.length) return showOff(ctx);
  await setState(ctx.dbUser.id, { step: "n_offers", data: d });

  const kb = new InlineKeyboard();
  const blocks: Array<{ head: string; full: string[]; compact: string[] }> = [];
  let okCount = 0;
  for (const c of companies) {
    const head = ctx.t("nasiya-company-title", { company: escapeHtml(c.name) });
    const e = eligibility(c, d.amount, d.down);
    if (e.ok) {
      okCount++;
      blocks.push({ head, full: termLines(ctx, c, d), compact: [compactLine(ctx, c, d)] });
      kb.text(ctx.t("btn-nasiya-company", { company: c.name }), `n:k:${c.id}`).row();
    } else {
      const why = ineligibleText(ctx, e);
      blocks.push({ head, full: [why], compact: [why] });
    }
  }

  const head = [ctx.t("nasiya-offers-title"), "", ...draftLines(ctx, d), ""];
  const footer = ["", ctx.t(okCount ? "nasiya-offers-pick" : "nasiya-offers-none")];
  const build = (compact: boolean) =>
    [...head, blocks.map((b) => [b.head, ...(compact ? b.compact : b.full)].join("\n")).join("\n\n"), ...footer].join("\n");
  let text = build(false);
  if (text.length > TEXT_LIMIT) text = build(true);

  kb.text(ctx.t("btn-nasiya-change-down"), "n:d").row();
  kb.text(ctx.t("btn-nasiya-change-amount"), "n:a").row();
  await render(ctx, text, navRow(ctx, kb));
}

// ───────────── 6. Kompaniya: shartlar va muddatlar ─────────────

/** `acked` — callbackka allaqachon javob berilgan (masalan, ogohlantirish bilan): ikkinchi javob yuborilmaydi. */
async function showCompany(ctx: Ctx, d: NasiyaDraft, companyId: number, acked = false): Promise<void> {
  const answer = (text?: string) => (acked ? undefined : ack(ctx, text, Boolean(text)));
  const c = await readyCompany(companyId);
  if (!c) {
    await answer(ctx.t("nasiya-company-gone"));
    return showOffers(ctx, d);
  }
  const e = eligibility(c, d.amount, d.down);
  if (!e.ok) {
    await answer(ineligibleText(ctx, e));
    return showOffers(ctx, d);
  }
  await answer();
  await setState(ctx.dbUser.id, { step: "n_company", data: { ...d, companyId: c.id } });

  const lines = [ctx.t("nasiya-company-title", { company: escapeHtml(c.name) }), "", ...draftLines(ctx, d)];
  if (c.conditions.length) {
    lines.push("", ctx.t("nasiya-terms-subtitle"));
    c.conditions.forEach((x, i) => lines.push(`<b>${i + 1}.</b> ${escapeHtml(x.text)}`));
  }
  lines.push("", ctx.t("nasiya-terms-list"), ...termLines(ctx, c, d, true), "", ctx.t("nasiya-pick-term"));
  let text = lines.join("\n");
  if (text.length > TEXT_LIMIT) text = `${text.slice(0, TEXT_LIMIT - 1)}…`;

  const kb = new InlineKeyboard();
  c.plans.forEach((p, i) => {
    kb.text(ctx.t("btn-nasiya-term", { months: String(p.months) }), `n:t:${c.id}:${p.months}`);
    if (i % 3 === 2) kb.row();
  });
  if (c.plans.length % 3) kb.row();
  kb.text(ctx.t("btn-nasiya-other-companies"), "n:o").row();
  await render(ctx, text, navRow(ctx, kb));
}

// ───────────── 7. Muddat: to'lov grafigi va «Zakaz berish» ─────────────

async function showConfirm(ctx: Ctx, d: NasiyaDraft, c: CompanyFull, months: number, percent: number): Promise<void> {
  await setState(ctx.dbUser.id, { step: "n_confirm", data: { ...d, companyId: c.id, months, percent } });
  const x = calcNasiya(d.amount, percent, months, d.down);
  const schedule = nasiyaSchedule(d.amount, percent, months, d.down)
    .map((sum, i) => ctx.t("nasiya-schedule-row", { n: String(i + 1), sum: fmtSum(sum) }))
    .join("\n");
  const text = ctx.t("nasiya-summary", {
    company: escapeHtml(c.name),
    product: escapeHtml(d.product),
    amount: fmtSum(d.amount),
    down: downLabel(ctx, d.down),
    rest: fmtSum(x.financed),
    months: String(months),
    total: fmtSum(x.total),
    monthly: fmtSum(x.monthly),
    schedule,
    phone: escapeHtml(ctx.dbUser.phone ?? ""),
  });
  const kb = new InlineKeyboard()
    .text(ctx.t("btn-nasiya-order"), "n:y")
    .row()
    .text(ctx.t("btn-nasiya-change-term"), `n:k:${c.id}`)
    .row()
    .text(ctx.t("btn-nasiya-other-companies"), "n:o")
    .row()
    .text(ctx.t("btn-cancel"), "n:x")
    .row();
  await render(ctx, text, kb);
}

// ───────────── Callbacklar ─────────────

const draftOf = (s: State | null): NasiyaDraft | null =>
  s && (s.step === "n_offers" || s.step === "n_company" || s.step === "n_confirm")
    ? { product: s.data.product, amount: s.data.amount, down: s.data.down ?? 0 }
    : null;

priv.callbackQuery("n", async (ctx) => {
  await ack(ctx);
  await startNasiya(ctx);
});

/** Narx bosqichidan orqaga — tovar nomini qayta yozish. */
priv.callbackQuery("n:p", async (ctx) => {
  await ack(ctx);
  const s = await getState(ctx.dbUser.id);
  if (!s?.step.startsWith("n_")) return startNasiya(ctx);
  await askProduct(ctx);
});

/** Narxni o'zgartirish (boshlang'ich to'lov, takliflar, kompaniya yoki tasdiqlash bosqichidan). */
priv.callbackQuery("n:a", async (ctx) => {
  await ack(ctx);
  const s = await getState(ctx.dbUser.id);
  const product = s?.step === "n_down" ? s.data.product : draftOf(s)?.product;
  if (!product) return startNasiya(ctx);
  await askAmount(ctx, product);
});

/** Boshlang'ich to'lovni o'zgartirish. */
priv.callbackQuery("n:d", async (ctx) => {
  await ack(ctx);
  const d = draftOf(await getState(ctx.dbUser.id));
  if (!d) return startNasiya(ctx);
  await askDown(ctx, d.product, d.amount);
});

/** Boshlang'ich to'lovsiz. */
priv.callbackQuery("n:d0", async (ctx) => {
  await ack(ctx);
  const s = await getState(ctx.dbUser.id);
  if (s?.step !== "n_down") return startNasiya(ctx);
  await showOffers(ctx, { product: s.data.product, amount: s.data.amount, down: 0 });
});

/** Barcha kompaniyalar takliflariga qaytish. */
priv.callbackQuery("n:o", async (ctx) => {
  await ack(ctx);
  const d = draftOf(await getState(ctx.dbUser.id));
  if (!d) return startNasiya(ctx);
  await showOffers(ctx, d);
});

/** Kompaniya tanlandi (yoki tasdiqlashdan «Muddatni o'zgartirish»). */
priv.callbackQuery(/^n:k:(\d+)$/, async (ctx) => {
  const d = draftOf(await getState(ctx.dbUser.id));
  if (!d) {
    await ack(ctx);
    return startNasiya(ctx);
  }
  await showCompany(ctx, d, Number(ctx.match[1]));
});

/** Muddat tanlandi: to'lov grafigi va «Zakaz berish». */
priv.callbackQuery(/^n:t:(\d+):(\d+)$/, async (ctx) => {
  const s = await getState(ctx.dbUser.id);
  const d = draftOf(s);
  if (!d) {
    await ack(ctx);
    return startNasiya(ctx);
  }
  const companyId = Number(ctx.match[1]);
  const months = Number(ctx.match[2]);
  const c = await readyCompany(companyId);
  const plan = c?.plans.find((p) => p.months === months);
  if (!c || !plan) {
    await ack(ctx, ctx.t("nasiya-plan-changed"), true);
    return c ? showCompany(ctx, d, c.id, true) : showOffers(ctx, d);
  }
  await ack(ctx);
  await showConfirm(ctx, d, c, plan.months, plan.percent);
});

priv.callbackQuery("n:x", async (ctx) => {
  await ack(ctx);
  await clearState(ctx.dbUser.id);
  await render(ctx, ctx.t("nasiya-cancelled"), home(ctx));
});

/** «✅ Zakaz berish»: hamma narsa qayta tekshiriladi, ariza kompaniya kanaliga yuboriladi. */
priv.callbackQuery("n:y", async (ctx) => {
  const s = await getState(ctx.dbUser.id);
  // ikki marta bosish yoki eski xabar: ariza allaqachon yuborilgan / bekor qilingan — ekran o'zgarmaydi
  if (s?.step !== "n_confirm" || !ctx.dbUser.phone) return ack(ctx);
  const userId = ctx.dbUser.id;
  const d: NasiyaDraft = { product: s.data.product, amount: s.data.amount, down: s.data.down ?? 0 };
  const { companyId, months, percent } = s.data;

  if ((await nasiyaAvailability()) !== "ok") {
    await ack(ctx);
    return showOff(ctx);
  }
  const reason = await blockedReason(ctx);
  if (reason) return ack(ctx, reason, true);

  const c = await readyCompany(companyId);
  if (!c) {
    await ack(ctx, ctx.t("nasiya-company-gone"), true);
    return showOffers(ctx, d);
  }
  const e = eligibility(c, d.amount, d.down);
  if (!e.ok) {
    await ack(ctx, ineligibleText(ctx, e), true);
    return showOffers(ctx, d);
  }
  // Admin shu orada foizni o'zgartirgan / muddatni o'chirgan bo'lsa — mijoz yangi hisobni ko'rib tasdiqlaydi
  const plan = c.plans.find((p) => p.months === months);
  if (!plan || plan.percent !== percent) {
    await ack(ctx, ctx.t("nasiya-plan-changed"), true);
    return plan ? showConfirm(ctx, d, c, months, plan.percent) : showCompany(ctx, d, c.id, true);
  }
  if (await isNasiyaDuplicate(userId, c.id, d.product, d.amount)) return ack(ctx, ctx.t("nasiya-duplicate"), true);
  await ack(ctx);
  await clearState(userId);

  const x = calcNasiya(d.amount, percent, months, d.down);
  const order = await prisma.nasiyaOrder.create({
    data: {
      userId,
      companyId: c.id,
      companyName: c.name,
      product: d.product,
      phone: ctx.dbUser.phone,
      amount: BigInt(d.amount),
      downPayment: BigInt(d.down),
      months,
      percent,
      total: BigInt(x.total),
      monthly: BigInt(x.monthly),
    },
  });
  const kb = new InlineKeyboard().text(ctx.t("btn-my"), "my").row().text(ctx.t("btn-home"), "m").row();
  try {
    await sendNasiyaToChannel(ctx.api, order.id);
    await render(ctx, ctx.t("nasiya-sent", { id: order.id, company: escapeHtml(c.name) }), kb);
  } catch (err) {
    logger.error({ err, orderId: order.id }, "send nasiya to channel failed");
    await prisma.nasiyaOrder.update({ where: { id: order.id }, data: { status: "failed" } });
    const why = err instanceof NasiyaChannelError ? "kompaniya kanali ulanmagan yoki bot admin emas" : "Telegram xatosi";
    await notifyAdmins(ctx.api, `⚠️ Nasiya arizasi #${order.id} «${escapeHtml(c.name)}» kanaliga yuborilmadi (${why}).`);
    await render(ctx, ctx.t("nasiya-send-error"), home(ctx));
  }
});

/** Eski xabarlardagi nasiya tugmalari (avvalgi kalkulyator, shartlar va h.k.) — nasiya boshidan. */
priv.callbackQuery(/^n:/, async (ctx) => {
  await ack(ctx);
  await startNasiya(ctx);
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
      await askAmount(ctx, text);
      return true;
    }
    case "n_amount":
    case "n_offers":
    case "n_company":
    case "n_confirm": {
      // keyingi bosqichlarda yangi raqam yozilsa — narx almashtiriladi, boshlang'ich to'lov qayta so'raladi
      const amount = parseAmount(text);
      if (amount === null) {
        await ctx.reply(ctx.t("nasiya-amount-invalid"));
        return true;
      }
      await askDown(ctx, s.data.product, amount);
      return true;
    }
    case "n_down": {
      const down = parseDown(text);
      if (down === null) {
        await ctx.reply(ctx.t("nasiya-down-invalid"));
        return true;
      }
      if (down >= s.data.amount) {
        await ctx.reply(ctx.t("nasiya-down-max", { amount: fmtSum(s.data.amount) }));
        return true;
      }
      await showOffers(ctx, { product: s.data.product, amount: s.data.amount, down });
      return true;
    }
    default:
      // avvalgi versiyadagi nasiya bosqichlari (n_terms, n_calc, …)
      if ((s.step as string).startsWith("n_")) {
        await startNasiya(ctx);
        return true;
      }
      return false;
  }
}
