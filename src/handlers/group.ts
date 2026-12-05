import { Composer, InlineKeyboard } from "grammy";
import { config } from "../config.ts";
import type { Ctx } from "../context.ts";
import { prisma } from "../db.ts";
import { t, type Lang } from "../i18n.ts";
import { escapeHtml, findBannedWord, hasLink } from "../lib/text.ts";
import { ack, idArg } from "../lib/ui.ts";
import { logger } from "../logger.ts";
import { categories, categoryLabel, getCategory, invalidateCatalog } from "../services/catalog.ts";
import { refreshGroupOrder } from "../services/orders.ts";
import { getSetting } from "../services/settings.ts";
import { isAdmin, notifyAdmins, touchUser } from "../services/users.ts";

export const groupHandlers = new Composer<Ctx>();
const groups = groupHandlers.chatType(["group", "supergroup"]);

/** Bot guruhda kerakli huquqlarga egami. */
export async function checkGroupRights(ctx: Ctx, chatId: bigint): Promise<{ ok: boolean; missing: string[] }> {
  const me = await ctx.api.getChatMember(Number(chatId), ctx.me.id);
  if (me.status !== "administrator") return { ok: false, missing: ["administrator"] };
  const missing: string[] = [];
  if (!me.can_delete_messages) missing.push("xabar o'chirish");
  if (!me.can_restrict_members) missing.push("bloklash");
  if (!me.can_invite_users) missing.push("taklif havolasi");
  return { ok: missing.length === 0, missing };
}

// ───────────── Guruhni bo'limga ulash ─────────────

groups.command("link", async (ctx) => {
  if (!(await isAdmin(BigInt(ctx.from.id)))) return;
  if (ctx.chat.type !== "supergroup") {
    await ctx.reply(
      "⚠️ Guruhni supergroup ga aylantiring: guruh sozlamalari → «Yangi a'zolar uchun chat tarixi» → Ko'rinadigan. So'ng /link ni qayta yuboring.",
    );
    return;
  }
  const rights = await checkGroupRights(ctx, BigInt(ctx.chat.id));
  if (!rights.ok) {
    await ctx.reply(`⚠️ Botni administrator qiling. Yetishmayotgan huquqlar: ${rights.missing.join(", ")}`);
    return;
  }
  const thread = ctx.msg.is_topic_message ? ctx.msg.message_thread_id : undefined;
  const kb = new InlineKeyboard();
  for (const c of await categories(true)) kb.text(categoryLabel(c, "uz"), `lk:${c.id}:${thread ?? 0}`).row();
  await ctx.reply("Bu guruhga qaysi bo'lim zakazlari tushsin?", { reply_markup: kb });
});

groups.callbackQuery(/^lk:(\d+):(\d+)$/, async (ctx) => {
  if (!(await isAdmin(BigInt(ctx.from.id)))) return ack(ctx, "Faqat bot admini", true);
  const cat = await getCategory(idArg(ctx));
  if (!cat) return ack(ctx);
  const threadId = Number(ctx.match[2]) || null;
  const chat = await ctx.api.getChat(ctx.chat.id);
  const username = "username" in chat ? chat.username : undefined;
  const title = ("title" in chat && chat.title) || cat.nameUz;

  let inviteLink: string;
  if (username) {
    inviteLink = `https://t.me/${username}`;
  } else {
    const link = await ctx.api.createChatInviteLink(ctx.chat.id, { creates_join_request: true, name: `sotuvchilar-${cat.slug}` });
    inviteLink = link.invite_link;
  }
  const members = await ctx.api.getChatMemberCount(ctx.chat.id).catch(() => 0);
  const data = { chatId: BigInt(ctx.chat.id), threadId, title, inviteLink, isPublic: Boolean(username), botIsAdmin: true, membersCount: members };
  await prisma.group.upsert({ where: { categoryId: cat.id }, create: { categoryId: cat.id, ...data }, update: data });
  invalidateCatalog();
  await ack(ctx, "✅ Ulandi");
  await ctx.editMessageText(
    `✅ «${escapeHtml(title)}» guruhi → ${escapeHtml(categoryLabel(cat, "uz"))} bo'limiga ulandi.\n\nShu bo'limdagi barcha zakazlar endi shu yerga tushadi.\nSotuvchilarni qo'shish havolasi: ${inviteLink}`,
    { parse_mode: "HTML", link_preview_options: { is_disabled: true } },
  );
});

