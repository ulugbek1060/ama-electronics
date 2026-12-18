import { Composer, InlineKeyboard } from "grammy";
import type { Ctx } from "../../context.ts";
import { prisma } from "../../db.ts";
import { escapeHtml } from "../../lib/text.ts";
import { ack, idArg, render } from "../../lib/ui.ts";
import { logger } from "../../logger.ts";
import { categories, categoryLabel, getCategory, invalidateCatalog } from "../../services/catalog.ts";
import { startOfTashkentDay } from "../../services/orders.ts";
import { getSetting, setSetting, SETTING_KEYS, type SettingKey } from "../../services/settings.ts";
import { addAdmin, findUsers, removeAdmin, setBanned } from "../../services/users.ts";
import { checkGroupRights } from "../group.ts";

// Admin panel. Matnlar faqat o'zbek (lotin) tilida — bu ichki vosita.

export const adminHandlers = new Composer<Ctx>();
const adm = adminHandlers.chatType("private").filter((ctx) => ctx.isAdmin);

type PendingInput =
  | { kind: "cat_add" }
  | { kind: "cat_rename"; id: number }
  | { kind: "setting"; key: SettingKey }
  | { kind: "user_search" };

/** Admin matn kiritishini kutish (qisqa muddatli, xotirada). */
const inputs = new Map<string, PendingInput>();

const SETTING_LABELS: Record<SettingKey, string> = {
  daily_limit: "Kunlik zakaz limiti (1 mijoz)",
  banned_words: "Taqiqlangan so'zlar (vergul bilan, o'chirish uchun «-»)",
  support_text: "☎️ Aloqa tugmasi matni (masalan telefon yoki @username; o'chirish uchun «-»)",
  group_rules: "Sotuvchilar kanali qoidalari",
};

const back = (data = "a") => new InlineKeyboard().text("⬅️ Orqaga", data);
const STATUS: Record<string, string> = { new: "⏳ kutilmoqda", taken: "🤝 qabul qilingan", sold: "🎉 sotildi", cancelled: "❌ bekor" };

// ───────────── Bosh sahifa ─────────────

async function showHome(ctx: Ctx): Promise<void> {
  const waiting = await prisma.order.count({ where: { status: "new" } });
  const kb = new InlineKeyboard()
    .text(`📦 Zakazlar (${waiting} kutilmoqda)`, "a:o")
    .row()
    .text("🗂 Bo'limlar", "a:cats")
    .text("📢 Kanallar", "a:grps")
    .row()
    .text("🔎 Foydalanuvchilar", "a:u")
    .text("⚙️ Sozlamalar", "a:set")
    .row()
    .text("📊 Statistika", "a:st")
    .row();
  await render(ctx, "🛠 <b>Admin panel</b>", kb);
}

adm.command("admin", async (ctx) => {
  inputs.delete(ctx.dbUser.id.toString());
  await showHome(ctx);
});
adm.callbackQuery("a", async (ctx) => {
  await ack(ctx);
  inputs.delete(ctx.dbUser.id.toString());
  await showHome(ctx);
});

// ───────────── Zakazlar ─────────────

