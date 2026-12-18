import { Composer, InlineKeyboard, type Api } from "grammy";
import { config } from "../config.ts";
import type { Ctx } from "../context.ts";
import { prisma } from "../db.ts";
import type { Category } from "../generated/prisma/client.ts";
import { t, type Lang } from "../i18n.ts";
import { escapeHtml } from "../lib/text.ts";
import { ack, idArg } from "../lib/ui.ts";
import { logger } from "../logger.ts";
import { categories, categoryLabel, getCategory, invalidateCatalog } from "../services/catalog.ts";
import { refreshGroupOrder } from "../services/orders.ts";
import { recordChatMember } from "../services/members.ts";
import { companyByChannel, setChannelBotAdmin, setCompanyChannel } from "../services/nasiya.ts";
import type { NasiyaCompany } from "../generated/prisma/client.ts";
import { getSetting } from "../services/settings.ts";
import { setTradeinBotAdmin, setTradeinChannel, tradeinChannel } from "../services/tradein.ts";
import { isAdmin, notifyAdmins } from "../services/users.ts";

/*
 * Sotuvchilar KANALI: har bir bo'lim zakazlari o'ziga ulangan kanalga post bo'lib tushadi.
 * (Bazadagi jadval nomi tarixiy sababga ko'ra «groups» bo'lib qolgan.)
 */
export const groupHandlers = new Composer<Ctx>();
const channels = groupHandlers.chatType("channel");

/** Bot kanalda kerakli huquqlarga egami: post yozish, tahrirlash, taklif havolasi. */
export async function checkGroupRights(ctx: Ctx, chatId: bigint): Promise<{ ok: boolean; missing: string[] }> {
  const me = await ctx.api.getChatMember(Number(chatId), ctx.me.id);
  if (me.status !== "administrator") return { ok: false, missing: ["administrator"] };
  const missing: string[] = [];
  if (me.can_post_messages === undefined) {
    // eski ulangan guruh (kanal emas)
    if (!me.can_delete_messages) missing.push("xabar o'chirish");
    if (!me.can_invite_users) missing.push("taklif havolasi");
  } else {
    if (!me.can_post_messages) missing.push("post joylash");
    if (!me.can_edit_messages) missing.push("postlarni tahrirlash");
    if (!me.can_invite_users) missing.push("taklif havolasi");
  }
  return { ok: missing.length === 0, missing };
}

/** Bo'limlar + nasiya kompaniyalari (har birining arizalari o'z kanaliga tushadi) + Trade In arizalari. */
function categoryKeyboard(
  cats: Category[],
  companies: NasiyaCompany[],
  data: (c: Category) => string,
  nasiyaData: (n: NasiyaCompany) => string,
  tradeinData: string,
): InlineKeyboard {
  const kb = new InlineKeyboard();
  for (const c of cats) kb.text(categoryLabel(c, "uz"), data(c)).row();
  for (const n of companies) kb.text(`💳 Nasiya: ${n.name}`, nasiyaData(n)).row();
  kb.text("🔄 Trade In arizalari", tradeinData).row();
  return kb;
}

const nasiyaCompanies = () => prisma.nasiyaCompany.findMany({ orderBy: [{ sortOrder: "asc" }, { id: "asc" }] });

const NO_COMPANY_HINT = "\n\n💳 Nasiya kompaniyasi kanali bo'lsa — avval panelda (Nasiya → Kompaniyalar) kompaniyani qo'shing, keyin qayta ulang.";

/** Kanal uchun sotuvchilar qo'shiladigan havola: ochiq kanal — t.me/username, yopiq — so'rov bilan kiriladigan havola. */
async function channelInvite(api: Api, chatId: number, name: string): Promise<{ title: string; inviteLink: string; isPublic: boolean }> {
  const chat = await api.getChat(chatId);
  const username = "username" in chat ? chat.username : undefined;
  const title = ("title" in chat && chat.title) || String(chatId);
  if (username) return { title, inviteLink: `https://t.me/${username}`, isPublic: true };
  const link = await api.createChatInviteLink(chatId, { creates_join_request: true, name });
  return { title, inviteLink: link.invite_link, isPublic: false };
}

