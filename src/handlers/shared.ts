/** Mijoz oqimlari (zakaz, nasiya, Trade In) uchun umumiy qadamlar. */
import { Keyboard } from "grammy";
import type { Ctx } from "../context.ts";
import { getNumberSetting } from "../services/settings.ts";
import { setState, type State } from "../services/state.ts";

type PhoneNext = Extract<State, { step: "phone" }>["data"];

/** Faqat o'z Telegram raqamini ulashish tugmasi (request_contact); raqam kelgach `next` ga o'tiladi. */
export async function requestPhone(ctx: Ctx, next: PhoneNext = {}): Promise<void> {
  await setState(ctx.dbUser.id, { step: "phone", data: next });
  await ctx.reply(ctx.t("phone-ask"), { reply_markup: phoneKeyboard(ctx) });
}

export const phoneKeyboard = (ctx: Ctx) => new Keyboard().requestContact(ctx.t("btn-send-phone")).resized().oneTime();

/** Ariza berish mumkinmi (bloklanmagan, kunlik limit). Mumkin bo'lmasa — sababi (matn). */
export async function blockedReason(ctx: Ctx, countToday: (userId: bigint) => Promise<number>): Promise<string | null> {
  if (ctx.dbUser.isBanned) return ctx.t("order-banned");
  const limit = await getNumberSetting("daily_limit");
  if ((await countToday(ctx.dbUser.id)) >= limit) return ctx.t("order-limit", { limit });
  return null;
}
