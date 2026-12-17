/**
 * Nasiya (bo'lib to'lash) oqimi — bir nechta nasiya kompaniyasi:
 * 1) «💳 Rasrochka»  2) tovar narxi (so'm) — tovar nomi so'ralmaydi
 * 3) har bir mos kompaniya — alohida xabar: shartlari, har bir muddat bo'yicha oylik va jami to'lov
 *    (foizlar ko'rsatilmaydi) va shu kompaniyaning muddat tugmalari; oxirida — umumiy xabar
 *    (mos kelmaganlar, «Boshlang'ich to'lov», «Narxni o'zgartirish»)
 * 4) muddat tugmasi: oyma-oy to'lov grafigi → «✅ Zakaz berish»
 * 5) ariza shu kompaniyaning kanaliga yuboriladi, kompaniya mijoz bilan bog'lanadi.
 * Boshlang'ich to'lov ixtiyoriy: kiritilmasa — kompaniyaning eng kam talabi (odatda 0).
 * Ustama faqat nasiyaga qolgan summaga (narx − boshlang'ich to'lov) qo'shiladi.
 */
import { Composer, InlineKeyboard, Keyboard } from "grammy";
import type { Ctx } from "../context.ts";
import { prisma } from "../db.ts";
import { escapeHtml } from "../lib/text.ts";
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
  minDownFor,
  nasiyaAvailability,
  NasiyaChannelError,
  nasiyaSchedule,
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

/** Shu kompaniyada boshlang'ich to'lov: mijoz kiritgani yoki kompaniyaning eng kam talabi. */
const payDown = (c: CompanyFull, d: NasiyaDraft) => d.down ?? minDownFor(d.amount, c.minDownPercent);

const clip = (text: string) => (text.length > TEXT_LIMIT ? `${text.slice(0, TEXT_LIMIT - 1)}…` : text);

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

// ───────────── 2. Narx (va ixtiyoriy boshlang'ich to'lov) ─────────────

async function askAmount(ctx: Ctx): Promise<void> {
  await setState(ctx.dbUser.id, { step: "n_amount", data: {} });
  await render(ctx, ctx.t("nasiya-ask-amount"), home(ctx));
}

async function askDown(ctx: Ctx, d: NasiyaDraft): Promise<void> {
  await setState(ctx.dbUser.id, { step: "n_down", data: d });
  const text = [ctx.t("nasiya-line-amount", { amount: fmtSum(d.amount) }), "", ctx.t("nasiya-ask-down")].join("\n");
  const kb = new InlineKeyboard().text(ctx.t("btn-nasiya-no-down"), "n:d0").row();
  await render(ctx, text, navRow(ctx, kb, "n:o"));
}

// ───────────── 3. Har bir kompaniya — alohida xabar ─────────────

/** Kompaniya xabari: shartlar, muddatlar (oylik + jami) va muddat tugmalari. */
function companyMessage(ctx: Ctx, c: CompanyFull, d: NasiyaDraft): { text: string; kb: InlineKeyboard } {
  const down = payDown(c, d);
  const lines = [ctx.t("nasiya-company-title", { company: escapeHtml(c.name) }), ""];
  if (down > 0) {
    lines.push(
      d.down === null ? ctx.t("nasiya-line-down-min", { down: fmtSum(down) }) : ctx.t("nasiya-line-down", { down: downLabel(ctx, down) }),
      ctx.t("nasiya-line-rest", { rest: fmtSum(d.amount - down) }),
      "",
    );
  }
  lines.push(ctx.t("nasiya-terms-list"));
  for (const p of c.plans) {
    const x = calcNasiya(d.amount, p.percent, p.months, down);
    lines.push(ctx.t("nasiya-term-line-total", { months: String(p.months), monthly: fmtSum(x.monthly), total: fmtSum(x.total) }));
  }
  if (c.conditions.length) {
    lines.push("", ctx.t("nasiya-terms-subtitle"));
    c.conditions.forEach((x, i) => lines.push(`<b>${i + 1}.</b> ${escapeHtml(x.text)}`));
  }
  lines.push("", ctx.t("nasiya-pick-term"));

  const kb = new InlineKeyboard();
  c.plans.forEach((p, i) => {
    kb.text(ctx.t("btn-nasiya-term", { months: String(p.months) }), `n:t:${c.id}:${p.months}`);
    if (i % 3 === 2) kb.row();
  });
  if (c.plans.length % 3) kb.row();
  return { text: clip(lines.join("\n")), kb };
}

const SEND_OPTS = { parse_mode: "HTML" as const, link_preview_options: { is_disabled: true } };

/**
 * Barcha kompaniyalar: har bir mos kompaniya — alohida xabar (o'z muddat tugmalari bilan),
 * oxirida umumiy xabar. Tugma bosilgan xabar (masalan, tasdiqlash yoki «Boshlang'ich to'lov» ekrani) o'chiriladi.
 */