/** Kanalni nasiya kompaniyasiga ulaydi. Tayyor xabar matnini qaytaradi (kompaniya topilmasa — null). */
async function linkNasiyaChannel(api: Api, chatId: number, companyId: number): Promise<string | null> {
  const company = await prisma.nasiyaCompany.findUnique({ where: { id: companyId } });
  if (!company) return null;
  const { title, inviteLink } = await channelInvite(api, chatId, `nasiya-${company.id}`);
  const { prevTitle, movedFrom } = await setCompanyChannel(company.id, { chatId: BigInt(chatId), title, link: inviteLink });
  const notes = [
    prevTitle ? `(«${escapeHtml(company.name)}» ning avvalgi kanali «${escapeHtml(prevTitle)}» uzildi.)` : "",
    movedFrom ? `(Bu kanal avval «${escapeHtml(movedFrom)}» ga ulangan edi — u yerdan uzildi.)` : "",
  ].filter(Boolean);
  return `✅ «${escapeHtml(title)}» kanali → 💳 Nasiya: «${escapeHtml(company.name)}» uchun ulandi.${notes.length ? `\n${notes.join("\n")}` : ""}\n\nMijozlar shu kompaniyani tanlab bergan nasiya zakazlari endi shu kanalga post bo'lib tushadi. Kompaniyada muddat/foizlar kiritilganini va nasiya panelda yoqilganini tekshiring.\nXodimlarni qo'shish havolasi: ${inviteLink}`;
}

/** Kanalni Trade In arizalari uchun ulaydi. Tayyor xabar matnini qaytaradi. */
async function linkTradeinChannel(api: Api, chatId: number): Promise<string> {
  const { title, inviteLink } = await channelInvite(api, chatId, "tradein");
  const prev = await setTradeinChannel({ chatId: BigInt(chatId), title, link: inviteLink });
  const note = prev ? `\n(Avvalgi Trade In kanali «${escapeHtml(prev)}» uzildi.)` : "";
  return `✅ «${escapeHtml(title)}» kanali → 🔄 Trade In arizalari uchun ulandi.${note}\n\nMijozlarning Trade In (narxlash) arizalari endi shu kanalga tushadi. Panelda (Trade In) bo'lim yoqilganini tekshiring.\nXodimlarni qo'shish havolasi: ${inviteLink}`;
}

/** Kanalni bo'limga ulaydi va bazaga yozadi. Tayyor xabar matnini qaytaradi. */
async function linkChannel(api: Api, chatId: number, cat: Category): Promise<string> {
  const { title, inviteLink, isPublic } = await channelInvite(api, chatId, `sotuvchilar-${cat.slug}`);
  const members = await api.getChatMemberCount(chatId).catch(() => 0);
  const data = { chatId: BigInt(chatId), threadId: null, title, inviteLink, isPublic, botIsAdmin: true, membersCount: members };
  await prisma.group.upsert({ where: { categoryId: cat.id }, create: { categoryId: cat.id, ...data }, update: data });
  invalidateCatalog();
  return `✅ «${escapeHtml(title)}» kanali → ${escapeHtml(categoryLabel(cat, "uz"))} bo'limiga ulandi.\n\nShu bo'limdagi barcha zakazlar endi shu kanalga post bo'lib tushadi.\nSotuvchilarni qo'shish havolasi: ${inviteLink}`;
}

const rightsHint = (missing: string[]) =>
  `⚠️ Botni kanal administratori qiling. Yetishmayotgan huquqlar: ${missing.join(", ")}`;

// ───────────── 1-usul: kanalda /link ─────────────

channels.command("link", async (ctx) => {
  const rights = await checkGroupRights(ctx, BigInt(ctx.chat.id));
  if (!rights.ok) {
    await ctx.reply(rightsHint(rights.missing)).catch(() => {});
    return;
  }
  const companies = await nasiyaCompanies();
  const kb = categoryKeyboard(await categories(true), companies, (c) => `lk:${c.id}:0`, (n) => `lkn:${n.id}`, "lkt");
  await ctx.reply(`Bu kanalga qaysi bo'lim zakazlari tushsin? (faqat bot admini tanlay oladi)${companies.length ? "" : NO_COMPANY_HINT}`, { reply_markup: kb });
  await ctx.deleteMessage().catch(() => {});
});