adm.callbackQuery("a:o", async (ctx) => {
  await ack(ctx);
  const orders = await prisma.order.findMany({
    orderBy: { id: "desc" },
    take: 15,
    include: { user: true, seller: true, category: true },
  });
  const lines = ["📦 <b>Oxirgi zakazlar</b>", ""];
  for (const o of orders) {
    const time = o.createdAt.toLocaleString("ru-RU", { timeZone: "Asia/Tashkent", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
    lines.push(
      `<b>#${o.id}</b> ${o.category.emoji} ${escapeHtml(o.product)}`,
      `    ${STATUS[o.status]}${o.seller ? ` · ${escapeHtml(o.seller.fullName)}` : ""} · ${time} · ${o.phone}${o.source ? ` · ${o.source}` : ""}`,
    );
  }
  if (!orders.length) lines.push("Hali zakaz yo'q.");
  await render(ctx, lines.join("\n"), back());
});

// ───────────── Bo'limlar ─────────────

async function showCategories(ctx: Ctx): Promise<void> {
  const kb = new InlineKeyboard();
  for (const c of await categories(true)) kb.text(`${c.isActive ? "" : "🙈 "}${categoryLabel(c, "uz")}`, `a:c:${c.id}`).row();
  kb.text("➕ Bo'lim qo'shish", "a:ca").row().text("⬅️ Orqaga", "a");
  await render(ctx, "🗂 <b>Bo'limlar</b>\n\nTahrirlash uchun tanlang. 🙈 — mijozlarga ko'rinmaydi.", kb);
}

async function showCategory(ctx: Ctx, id: number): Promise<void> {
  const c = await getCategory(id);
  if (!c) return showCategories(ctx);
  const text = [
    `🗂 <b>${escapeHtml(categoryLabel(c, "uz"))}</b>  <code>${c.slug}</code>`,
    `UZ: ${escapeHtml(c.nameUz)}\nЎЗ: ${escapeHtml(c.nameUzCyrl)}\nRU: ${escapeHtml(c.nameRu)}`,
    `To'g'ridan-to'g'ri havola (Instagram uchun):\n<code>https://t.me/${ctx.me.username ?? ""}?start=ig_cat_${c.slug}</code>`,
  ].join("\n\n");
  const kb = new InlineKeyboard()
    .text(c.isActive ? "🙈 Yashirish" : "👁 Ko'rsatish", `a:ct:${c.id}`)
    .text("⬆️ Yuqoriga", `a:cu:${c.id}`)
    .row()
    .text("✏️ Nomini o'zgartirish", `a:cr:${c.id}`)
    .row()
    .text("⬅️ Orqaga", "a:cats");
  await render(ctx, text, kb);
}

adm.callbackQuery("a:cats", async (ctx) => {
  await ack(ctx);
  await showCategories(ctx);
});
adm.callbackQuery(/^a:c:(\d+)$/, async (ctx) => {
  await ack(ctx);
  await showCategory(ctx, idArg(ctx));
});

adm.callbackQuery(/^a:ct:(\d+)$/, async (ctx) => {
  const c = await getCategory(idArg(ctx));
  if (!c) return ack(ctx);
  await prisma.category.update({ where: { id: c.id }, data: { isActive: !c.isActive } });
  invalidateCatalog();
  await ack(ctx, "Saqlandi");
  await showCategory(ctx, c.id);
});

adm.callbackQuery(/^a:cu:(\d+)$/, async (ctx) => {
  const id = idArg(ctx);
  const list = await categories(true);
  const i = list.findIndex((s) => s.id === id);
  if (i > 0) {
    const order = list.map((s) => s.id);
    [order[i - 1], order[i]] = [order[i], order[i - 1]];
    await prisma.$transaction(order.map((cid, idx) => prisma.category.update({ where: { id: cid }, data: { sortOrder: (idx + 1) * 10 } })));
    invalidateCatalog();
  }
  await ack(ctx, "Saqlandi");
  await showCategory(ctx, id);
});

adm.callbackQuery("a:ca", async (ctx) => {
  await ack(ctx);
  inputs.set(ctx.dbUser.id.toString(), { kind: "cat_add" });
  await render(
    ctx,
    "➕ Yangi bo'lim. Bitta xabarda yuboring:\n\n<code>slug | emoji | Nomi | Номи | Название</code>\n\nMasalan:\n<code>televizor | 📺 | Televizorlar | Телевизорлар | Телевизоры</code>\n\nKeyin shu bo'lim uchun kanal oching va botni unga admin qiling.",
    back("a:cats"),
  );
});

adm.callbackQuery(/^a:cr:(\d+)$/, async (ctx) => {
  await ack(ctx);
  const id = idArg(ctx);
  inputs.set(ctx.dbUser.id.toString(), { kind: "cat_rename", id });
  await render(ctx, "✏️ Yangi nom va emoji:\n\n<code>emoji | Nomi | Номи | Название</code>", back(`a:c:${id}`));
});

// ───────────── Kanallar ─────────────

async function showGroups(ctx: Ctx): Promise<void> {
  const groups = await prisma.group.findMany();
  const lines = ["📢 <b>Sotuvchilar kanallari</b>", ""];
  const kb = new InlineKeyboard();
  for (const c of await categories(true)) {
    const g = groups.find((x) => x.categoryId === c.id);
    if (g) {
      lines.push(`${categoryLabel(c, "uz")} — ${g.botIsAdmin ? "✅" : "⚠️ bot admin emas"} ${escapeHtml(g.title)} (${g.membersCount})`);
      kb.text(`${c.emoji} ${g.title}`, `a:g:${g.id}`).row();
    } else {
      lines.push(`${categoryLabel(c, "uz")} — ❌ kanal ulanmagan`);
    }
  }
  lines.push(
    "",
    "<b>Kanal ulash:</b> botni kanalga administrator qiling (post joylash, tahrirlash, taklif havolasi) — bot sizga shaxsiy xabarda bo'lim tanlashni yuboradi. Yoki kanalda /link yozing.",
  );
  kb.text("⬅️ Orqaga", "a");
  await render(ctx, lines.join("\n"), kb);
}

adm.callbackQuery("a:grps", async (ctx) => {
  await ack(ctx);
  await showGroups(ctx);
});

async function showGroup(ctx: Ctx, id: number): Promise<void> {
  const g = await prisma.group.findUnique({ where: { id }, include: { category: true } });
  if (!g) return showGroups(ctx);
  const text = [
    `📢 <b>${escapeHtml(g.title)}</b>`,
    `Bo'lim: ${categoryLabel(g.category, "uz")}`,
    `Bot admin: ${g.botIsAdmin ? "✅" : "⚠️ yo'q"} · Obunachilar: ${g.membersCount}`,
    `Sotuvchilar uchun havola: ${g.inviteLink ?? "—"}`,
  ].join("\n");
  const kb = new InlineKeyboard()
    .text("🔄 Tekshirish", `a:gr:${g.id}`)
    .text("🔗 Havolani yangilash", `a:gl:${g.id}`)
    .row()
    .text("✂️ Uzish", `a:gu:${g.id}`)
    .row()
    .text("⬅️ Orqaga", "a:grps");
  await render(ctx, text, kb);
}

adm.callbackQuery(/^a:g:(\d+)$/, async (ctx) => {
  await ack(ctx);
  await showGroup(ctx, idArg(ctx));
});

adm.callbackQuery(/^a:gr:(\d+)$/, async (ctx) => {
  const g = await prisma.group.findUnique({ where: { id: idArg(ctx) } });
  if (!g) return ack(ctx);
  try {
    const rights = await checkGroupRights(ctx, g.chatId);
    const members = await ctx.api.getChatMemberCount(Number(g.chatId));
    await prisma.group.update({ where: { id: g.id }, data: { botIsAdmin: rights.missing[0] !== "administrator", membersCount: members } });
    await ack(ctx, rights.ok ? "✅ Hammasi joyida" : `⚠️ Yetishmayotgan huquqlar: ${rights.missing.join(", ")}`, !rights.ok);
  } catch (err) {
    await prisma.group.update({ where: { id: g.id }, data: { botIsAdmin: false } });
    await ack(ctx, "⚠️ Bot kanalga kira olmayapti", true);
    logger.warn({ err }, "group check failed");
  }
  await showGroup(ctx, g.id);
});

adm.callbackQuery(/^a:gl:(\d+)$/, async (ctx) => {
  const g = await prisma.group.findUnique({ where: { id: idArg(ctx) }, include: { category: true } });
  if (!g) return ack(ctx);
  if (g.isPublic) return ack(ctx, "Ochiq kanal — havola o'zgarmaydi", true);
  try {
    if (g.inviteLink) await ctx.api.revokeChatInviteLink(Number(g.chatId), g.inviteLink).catch(() => {});
    const link = await ctx.api.createChatInviteLink(Number(g.chatId), { creates_join_request: true, name: `sotuvchilar-${g.category.slug}` });
    await prisma.group.update({ where: { id: g.id }, data: { inviteLink: link.invite_link } });
    await ack(ctx, "🔗 Yangi havola yaratildi");
  } catch {
    await ack(ctx, "Havola yaratib bo'lmadi — bot huquqlarini tekshiring", true);
  }
  await showGroup(ctx, g.id);
});

adm.callbackQuery(/^a:gu:(\d+)$/, async (ctx) => {
  await prisma.group.delete({ where: { id: idArg(ctx) } }).catch(() => {});
  invalidateCatalog();
  await ack(ctx, "✂️ Kanal uzildi");
  await showGroups(ctx);
});

// ───────────── Foydalanuvchilar ─────────────

adm.callbackQuery("a:u", async (ctx) => {
  await ack(ctx);
  inputs.set(ctx.dbUser.id.toString(), { kind: "user_search" });
  await render(ctx, "🔎 Telegram ID, @username yoki telefon raqamini yuboring:", back());
});

async function userCard(userId: bigint): Promise<{ text: string; kb: InlineKeyboard } | null> {
  const u = await prisma.user.findUnique({ where: { id: userId } });
  if (!u) return null;
  const [orders, taken] = await Promise.all([
    prisma.order.count({ where: { userId } }),
    prisma.order.count({ where: { sellerId: userId } }),
  ]);
  const text = [
    `👤 <b>${escapeHtml(u.fullName)}</b>${u.username ? ` @${u.username}` : ""}`,
    `ID: <code>${u.id}</code> · Telefon: ${u.phone ?? "—"}`,
    `Manba: ${u.source ?? "—"} · Ro'yxatdan: ${u.createdAt.toLocaleDateString("ru-RU", { timeZone: "Asia/Tashkent" })}`,
    `Zakazlari: ${orders} · Sotuvchi sifatida qabul qilgan: ${taken}`,
    `Holat: ${u.isBanned ? "🚫 bloklangan" : "✅ faol"}`,
  ].join("\n");
  const kb = new InlineKeyboard()
    .text(u.isBanned ? "✅ Blokdan chiqarish" : "🚫 Bloklash (barcha kanallardan)", `${u.isBanned ? "a:uu" : "a:ub"}:${u.id}`)
    .row()
    .text("⬅️ Orqaga", "a");
  return { text, kb };
}

adm.callbackQuery(/^a:(ub|uu):(\d+)$/, async (ctx) => {
  const userId = BigInt(ctx.match[2]);
  const ban = ctx.match[1] === "ub";
  await setBanned(ctx.api, userId, ban);
  await ack(ctx, ban ? "🚫 Bloklandi" : "✅ Blokdan chiqarildi");
  const card = await userCard(userId);
  if (card) await render(ctx, card.text, card.kb);
});

// ───────────── Sozlamalar ─────────────

async function showSettings(ctx: Ctx): Promise<void> {
  const lines = ["⚙️ <b>Sozlamalar</b>", ""];
  const kb = new InlineKeyboard();
  for (const key of SETTING_KEYS) {
    lines.push(`<b>${SETTING_LABELS[key]}</b>\n${escapeHtml((await getSetting(key)) || "—")}`, "");
    kb.text(`✏️ ${SETTING_LABELS[key].split(" (")[0]}`, `a:s:${key}`).row();
  }
  kb.text("⬅️ Orqaga", "a");
  await render(ctx, lines.join("\n"), kb);
}

adm.callbackQuery("a:set", async (ctx) => {
  await ack(ctx);
  await showSettings(ctx);
});

adm.callbackQuery(/^a:s:(\w+)$/, async (ctx) => {
  const key = ctx.match[1] as SettingKey;
  if (!SETTING_KEYS.includes(key)) return ack(ctx);
  await ack(ctx);
  inputs.set(ctx.dbUser.id.toString(), { kind: "setting", key });
  await render(ctx, `✏️ <b>${SETTING_LABELS[key]}</b> — yangi qiymatni yuboring.\n\nHozirgi: ${escapeHtml((await getSetting(key)) || "—")}`, back("a:set"));
});

// ───────────── Statistika ─────────────

adm.callbackQuery("a:st", async (ctx) => {
  await ack(ctx);
  const today = startOfTashkentDay();
  const periods: Array<[string, Date]> = [
    ["Bugun", today],
    ["7 kun", new Date(today.getTime() - 6 * 864e5)],
    ["30 kun", new Date(today.getTime() - 29 * 864e5)],
  ];
  const lines = ["📊 <b>Statistika</b>", ""];
  const counts = await Promise.all(
    periods.map(([, from]) => {
      const created = { createdAt: { gte: from } };
      return Promise.all([
        prisma.user.count({ where: { ...created, orders: { some: {} } } }),
        prisma.order.count({ where: { ...created, status: { not: "cancelled" } } }),
        prisma.order.count({ where: { ...created, status: { in: ["taken", "sold"] } } }),
        prisma.order.count({ where: { ...created, status: "sold" } }),
      ]);
    }),
  );
  for (const [i, [label]] of periods.entries()) {
    const [users, orders, taken, sold] = counts[i];
    const pct = orders ? Math.round((taken / orders) * 100) : 0;
    lines.push(`<b>${label}:</b> 👤 ${users} yangi mijoz · 📦 ${orders} zakaz · 🤝 ${taken} qabul qilingan (${pct}%) · 🎉 ${sold} sotildi`);
  }

  const from = periods[2][1];
  lines.push("", "<b>Bo'limlar bo'yicha (30 kun):</b>");
  const byCat = await prisma.order.groupBy({ by: ["categoryId"], where: { createdAt: { gte: from } }, _count: true });
  for (const c of await categories(true)) {
    lines.push(`${categoryLabel(c, "uz")}: ${byCat.find((x) => x.categoryId === c.id)?._count ?? 0}`);
  }
  lines.push("", "<b>Mijozlar qayerdan kelgan (30 kun):</b>");
  const bySource = await prisma.user.groupBy({ by: ["source"], where: { createdAt: { gte: from } }, _count: true });
  bySource.sort((a, b) => b._count - a._count);
  for (const s of bySource) lines.push(`${s.source ?? "to'g'ridan-to'g'ri"}: ${s._count}`);

  const sellers = await prisma.order.groupBy({
    by: ["sellerId"],
    where: { takenAt: { gte: from }, sellerId: { not: null } },
    _count: true,
    orderBy: { _count: { sellerId: "desc" } },
    take: 5,
  });
  if (sellers.length) {
    lines.push("", "<b>Eng faol sotuvchilar (30 kun):</b>");
    const names = new Map(
      (await prisma.user.findMany({ where: { id: { in: sellers.map((s) => s.sellerId!) } }, select: { id: true, fullName: true } })).map((u) => [String(u.id), u.fullName]),
    );
    for (const s of sellers) lines.push(`${escapeHtml(names.get(String(s.sellerId)) ?? String(s.sellerId))}: ${s._count}`);
  }
  await render(ctx, lines.join("\n"), back());
});

// ───────────── Adminlar ─────────────

adm.command("addadmin", async (ctx) => {
  const id = (typeof ctx.match === "string" ? ctx.match : "").trim();
  if (!/^\d+$/.test(id) || !(await prisma.user.findUnique({ where: { id: BigInt(id) } }))) {
    await ctx.reply("Foydalanish: /addadmin <telegram_id>. Odam avval botga /start bosgan bo'lishi kerak.");
    return;
  }
  await addAdmin(BigInt(id));
  await ctx.reply("✅ Admin qo'shildi.");
});

adm.command("deladmin", async (ctx) => {
  const id = (typeof ctx.match === "string" ? ctx.match : "").trim();
  if (!/^\d+$/.test(id)) {
    await ctx.reply("Foydalanish: /deladmin <telegram_id>");
    return;
  }
  await removeAdmin(BigInt(id));
  await ctx.reply("✅ Olib tashlandi (.env dagi ADMIN_IDS bundan mustasno).");
});

// ───────────── Matn kiritish ─────────────

adm.on("message:text", async (ctx, next) => {
  const key = ctx.dbUser.id.toString();
  const pending = inputs.get(key);
  if (!pending || ctx.message.text.startsWith("/")) return next();
  inputs.delete(key);
  const text = ctx.message.text.trim();

  switch (pending.kind) {
    case "cat_add": {
      const parts = text.split("|").map((s) => s.trim());
      const [slug, emoji, nameUz, nameUzCyrl, nameRu] = parts;
      if (parts.length !== 5 || !/^[a-z0-9-]{2,32}$/.test(slug ?? "") || !nameUz || !nameUzCyrl || !nameRu) {
        inputs.set(key, pending);
        await ctx.reply("Format noto'g'ri. slug — faqat kichik lotin harflar, raqam va «-». Qayta yuboring yoki /admin.");
        return;
      }
      if (await prisma.category.findUnique({ where: { slug } })) {
        inputs.set(key, pending);
        await ctx.reply("Bu slug band. Boshqasini yozing.");
        return;
      }
      const max = await prisma.category.aggregate({ _max: { sortOrder: true } });
      const c = await prisma.category.create({
        data: { slug, emoji: emoji ?? "", nameUz, nameUzCyrl, nameRu, sortOrder: (max._max.sortOrder ?? 0) + 10 },
      });
      invalidateCatalog();
      await ctx.reply(`✅ Qo'shildi: ${escapeHtml(categoryLabel(c, "uz"))}`, { parse_mode: "HTML" });
      return showCategory(ctx, c.id);
    }
    case "cat_rename": {
      const parts = text.split("|").map((s) => s.trim());
      if (parts.length !== 4 || !parts[1] || !parts[2] || !parts[3]) {
        inputs.set(key, pending);
        await ctx.reply("Format: emoji | Nomi | Номи | Название");
        return;
      }
      await prisma.category.update({ where: { id: pending.id }, data: { emoji: parts[0], nameUz: parts[1], nameUzCyrl: parts[2], nameRu: parts[3] } });
      invalidateCatalog();
      await ctx.reply("✅ Saqlandi");
      return showCategory(ctx, pending.id);
    }
    case "setting": {
      if (pending.key === "daily_limit" && !/^\d{1,4}$/.test(text)) {
        inputs.set(key, pending);
        await ctx.reply("Raqam yuboring.");
        return;
      }
      await setSetting(pending.key, (pending.key === "banned_words" || pending.key === "support_text") && text === "-" ? "" : text);
      await ctx.reply("✅ Saqlandi");
      return showSettings(ctx);
    }
    case "user_search": {
      const found = await findUsers(text);
      if (!found.length) {
        await ctx.reply("Topilmadi.", { reply_markup: back() });
        return;
      }
      for (const u of found) {
        const card = await userCard(u.id);
        if (card) await ctx.reply(card.text, { parse_mode: "HTML", reply_markup: card.kb });
      }
      return;
    }
  }
});