// ───────────── 7-qadam: «📞 Mijoz bilan bog'lanish» ─────────────
// Tugma to'g'ridan-to'g'ri mijoz profilini ochadi (havola-tugma), bot hech kimga xabar yubormaydi.
// Eski xabarlardagi callback tugmalar (ow/ot/os/or) bosilsa — xabar yangi tugmaga almashtiriladi.

groups.callbackQuery(/^(?:ow|ot|os|or):(\d+)$/, async (ctx) => {
  const orderId = idArg(ctx);
  const o = await prisma.order.findUnique({ where: { id: orderId }, select: { status: true, groupChatId: true } });
  if (!o || o.groupChatId !== BigInt(ctx.chat.id)) return ack(ctx);
  await refreshGroupOrder(ctx.api, orderId);
  await ack(ctx, o.status === "cancelled" ? t(config.GROUP_LOCALE, "contact-closed") : t(config.GROUP_LOCALE, "contact-updated"), true);
});

// ───────────── Sotuvchilarning qo'shilish so'rovi ─────────────

groupHandlers.on("chat_join_request", async (ctx) => {
  const req = ctx.chatJoinRequest;
  const group = await prisma.group.findFirst({ where: { chatId: BigInt(req.chat.id) } });
  if (!group) return;

  const user = await prisma.user.findUnique({ where: { id: BigInt(req.from.id) } });
  const approved = !user?.isBanned;
  try {
    if (approved) await ctx.api.approveChatJoinRequest(req.chat.id, req.from.id);
    else await ctx.api.declineChatJoinRequest(req.chat.id, req.from.id);
  } catch (err) {
    logger.warn({ err }, "join request decision failed");
    return;
  }
  if (user) {
    await prisma.joinRequest.create({
      data: { userId: user.id, groupId: group.id, status: approved ? "approved" : "declined", decidedAt: new Date() },
    });
  }
  if (!approved) return;
  const lang = (user?.lang ?? config.GROUP_LOCALE) as Lang;
  const rules = await getSetting("group_rules");
  await ctx.api
    .sendMessage(req.user_chat_id, t(lang, "join-welcome", { title: escapeHtml(group.title), rules: escapeHtml(rules) }), {
      parse_mode: "HTML",
    })
    .catch(() => {});
});

// ───────────── Bot huquqi olinsa — admin ogohlantiriladi ─────────────

groupHandlers.on("my_chat_member", async (ctx) => {
  const upd = ctx.myChatMember;
  const chatId = BigInt(upd.chat.id);
  if (!(await prisma.group.count({ where: { chatId } }))) return;
  const ok = upd.new_chat_member.status === "administrator";
  await prisma.group.updateMany({ where: { chatId }, data: { botIsAdmin: ok } });
  invalidateCatalog();
  if (!ok) {
    const title = ("title" in upd.chat && upd.chat.title) || String(chatId);
    await notifyAdmins(
      ctx.api,
      `⚠️ Bot «${escapeHtml(title)}» guruhida endi admin emas (${upd.new_chat_member.status}). Shu bo'lim zakazlari to'xtadi — botni qayta admin qiling.`,
    );
  }
});

// ───────────── Spam filtri: havolalar va taqiqlangan so'zlar ─────────────

const adminCache = new Map<string, { admin: boolean; at: number }>();

async function isChatAdmin(ctx: Ctx, chatId: number, userId: number): Promise<boolean> {
  const key = `${chatId}:${userId}`;
  const hit = adminCache.get(key);
  if (hit && Date.now() - hit.at < 10 * 60_000) return hit.admin;
  const m = await ctx.api.getChatMember(chatId, userId).catch(() => null);
  const admin = m?.status === "administrator" || m?.status === "creator";
  adminCache.set(key, { admin, at: Date.now() });
  return admin;
}

groups.on(["message", "edited_message"], async (ctx, next) => {
  const msg = ctx.msg;
  if (!msg || !ctx.from || ctx.from.is_bot || msg.sender_chat) return next();
  const text = msg.text ?? msg.caption ?? "";
  if (!text) return next();
  const entities = [...(msg.entities ?? []), ...(msg.caption_entities ?? [])].map((e) => e.type);
  if (!(await prisma.group.count({ where: { chatId: BigInt(ctx.chat.id) } }))) return next();
  const bad = hasLink(text, entities) || Boolean(findBannedWord(text, await getSetting("banned_words")));
  if (!bad || (await isChatAdmin(ctx, ctx.chat.id, ctx.from.id))) return next();
  await ctx.api.deleteMessage(ctx.chat.id, msg.message_id).catch(() => {});
});