channels.callbackQuery(/^lk:(\d+):(\d+)$/, async (ctx) => {
  if (!(await isAdmin(BigInt(ctx.from.id)))) return ack(ctx, "Faqat bot admini", true);
  const cat = await getCategory(idArg(ctx));
  if (!cat) return ack(ctx);
  const text = await linkChannel(ctx.api, ctx.chat.id, cat);
  await ack(ctx, "✅ Ulandi");
  // Kanal obunachilari bu xizmat xabarini ko'rmasin: o'chiriladi, natija adminga shaxsiyda
  await ctx.deleteMessage().catch(() => {});
  await ctx.api.sendMessage(ctx.from.id, text, { parse_mode: "HTML", link_preview_options: { is_disabled: true } }).catch(() => {});
});

channels.callbackQuery(/^lkn(?::(\d+))?$/, async (ctx) => {
  if (!(await isAdmin(BigInt(ctx.from.id)))) return ack(ctx, "Faqat bot admini", true);
  const text = ctx.match[1] ? await linkNasiyaChannel(ctx.api, ctx.chat.id, Number(ctx.match[1])) : null;
  if (!text) return ack(ctx, "Kompaniya topilmadi — kanalda /link ni qayta yuboring", true);
  await ack(ctx, "✅ Ulandi");
  await ctx.deleteMessage().catch(() => {});
  await ctx.api.sendMessage(ctx.from.id, text, { parse_mode: "HTML", link_preview_options: { is_disabled: true } }).catch(() => {});
});

channels.callbackQuery("lkt", async (ctx) => {
  if (!(await isAdmin(BigInt(ctx.from.id)))) return ack(ctx, "Faqat bot admini", true);
  const text = await linkTradeinChannel(ctx.api, ctx.chat.id);
  await ack(ctx, "✅ Ulandi");
  await ctx.deleteMessage().catch(() => {});
  await ctx.api.sendMessage(ctx.from.id, text, { parse_mode: "HTML", link_preview_options: { is_disabled: true } }).catch(() => {});
});

// ───────────── 2-usul: botni kanalga admin qilganda — adminga shaxsiy xabar ─────────────

groupHandlers.chatType("private").callbackQuery(/^lc:(\d+):(-?\d+)$/, async (ctx) => {
  if (!ctx.isAdmin) return ack(ctx, "Faqat bot admini", true);
  const cat = await getCategory(idArg(ctx));
  if (!cat) return ack(ctx);
  const chatId = Number(ctx.match[2]);
  try {
    const rights = await checkGroupRights(ctx, BigInt(chatId));
    if (!rights.ok) return ack(ctx, rightsHint(rights.missing), true);
    const text = await linkChannel(ctx.api, chatId, cat);
    await ack(ctx, "✅ Ulandi");
    await ctx.editMessageText(text, { parse_mode: "HTML", link_preview_options: { is_disabled: true } });
  } catch (err) {
    logger.warn({ err, chatId }, "link channel failed");
    await ack(ctx, "⚠️ Bot kanalga kira olmayapti — admin qilinganini tekshiring", true);
  }
});

