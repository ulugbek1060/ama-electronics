import type { ChatMemberUpdated } from "grammy/types";
import { prisma } from "../db.ts";
import { isNasiyaChannel } from "./nasiya.ts";

/** Telegram holatidan: odam hozir kanal ichidami. */
export function isInside(m: ChatMemberUpdated["new_chat_member"]): boolean {
  if (m.status === "member" || m.status === "administrator" || m.status === "creator") return true;
  if (m.status === "restricted") return m.is_member;
  return false;
}

export type MemberEventKind = "join" | "leave" | "kick";

/**
 * Kanaldagi `chat_member` update'ini bazaga yozadi.
 * Faqat botga ulangan sotuvchilar kanallari kuzatiladi. Kirish/chiqish bo'lsa — hodisa turini qaytaradi.
 */
export async function recordChatMember(upd: ChatMemberUpdated): Promise<MemberEventKind | null> {
  const chatId = BigInt(upd.chat.id);
  if (!(await prisma.group.count({ where: { chatId } })) && !(await isNasiyaChannel(chatId))) return null;

  const u = upd.new_chat_member.user;
  if (u.is_bot) return null;
  const userId = BigInt(u.id);
  const fullName = [u.first_name, u.last_name].filter(Boolean).join(" ").slice(0, 128) || String(u.id);
  const username = u.username ?? null;
  const was = isInside(upd.old_chat_member);
  const now = isInside(upd.new_chat_member);
  const at = new Date(upd.date * 1000);

  let kind: MemberEventKind | null = null;
  if (!was && now) kind = "join";
  else if (was && !now) kind = upd.new_chat_member.status === "kicked" || upd.from.id !== u.id ? "kick" : "leave";

  const status = upd.new_chat_member.status;
  await prisma.channelMember.upsert({
    where: { chatId_userId: { chatId, userId } },
    create: { chatId, userId, username, fullName, status, isActive: now, joinedAt: now ? at : null, leftAt: now ? null : at },
    update: {
      username,
      fullName,
      status,
      isActive: now,
      ...(kind === "join" ? { joinedAt: at, leftAt: null } : {}),
      ...(kind === "leave" || kind === "kick" ? { leftAt: at } : {}),
    },
  });
  if (!kind) return null;

  const byOther = upd.from.id !== u.id;
  await prisma.channelEvent.create({
    data: {
      chatId,
      userId,
      username,
      fullName,
      kind,
      actorId: byOther ? BigInt(upd.from.id) : null,
      actorName: byOther ? [upd.from.first_name, upd.from.last_name].filter(Boolean).join(" ").slice(0, 128) : null,
      inviteLink: upd.invite_link ? upd.invite_link.name || upd.invite_link.invite_link : upd.via_join_request ? "qo'shilish so'rovi" : null,
      createdAt: at,
    },
  });
  await prisma.group.updateMany({
    where: { chatId },
    data: { membersCount: kind === "join" ? { increment: 1 } : { decrement: 1 } },
  });
  return kind;
}