async function showOffers(ctx: Ctx, d: NasiyaDraft): Promise<void> {
  const companies = await readyCompanies();
  if (!companies.length) return showOff(ctx);
  await setState(ctx.dbUser.id, { step: "n_offers", data: d });

  const msg = ctx.callbackQuery?.message;
  if (msg) await ctx.api.deleteMessage(msg.chat.id, msg.message_id).catch(() => {});

  const skipped: string[] = [];
  let okCount = 0;
  for (const c of companies) {
    const e = eligibility(c, d.amount, payDown(c, d));
    if (!e.ok) {
      skipped.push(`🏦 <b>${escapeHtml(c.name)}</b> — ${ineligibleText(ctx, e)}`);
      continue;
    }
    okCount++;
    const m = companyMessage(ctx, c, d);
    await ctx.reply(m.text, { ...SEND_OPTS, reply_markup: m.kb });
  }

  const lines = [ctx.t("nasiya-offers-title"), "", ctx.t("nasiya-line-amount", { amount: fmtSum(d.amount) })];
  if (d.down !== null) lines.push(ctx.t("nasiya-line-down", { down: downLabel(ctx, d.down) }));
  if (skipped.length) lines.push("", ctx.t("nasiya-offers-skipped"), ...skipped);
  lines.push("", ctx.t(okCount ? "nasiya-offers-pick" : "nasiya-offers-none"));

  const kb = new InlineKeyboard()
    .text(ctx.t("btn-nasiya-change-down"), "n:d")
    .row()
    .text(ctx.t("btn-nasiya-change-amount"), "n:a")
    .row();
  await ctx.reply(clip(lines.join("\n")), { ...SEND_OPTS, reply_markup: navRow(ctx, kb) });
}

/** Tasdiqlashdan «Muddatni o'zgartirish»: shu xabar yana kompaniya xabariga aylanadi. */
async function showCompany(ctx: Ctx, d: NasiyaDraft, companyId: number, acked = false): Promise<void> {
  const answer = (text?: string) => (acked ? undefined : ack(ctx, text, Boolean(text)));
  const c = await readyCompany(companyId);
  if (!c) {
    await answer(ctx.t("nasiya-company-gone"));
    return showOffers(ctx, d);
  }
  const e = eligibility(c, d.amount, payDown(c, d));
  if (!e.ok) {
    await answer(ineligibleText(ctx, e));
    return showOffers(ctx, d);
  }
  await answer();
  await setState(ctx.dbUser.id, { step: "n_offers", data: d });
  const m = companyMessage(ctx, c, d);
  await render(ctx, m.text, m.kb);
}

// ───────────── 4. Muddat: to'lov grafigi va «Zakaz berish» ─────────────