groupHandlers.chatType("private").callbackQuery(/^lcn:(?:(\d+):)?(-?\d+)$/, async (ctx) => {
  if (!ctx.isAdmin) return ack(ctx, "Faqat bot admini", true);
  const chatId = Number(ctx.match[2]);
  // eski xabar (kompaniyasiz «💳 Nasiya zakazlari» tugmasi)
  if (!ctx.match[1]) return ack(ctx, "Bu tugma eskirgan — kanalda /link yuboring va nasiya kompaniyasini tanlang", true);
  try {
    const rights = await checkGroupRights(ctx, BigInt(chatId));
    if (!rights.ok) return ack(ctx, rightsHint(rights.missing), true);
    const text = await linkNasiyaChannel(ctx.api, chatId, Number(ctx.match[1]));
    if (!text) return ack(ctx, "Kompaniya topilmadi — u panelda o'chirilgan bo'lishi mumkin", true);
    await ack(ctx, "✅ Ulandi");
    await ctx.editMessageText(text, { parse_mode: "HTML", link_preview_options: { is_disabled: true } });
  } catch (err) {
    logger.warn({ err, chatId }, "link nasiya channel failed");
    await ack(ctx, "⚠️ Bot kanalga kira olmayapti — admin qilinganini tekshiring", true);
  }
});

groupHandlers.chatType("private").callbackQuery(/^lct:(-?\d+)$/, async (ctx) => {
  if (!ctx.isAdmin) return ack(ctx, "Faqat bot admini", true);
  const chatId = Number(ctx.match[1]);
  try {
    const rights = await checkGroupRights(ctx, BigInt(chatId));
    if (!rights.ok) return ack(ctx, rightsHint(rights.missing), true);
    const text = await linkTradeinChannel(ctx.api, chatId);
    await ack(ctx, "✅ Ulandi");
    await ctx.editMessageText(text, { parse_mode: "HTML", link_preview_options: { is_disabled: true } });
  } catch (err) {
    logger.warn({ err, chatId }, "link tradein channel failed");
    await ack(ctx, "⚠️ Bot kanalga kira olmayapti — admin qilinganini tekshiring", true);
  }
});

// ───────────── Eski xabarlardagi callback tugmalar (ow/ot/os/or) ─────────────
// Bosilsa — xabar yangi «📞 Mijoz bilan bog'lanish» havola-tugmasiga almashtiriladi.

groupHandlers.callbackQuery(/^(?:ow|ot|os|or):(\d+)$/, async (ctx) => {
  const orderId = idArg(ctx);
  const o = await prisma.order.findUnique({ where: { id: orderId }, select: { status: true, groupChatId: true } });
  if (!o || !ctx.chat || o.groupChatId !== BigInt(ctx.chat.id)) return ack(ctx);
  await refreshGroupOrder(ctx.api, orderId);
  await ack(ctx, o.status === "cancelled" ? t(config.GROUP_LOCALE, "contact-closed") : t(config.GROUP_LOCALE, "contact-updated"), true);
});

// ───────────── Sotuvchilarning kanalga qo'shilish so'rovi ─────────────

groupHandlers.on("chat_join_request", async (ctx) => {
  const req = ctx.chatJoinRequest;
  const group = await prisma.group.findFirst({ where: { chatId: BigInt(req.chat.id) } });
  const nasiya = group ? null : await companyByChannel(BigInt(req.chat.id));
  const ti = group || nasiya ? null : await tradeinChannel();
  const tradein = ti && ti.chatId === BigInt(req.chat.id) ? ti : null;
  if (!group && !nasiya && !tradein) return;
  const title = group?.title ?? (nasiya ? nasiya.channelTitle || nasiya.name : tradein!.title || "Trade In");

  const user = await prisma.user.findUnique({ where: { id: BigInt(req.from.id) } });
  const approved = !user?.isBanned;
  try {
    if (approved) await ctx.api.approveChatJoinRequest(req.chat.id, req.from.id);
    else await ctx.api.declineChatJoinRequest(req.chat.id, req.from.id);
  } catch (err) {
    logger.warn({ err }, "join request decision failed");
    return;
  }
  if (user && group) {
    await prisma.joinRequest.create({
      data: { userId: user.id, groupId: group.id, status: approved ? "approved" : "declined", decidedAt: new Date() },
    });
  }
  if (!approved) return;
  const lang = (user?.lang ?? config.GROUP_LOCALE) as Lang;
  const rules = await getSetting("group_rules");
  await ctx.api
    .sendMessage(req.user_chat_id, t(lang, "join-welcome", { title: escapeHtml(title), rules: escapeHtml(rules) }), {
      parse_mode: "HTML",
    })
    .catch(() => {});
});

