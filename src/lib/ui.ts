import { GrammyError, InlineKeyboard } from "grammy";
import type { Ctx } from "../context.ts";

/**
 * "Bitta xabar — bitta ekran": callback bo'lsa mavjud xabarni tahrirlaydi,
 * aks holda yangi xabar yuboradi. Rasmli xabarni matnga aylantirib bo'lmaydi —
 * u holda eski xabar o'chirilib, yangisi yuboriladi.
 */
export async function render(ctx: Ctx, text: string, keyboard?: InlineKeyboard): Promise<number | undefined> {
  const msg = ctx.callbackQuery?.message;
  const opts = { parse_mode: "HTML" as const, reply_markup: keyboard, link_preview_options: { is_disabled: true } };
  if (msg && "text" in msg && msg.text !== undefined) {
    try {
      await ctx.editMessageText(text, opts);
      return msg.message_id;
    } catch (err) {
      if (err instanceof GrammyError && err.description.includes("message is not modified")) return msg.message_id;
      // eski xabar tahrirlab bo'lmaydigan bo'lsa — yangisini yuboramiz
    }
  } else if (msg) {
    await ctx.api.deleteMessage(msg.chat.id, msg.message_id).catch(() => {});
  }
  const sent = await ctx.reply(text, opts);
  return sent.message_id;
}

/** Callbackka javob (soat belgisini o'chiradi); xatoni yutadi. */
export async function ack(ctx: Ctx, text?: string, alert = false): Promise<void> {
  if (!ctx.callbackQuery) return;
  await ctx.answerCallbackQuery(text ? { text, show_alert: alert } : undefined).catch(() => {});
}

/** Tugmalarni n tadan qatorlarga terish. */
export function grid(kb: InlineKeyboard, items: Array<[string, string]>, perRow = 2): InlineKeyboard {
  items.forEach(([label, data], i) => {
    kb.text(label, data);
    if ((i + 1) % perRow === 0) kb.row();
  });
  if (items.length % perRow !== 0) kb.row();
  return kb;
}

export function navRow(ctx: Ctx, kb: InlineKeyboard, back?: string): InlineKeyboard {
  if (back) kb.text(ctx.t("btn-back"), back);
  return kb.text(ctx.t("btn-home"), "m").row();
}

export function idArg(ctx: Ctx, i = 1): number {
  return Number.parseInt(String(ctx.match?.[i] ?? ""), 10);
}