async function showConfirm(ctx: Ctx, d: NasiyaDraft, c: CompanyFull, months: number, percent: number): Promise<void> {
  const pay = payDown(c, d);
  await setState(ctx.dbUser.id, { step: "n_confirm", data: { ...d, companyId: c.id, months, percent, pay } });
  const x = calcNasiya(d.amount, percent, months, pay);
  const schedule = nasiyaSchedule(d.amount, percent, months, pay)
    .map((sum, i) => ctx.t("nasiya-schedule-row", { n: String(i + 1), sum: fmtSum(sum) }))
    .join("\n");
  const text = ctx.t("nasiya-summary", {
    company: escapeHtml(c.name),
    amount: fmtSum(d.amount),
    down: downLabel(ctx, pay),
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
  await render(ctx, clip(text), kb);
}

// ───────────── Callbacklar ─────────────

/** Eski versiya bosqichlarida (product bor, down: number) ham ishlaydi; narxi yo'q bo'lsa — null. */
const draftOf = (s: State | null): NasiyaDraft | null => {
  if (!s || !(s.step === "n_offers" || s.step === "n_down" || s.step === "n_confirm")) return null;
  const { amount, down } = s.data as { amount?: unknown; down?: unknown };
  if (typeof amount !== "number") return null;
  return { amount, down: typeof down === "number" ? down : null };
};

priv.callbackQuery("n", async (ctx) => {
  await ack(ctx);
  await startNasiya(ctx);
});

/** Narxni o'zgartirish. */
priv.callbackQuery("n:a", async (ctx) => {
  await ack(ctx);
  if (!draftOf(await getState(ctx.dbUser.id))) return startNasiya(ctx);
  await askAmount(ctx);
});

/** Boshlang'ich to'lov kiritish / o'zgartirish. */
priv.callbackQuery("n:d", async (ctx) => {
  await ack(ctx);
  const d = draftOf(await getState(ctx.dbUser.id));
  if (!d) return startNasiya(ctx);
  await askDown(ctx, d);
});

/** Boshlang'ich to'lovsiz. */
priv.callbackQuery("n:d0", async (ctx) => {
  await ack(ctx);
  const s = await getState(ctx.dbUser.id);
  const d = s?.step === "n_down" ? draftOf(s) : null;
  if (!d) return startNasiya(ctx);
  await showOffers(ctx, { amount: d.amount, down: 0 });
});

/** Barcha kompaniyalar takliflari (qaytadan). */
priv.callbackQuery("n:o", async (ctx) => {
  await ack(ctx);
  const d = draftOf(await getState(ctx.dbUser.id));
  if (!d) return startNasiya(ctx);
  await showOffers(ctx, d);
});

/** Tasdiqlashdan «Muddatni o'zgartirish». */
priv.callbackQuery(/^n:k:(\d+)$/, async (ctx) => {
  const d = draftOf(await getState(ctx.dbUser.id));
  if (!d) {
    await ack(ctx);
    return startNasiya(ctx);
  }
  await showCompany(ctx, d, Number(ctx.match[1]));
});

/** Kompaniya xabaridagi muddat tugmasi: to'lov grafigi va «Zakaz berish». */
priv.callbackQuery(/^n:t:(\d+):(\d+)$/, async (ctx) => {
  const d = draftOf(await getState(ctx.dbUser.id));
  if (!d) {
    await ack(ctx);
    return startNasiya(ctx);
  }
  const months = Number(ctx.match[2]);
  const c = await readyCompany(Number(ctx.match[1]));
  if (!c) {
    await ack(ctx, ctx.t("nasiya-company-gone"), true);
    return showOffers(ctx, d);
  }
  const e = eligibility(c, d.amount, payDown(c, d));
  if (!e.ok) {
    await ack(ctx, ineligibleText(ctx, e), true);
    return showOffers(ctx, d);
  }
  const plan = c.plans.find((p) => p.months === months);
  if (!plan) {
    await ack(ctx, ctx.t("nasiya-plan-changed"), true);
    return showCompany(ctx, d, c.id, true);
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
  const d = draftOf(s);
  if (!d || typeof s.data.pay !== "number") {
    await ack(ctx);
    return startNasiya(ctx);
  }
  const userId = ctx.dbUser.id;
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
  const pay = payDown(c, d);
  const e = eligibility(c, d.amount, pay);
  if (!e.ok) {
    await ack(ctx, ineligibleText(ctx, e), true);
    return showOffers(ctx, d);
  }
  // Admin shu orada foizni / boshlang'ich to'lov talabini o'zgartirgan yoki muddatni o'chirgan bo'lsa —
  // mijoz yangi hisobni ko'rib tasdiqlaydi
  const plan = c.plans.find((p) => p.months === months);
  if (!plan || plan.percent !== percent || pay !== s.data.pay) {
    await ack(ctx, ctx.t("nasiya-plan-changed"), true);
    return plan ? showConfirm(ctx, d, c, months, plan.percent) : showCompany(ctx, d, c.id, true);
  }
  if (await isNasiyaDuplicate(userId, c.id, "", d.amount)) return ack(ctx, ctx.t("nasiya-duplicate"), true);
  await ack(ctx);
  await clearState(userId);

  const x = calcNasiya(d.amount, percent, months, pay);
  const order = await prisma.nasiyaOrder.create({
    data: {
      userId,
      companyId: c.id,
      companyName: c.name,
      product: "",
      phone: ctx.dbUser.phone,
      amount: BigInt(d.amount),
      downPayment: BigInt(pay),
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

/** Eski xabarlardagi nasiya tugmalari (avvalgi kalkulyator, n:p va h.k.) — nasiya boshidan. */
priv.callbackQuery(/^n:/, async (ctx) => {
  await ack(ctx);
  await startNasiya(ctx);
});

// ───────────── Matn (client.ts dagi umumiy matn handleridan chaqiriladi) ─────────────

/** Nasiya bosqichidagi matnni ishlaydi. Bu bosqich nasiyaga tegishli bo'lmasa — false. */
export async function handleNasiyaText(ctx: Ctx, s: State, text: string): Promise<boolean> {
  switch (s.step) {
    case "n_amount":
    case "n_offers":
    case "n_confirm": {
      // takliflar yoki tasdiqlash bosqichida yangi raqam yozilsa — yangi narx bilan qayta hisoblanadi
      const amount = parseAmount(text);
      if (amount === null) {
        await ctx.reply(ctx.t("nasiya-amount-invalid"));
        return true;
      }
      await showOffers(ctx, { amount, down: null });
      return true;
    }
    case "n_down": {
      const d = draftOf(s);
      if (!d) {
        await startNasiya(ctx);
        return true;
      }
      const down = parseDown(text);
      if (down === null) {
        await ctx.reply(ctx.t("nasiya-down-invalid"));
        return true;
      }
      if (down >= d.amount) {
        await ctx.reply(ctx.t("nasiya-down-max", { amount: fmtSum(d.amount) }));
        return true;
      }
      await showOffers(ctx, { amount: d.amount, down });
      return true;
    }
    default:
      // avvalgi versiyadagi nasiya bosqichlari (n_product, n_company, n_calc, …)
      if ((s.step as string).startsWith("n_")) {
        await startNasiya(ctx);
        return true;
      }
      return false;
  }
}