// ───────────── Kanalga kim qo'shildi / kim chiqib ketdi (panelda ko'rinadi) ─────────────
// Telegram bu update'ni faqat bot admin bo'lgan kanallardan va allowed_updates da "chat_member" bo'lsa yuboradi.

groupHandlers.on("chat_member", async (ctx) => {
  const kind = await recordChatMember(ctx.chatMember);
  if (kind) logger.info({ chat: ctx.chatMember.chat.id, user: ctx.chatMember.new_chat_member.user.id, kind }, "channel member");
});

// ───────────── Bot kanalga qo'shildi / huquqi olindi ─────────────

groupHandlers.on("my_chat_member", async (ctx) => {
  const upd = ctx.myChatMember;
  // Shaxsiy chat: foydalanuvchi botni blokladi / blokdan chiqardi — ommaviy xabarlar uchun belgilab qo'yamiz
  if (upd.chat.type === "private") {
    const blocked = upd.new_chat_member.status === "kicked";
    await prisma.user.updateMany({ where: { id: BigInt(upd.chat.id) }, data: { botBlocked: blocked } });
    return;
  }
  const chatId = BigInt(upd.chat.id);
  const ok = upd.new_chat_member.status === "administrator";
  const title = ("title" in upd.chat && upd.chat.title) || String(chatId);
  const linked = await prisma.group.count({ where: { chatId } });

  // Trade In kanali: bot huquqi olinsa — «🔄 Trade In» mijozlarga ko'rsatilmaydi
  const isTradein = await setTradeinBotAdmin(chatId, ok);
  if (isTradein && !ok) {
    await notifyAdmins(
      ctx.api,
      `⚠️ Bot «${escapeHtml(title)}» (Trade In kanali)da endi admin emas (${upd.new_chat_member.status}). «🔄 Trade In» mijozlarga ko'rsatilmaydi — botni qayta admin qiling.`,
    );
  }

  // Nasiya kompaniyasi kanali: bot huquqi olinsa — shu kompaniya mijozlarga ko'rsatilmaydi
  const companies = await setChannelBotAdmin(chatId, ok);
  if (companies.length) {
    if (!ok) {
      await notifyAdmins(
        ctx.api,
        `⚠️ Bot «${escapeHtml(title)}» (nasiya kanali: ${companies.map((n) => escapeHtml(n)).join(", ")})da endi admin emas (${upd.new_chat_member.status}). Bu kompaniya mijozlarga ko'rsatilmaydi — botni qayta admin qiling.`,
      );
    }
    if (!linked) return;
  }
  if (isTradein && !linked) return;

  if (linked) {
    await prisma.group.updateMany({ where: { chatId }, data: { botIsAdmin: ok } });
    invalidateCatalog();
    if (!ok) {
      await notifyAdmins(
        ctx.api,
        `⚠️ Bot «${escapeHtml(title)}» kanalida endi admin emas (${upd.new_chat_member.status}). Shu bo'lim zakazlari to'xtadi — botni qayta admin qiling.`,
      );
    }
    return;
  }

  // Yangi kanal: botni admin qilgan odam bot admini bo'lsa — unga bo'lim tanlash tugmalari
  if (upd.chat.type !== "channel" || !ok || upd.old_chat_member.status === "administrator") return;
  if (!(await isAdmin(BigInt(upd.from.id)))) return;
  const nasiyaList = await nasiyaCompanies();
  const kb = categoryKeyboard(await categories(true), nasiyaList, (c) => `lc:${c.id}:${chatId}`, (n) => `lcn:${n.id}:${chatId}`, `lct:${chatId}`);
  await ctx.api
    .sendMessage(upd.from.id, `📢 Bot «${escapeHtml(title)}» kanaliga admin qilindi.\n\nBu kanalga qaysi bo'lim zakazlari tushsin?${nasiyaList.length ? "" : NO_COMPANY_HINT}`, {
      parse_mode: "HTML",
      reply_markup: kb,
    })
    .catch((err) => logger.warn({ err }, "channel link prompt failed"));
});
