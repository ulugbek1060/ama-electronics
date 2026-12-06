/**
 * To'liq oqim testi: haqiqiy handlerlar + haqiqiy PostgreSQL, Telegram API esa soxta.
 * Ishga tushirish: TEST_DATABASE_URL=postgres://... npm run test:e2e
 * (bazada `prisma migrate deploy` va seed bajarilgan bo'lishi kerak; jadvallar tozalanadi!)
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const DB = process.env.TEST_DATABASE_URL;

type Call = { method: string; payload: Record<string, any> };

describe.skipIf(!DB)("e2e: mijoz zakazi → sotuvchilar kanali", () => {
  const CLIENT = 111;
  const CLIENT2 = 112;
  const SELLER = 201;
  const SELLER2 = 202;
  const ADMIN = 222;
  const SPAMMER = 333;
  const BOT_ID = 999;
  const STRANGER = 444; // botga /start bosmagan kanal obunachisi
  const blocked = new Set<number>();
  const GROUP = -1001234567890;

  let calls: Call[] = [];
  let bot: any;
  let prisma: any;
  let msgId = 1000;
  let updateId = 1;

  const fakeResult = (method: string, p: Record<string, any>): unknown => {
    const msg = () => ({ message_id: ++msgId, date: 0, chat: { id: p.chat_id, type: p.chat_id < 0 ? "channel" : "private" }, text: p.text });
    switch (method) {
      case "sendMessage":
      case "editMessageText":
        return msg();
      case "getChatMember":
        return p.user_id === BOT_ID
          ? { status: "administrator", user: { id: BOT_ID }, can_post_messages: true, can_edit_messages: true, can_invite_users: true }
          : { status: "member", user: { id: p.user_id } };
      case "getChat":
        return { id: p.chat_id, type: "channel", title: "Ama Smartfon sotuvchilar" };
      case "createChatInviteLink":
        return { invite_link: "https://t.me/+sellers", creates_join_request: true };
      case "getChatMemberCount":
        return 40;
      default:
        return true;
    }
  };

  const user = (id: number) => ({ id, is_bot: false, first_name: `User${id}`, username: `user${id}`, language_code: "uz" });
  const send = (u: Record<string, unknown>) => bot.handleUpdate({ update_id: updateId++, ...u });
  const pm = (from: number, extra: Record<string, unknown>) =>
    send({ message: { message_id: ++msgId, date: 0, chat: { id: from, type: "private" }, from: user(from), ...extra } });
  const text = (from: number, txt: string) =>
    pm(from, {
      text: txt,
      ...(txt.startsWith("/") ? { entities: [{ type: "bot_command", offset: 0, length: txt.split(" ")[0].length }] } : {}),
    });
  const contact = (from: number, owner = from) => pm(from, { contact: { phone_number: `99890${owner}0000`, first_name: "C", user_id: owner } });
  const cb = (from: number, data: string, chatId = from) =>
    send({
      callback_query: {
        id: String(updateId),
        from: user(from),
        chat_instance: "x",
        data,
        message: { message_id: ++msgId, date: 0, chat: { id: chatId, type: chatId < 0 ? "channel" : "private" }, text: "x" },
      },
    });
  const last = (method: string, chatId?: number) =>
    [...calls].reverse().find((c) => c.method === method && (chatId === undefined || c.payload.chat_id === chatId));
  const alert = () => last("answerCallbackQuery")!.payload;
  const shown = () => {
    const c = [...calls].reverse().find((x) => x.method === "sendMessage" || x.method === "editMessageText");
    return String(c?.payload.text ?? "");
  };

  let smartId: number;
  let noutbukId: number;

  beforeAll(async () => {
    process.env.DATABASE_URL = DB;
    process.env.BOT_TOKEN = "123456:TEST_TOKEN_TEST_TOKEN_TEST";
    process.env.ADMIN_IDS = String(ADMIN);
    const { createBot } = await import("../src/app.ts");
    ({ prisma } = await import("../src/db.ts"));

    await prisma.$executeRawUnsafe(`TRUNCATE orders, join_requests, user_state, admins, groups, settings, users, channel_members, channel_events RESTART IDENTITY CASCADE`);
    await prisma.category.updateMany({ data: { isActive: true } });
    smartId = (await prisma.category.findUnique({ where: { slug: "smartfon" } })).id;
    noutbukId = (await prisma.category.findUnique({ where: { slug: "noutbuk" } })).id;

    bot = createBot(process.env.BOT_TOKEN, {
      rateLimit: false,
      botConfig: {
        botInfo: {
          id: BOT_ID,
          is_bot: true,
          first_name: "Ama",
          username: "ama_electronics_bot",
          can_join_groups: true,
          can_read_all_group_messages: false,
          supports_inline_queries: false,
          can_connect_to_business: false,
          has_main_web_app: false,
        } as any,
      },
    });
    bot.api.config.use(async (_prev: unknown, method: string, payload: Record<string, any>) => {
      calls.push({ method, payload });
      if (method === "sendMessage" && blocked.has(payload.chat_id)) {
        return { ok: false, error_code: 403, description: "Forbidden: bot can't initiate conversation with a user" } as any;
      }
      return { ok: true, result: fakeResult(method, payload) } as any;
    });
  });

  afterAll(async () => {
    await prisma?.$disconnect();
  });

  it("admin kanalda /link bilan bo'limga ulaydi", async () => {
    await text(ADMIN, "/start");
    await cb(ADMIN, "lang:uz");
    calls = [];
    await send({
      channel_post: {
        message_id: ++msgId,
        date: 0,
        chat: { id: GROUP, type: "channel", title: "Ama Smartfon sotuvchilar" },
        text: "/link",
        entities: [{ type: "bot_command", offset: 0, length: 5 }],
      },
    });
    expect(last("sendMessage", GROUP)!.payload.text).toContain("qaysi bo'lim");
    await cb(SELLER, `lk:${smartId}:0`, GROUP);
    expect(alert().text).toContain("Faqat bot admini");
    await cb(ADMIN, `lk:${smartId}:0`, GROUP);
    expect(last("sendMessage", ADMIN)!.payload.text).toContain("kanali");
    expect(last("sendMessage", ADMIN)!.payload.text).toContain("ulandi");
    const g = await prisma.group.findFirst();
    expect(g.chatId).toBe(BigInt(GROUP));
    expect(g.inviteLink).toBe("https://t.me/+sellers");
  });

  it("botni kanalga admin qilgan bot adminiga bo'lim tanlash yuboriladi", async () => {
    const CH = -1009876543210;
    calls = [];
    const member = (status: string) => ({ status, user: { id: BOT_ID, is_bot: true, first_name: "Ama" } });
    await send({
      my_chat_member: {
        chat: { id: CH, type: "channel", title: "Noutbuk sotuvchilar" },
        from: user(ADMIN),
        date: 0,
        old_chat_member: member("left"),
        new_chat_member: { ...member("administrator"), can_post_messages: true, can_edit_messages: true, can_invite_users: true },
      },
    });
    const prompt = last("sendMessage", ADMIN)!.payload;
    expect(prompt.text).toContain("Noutbuk sotuvchilar");
    expect(prompt.reply_markup.inline_keyboard.flat().map((b: any) => b.callback_data)).toContain(`lc:${noutbukId}:${CH}`);
    // oddiy foydalanuvchi qo'shsa — hech narsa yuborilmaydi
    calls = [];
    await send({
      my_chat_member: {
        chat: { id: CH, type: "channel", title: "X" },
        from: user(SELLER),
        date: 0,
        old_chat_member: member("left"),
        new_chat_member: member("administrator"),
      },
    });
    expect(calls.filter((c) => c.method === "sendMessage")).toEqual([]);
  });

  it("1–3: Instagram havola → til → faqat o'z raqamini ulashish", async () => {
    calls = [];
    await text(CLIENT, "/start ig");
    expect(shown()).toContain("Tilni tanlang");
    await cb(CLIENT, "lang:uz");
    const ask = last("sendMessage", CLIENT)!.payload;
    expect(ask.text).toContain("Telegram raqamingizni");
    expect(ask.reply_markup.keyboard[0][0].request_contact).toBe(true);

    await text(CLIENT, "+998901112233"); // qo'lda yozilgan raqam qabul qilinmaydi
    expect(shown()).toContain("o'zingizning raqamingizni");
    await contact(CLIENT, 999999); // boshqa odamning kontakti
    expect(shown()).toContain("o'zingizning raqamingizni");

    await contact(CLIENT);
    const u = await prisma.user.findUnique({ where: { id: BigInt(CLIENT) } });
    expect(u.phone).toBe(`+99890${CLIENT}0000`);
    expect(u.source).toBe("ig");
    const saved = calls.find((c) => c.method === "sendMessage" && c.payload.text === "✅ Raqam saqlandi")!.payload;
    expect(saved.reply_markup.keyboard.flat().map((b: any) => b.text)).toEqual(["🛒 Zakaz berish", "📋 Mening zakazlarim", "⚙️ Sozlamalar"]);
    // 4-qadam: bo'limlar darhol ko'rsatiladi
    expect(shown()).toContain("Qaysi bo'lim kerak?");
  });

  it("4–6: bo'lim → mahsulot nomi → tasdiqlash → zakaz kanalga", async () => {
    calls = [];
    await cb(CLIENT, `oc:${smartId}`);
    expect(shown()).toContain("Qanday mahsulot kerak?");
    await text(CLIENT, "x");
    expect(shown()).toContain("2 dan 200");
    await text(CLIENT, "iPhone 13 Pro 256GB");
    expect(shown()).toContain("Zakazingizni tekshiring");
    expect(shown()).toContain("iPhone 13 Pro 256GB");

    calls = [];
    await cb(CLIENT, "oy");
    const post = last("sendMessage", GROUP)!.payload;
    expect(post.text).toContain("Zakaz #1");
    expect(post.text).toContain("iPhone 13 Pro 256GB");
    expect(post.text).toContain(`+99890${CLIENT}0000`);
    expect(post.text).toContain(`<code>${CLIENT}</code>`);
    expect(post.reply_markup.inline_keyboard).toEqual([[{ text: "📞 Mijoz bilan bog'lanish", url: `https://t.me/user${CLIENT}` }]]);
    expect(shown()).toContain("#1</b> zakazingiz qabul qilindi! Birozdan so'ng sotuvchilarimiz");
    const after = last("editMessageText", CLIENT)!.payload.reply_markup.inline_keyboard;
    expect(after[0][0]).toMatchObject({ text: "🛒 Yana zakaz berish", callback_data: "order" });

    const o = await prisma.order.findUnique({ where: { id: 1 } });
    expect(o.status).toBe("new");
    expect(o.source).toBe("ig");
    expect(o.groupMessageId).toBeTruthy();
  });

  it("7: «📞 Mijoz bilan bog'lanish» — to'g'ridan-to'g'ri mijoz profili, hech kimga xabar yo'q", async () => {
    // eski callback tugma bosilsa — xabar yangi havola-tugmaga almashadi, DM yuborilmaydi
    calls = [];
    await cb(SELLER, "ot:1", GROUP);
    expect(alert().text).toContain("qayta bosing");
    expect(last("editMessageText", GROUP)!.payload.reply_markup.inline_keyboard).toEqual([
      [{ text: "📞 Mijoz bilan bog'lanish", url: `https://t.me/user${CLIENT}` }],
    ]);
    expect(calls.filter((c) => c.method === "sendMessage")).toEqual([]);
  });

  it("pastki menyu tugmalari va ☎️ Aloqa", async () => {
    calls = [];
    await text(CLIENT, "📋 Mening zakazlarim");
    expect(shown()).toContain("#1</b>");
    await text(CLIENT, "🛒 Zakaz berish");
    expect(shown()).toContain("Qaysi bo'lim kerak?");
    await cb(CLIENT, "m");

    const { setSetting } = await import("../src/services/settings.ts");
    await setSetting("support_text", "Admin: +998 90 000 00 00");
    calls = [];
    await text(CLIENT, "/start");
    expect(last("sendMessage", CLIENT)!.payload.reply_markup.keyboard.flat().map((b: any) => b.text)).toContain("☎️ Aloqa");
    await text(CLIENT, "☎️ Aloqa");
    expect(shown()).toBe("Admin: +998 90 000 00 00");
  });

  it("takroriy zakaz 24 soat ichida rad etiladi", async () => {
    await cb(CLIENT, `oc:${smartId}`);
    await text(CLIENT, "iphone 13 pro 256gb");
    calls = [];
    await cb(CLIENT, "oy");
    expect(alert().text).toContain("24 soat");
    expect(last("sendMessage", GROUP)).toBeUndefined();
  });

  it("mijoz zakazni bekor qiladi → kanalda belgilanadi, endi qabul qilib bo'lmaydi", async () => {
    await cb(CLIENT, `oc:${smartId}`);
    await text(CLIENT, "Samsung S23");
    await cb(CLIENT, "oy");
    calls = [];
    await cb(CLIENT, "my");
    expect(shown()).toContain("#2</b> · Samsung S23");
    expect(shown()).toContain("Sotuvchi kutilmoqda");
    await cb(CLIENT, "ox:2");
    expect(last("editMessageText", GROUP)!.payload.text).toContain("bekor qildi");
    calls = [];
    await cb(SELLER, "ow:2", GROUP);
    expect(alert().text).toContain("yopilgan");
  });

  it("kanali ulanmagan bo'lim ochilmaydi", async () => {
    calls = [];
    await cb(CLIENT, `oc:${noutbukId}`);
    expect(shown()).toContain("hozircha ishlamayapti");
  });

  it("bo'limli Instagram havola: til va telefondan keyin darhol mahsulot so'raladi", async () => {
    calls = [];
    await text(CLIENT2, "/start ig_cat_smartfon");
    await cb(CLIENT2, "lang:ru");
    expect(shown()).toContain("Поделитесь номером");
    await contact(CLIENT2);
    expect(shown()).toContain("Какой товар нужен?");
    expect((await prisma.user.findUnique({ where: { id: BigInt(CLIENT2) } })).source).toBe("ig");
  });

  it("admin statistika va zakazlar ro'yxati", async () => {
    calls = [];
    await text(ADMIN, "/admin");
    expect(shown()).toContain("Admin panel");
    await cb(ADMIN, "a:st");
    expect(shown()).toContain("Mijozlar qayerdan kelgan");
    expect(shown()).toContain("ig: 2");
    await cb(ADMIN, "a:o");
    expect(shown()).toContain("#1");
    // oddiy foydalanuvchi admin panelni ko'rmaydi
    calls = [];
    await text(CLIENT, "/admin");
    expect(shown()).not.toContain("Admin panel");
  });

  it("ban barcha sotuvchi kanallariga tarqaladi", async () => {
    await text(SPAMMER, "/start");
    calls = [];
    await cb(ADMIN, `a:ub:${SPAMMER}`);
    expect(last("banChatMember")!.payload).toMatchObject({ chat_id: GROUP, user_id: SPAMMER });
  });

  it("kanalga qo'shilish va chiqish bazaga yoziladi", async () => {
    const member = (u: number, status: string, from = u, extra: Record<string, unknown> = {}) => ({
      chat: { id: GROUP, type: "channel", title: "Ama Smartfon sotuvchilar" },
      from: user(from),
      date: Math.floor(Date.now() / 1000),
      old_chat_member: { status: status === "member" ? "left" : "member", user: user(u) },
      new_chat_member: { status, user: user(u) },
      ...extra,
    });
    const before = (await prisma.group.findFirst({ where: { chatId: BigInt(GROUP) } })).membersCount;

    await send({ chat_member: member(STRANGER, "member", STRANGER, { invite_link: { invite_link: "https://t.me/+x", name: "sotuvchilar-smartfon", creator: user(ADMIN), creates_join_request: true, is_primary: false, is_revoked: false } }) });
    await send({ chat_member: member(SELLER2, "member", ADMIN) });
    let m = await prisma.channelMember.findUnique({ where: { chatId_userId: { chatId: BigInt(GROUP), userId: BigInt(STRANGER) } } });
    expect(m).toMatchObject({ isActive: true, status: "member", username: `user${STRANGER}` });

    await send({ chat_member: member(STRANGER, "left") });
    await send({ chat_member: member(SELLER2, "kicked", ADMIN) });
    m = await prisma.channelMember.findUnique({ where: { chatId_userId: { chatId: BigInt(GROUP), userId: BigInt(STRANGER) } } });
    expect(m.isActive).toBe(false);
    expect(m.leftAt).not.toBeNull();

    const events = await prisma.channelEvent.findMany({ orderBy: { id: "asc" } });
    expect(events.map((e: any) => [Number(e.userId), e.kind])).toEqual([
      [STRANGER, "join"],
      [SELLER2, "join"],
      [STRANGER, "leave"],
      [SELLER2, "kick"],
    ]);
    expect(events[0].inviteLink).toBe("sotuvchilar-smartfon");
    expect(events[1].actorId).toBe(BigInt(ADMIN));
    expect((await prisma.group.findFirst({ where: { chatId: BigInt(GROUP) } })).membersCount).toBe(before);

    // ulanmagan kanal kuzatilmaydi
    await send({ chat_member: { ...member(STRANGER, "member"), chat: { id: -100999, type: "channel", title: "Boshqa" } } });
    expect(await prisma.channelEvent.count()).toBe(4);
  });
});
