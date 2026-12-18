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
      case "sendPhoto":
        return msg();
      case "sendMediaGroup":
        return p.media.map(() => msg());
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
  const cb = (from: number, data: string, chatId = from, messageId = ++msgId) =>
    send({
      callback_query: {
        id: String(updateId),
        from: user(from),
        chat_instance: "x",
        data,
        message: { message_id: messageId, date: 0, chat: { id: chatId, type: chatId < 0 ? "channel" : "private" }, text: "x" },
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

    await prisma.$executeRawUnsafe(`TRUNCATE orders, join_requests, user_state, admins, groups, settings, users, channel_members, channel_events, nasiya_orders, nasiya_plans, nasiya_conditions, nasiya_companies, tradein_requests RESTART IDENTITY CASCADE`);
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
    expect(saved.reply_markup.keyboard.flat().map((b: any) => b.text)).toEqual(["🏷 Price (narx)", "📋 Mening zakazlarim", "⚙️ Sozlamalar"]);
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
    expect(last("sendPhoto", CLIENT)!.payload.reply_markup.keyboard.flat().map((b: any) => b.text)).toContain("☎️ Aloqa");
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
  // ───────────── Nasiya: bir nechta kompaniya ─────────────

  const NCH = -1005555555555; // «Alif» kompaniyasi kanali
  const NCH2 = -1006666666666; // «Uzum» kompaniyasi kanali
  const CLIENT3 = 113; // telefonsiz yangi mijoz
  const nasiyaSvc = () => import("../src/services/nasiya.ts");
  const kbData = (p: any) => (p.reply_markup?.inline_keyboard ?? []).flat().map((b: any) => b.callback_data ?? b.url);
  const lastKb = () => kbData([...calls].reverse().find((x) => x.method === "sendMessage" || x.method === "editMessageText")!.payload);
  let alif: number;
  let uzum: number;

  it("nasiya: o'chiq bo'lsa ko'rinmaydi; har bir kompaniya kanali /link yoki admin qilish orqali ulanadi", async () => {
    calls = [];
    await text(CLIENT, "💳 Rasrochka (nasiya savdo)");
    expect(shown()).toContain("hozircha mavjud emas");

    alif = (await prisma.nasiyaCompany.create({ data: { name: "Alif", sortOrder: 10 } })).id;
    uzum = (await prisma.nasiyaCompany.create({ data: { name: "Uzum", sortOrder: 20, minDownPercent: 30 } })).id;
    await prisma.nasiyaPlan.createMany({
      data: [
        { companyId: alif, months: 6, percent: 20 },
        { companyId: alif, months: 3, percent: 10 },
        { companyId: alif, months: 12, percent: 38, isActive: false },
        { companyId: uzum, months: 6, percent: 30 },
        { companyId: uzum, months: 12, percent: 50 },
      ],
    });
    await prisma.nasiyaCondition.createMany({
      data: [
        { companyId: uzum, text: "Pasport <shart>", sortOrder: 20 },
        { companyId: uzum, text: "18 yoshdan katta", sortOrder: 10 },
        { companyId: alif, text: "Alif sharti", sortOrder: 10 },
      ],
    });

    // 1-usul: kanalda /link → bo'limlar + har bir nasiya kompaniyasi
    await send({
      channel_post: {
        message_id: ++msgId,
        date: 0,
        chat: { id: NCH, type: "channel", title: "Alif nasiya" },
        text: "/link",
        entities: [{ type: "bot_command", offset: 0, length: 5 }],
      },
    });
    expect(kbData(last("sendMessage", NCH)!.payload)).toEqual(expect.arrayContaining([`lkn:${alif}`, `lkn:${uzum}`]));
    await cb(SELLER, `lkn:${alif}`, NCH);
    expect(alert().text).toContain("Faqat bot admini");
    await cb(ADMIN, "lkn", NCH); // eski tugma
    expect(alert().show_alert).toBe(true);
    await cb(ADMIN, `lkn:${alif}`, NCH);
    expect(last("sendMessage", ADMIN)!.payload.text).toContain("Nasiya: «Alif» uchun ulandi");
    expect(await prisma.nasiyaCompany.findUnique({ where: { id: alif } })).toMatchObject({ channelChatId: BigInt(NCH), botIsAdmin: true });

    // 2-usul: botni kanalga admin qilish → bot adminiga tanlov
    const member = (status: string) => ({ status, user: { id: BOT_ID, is_bot: true, first_name: "Ama" } });
    calls = [];
    await send({
      my_chat_member: {
        chat: { id: NCH2, type: "channel", title: "Uzum nasiya" },
        from: user(ADMIN),
        date: 0,
        old_chat_member: member("left"),
        new_chat_member: member("administrator"),
      },
    });
    expect(kbData(last("sendMessage", ADMIN)!.payload)).toContain(`lcn:${uzum}:${NCH2}`);
    await cb(ADMIN, `lcn:${NCH2}`); // eski xabardagi kompaniyasiz tugma
    expect(alert()).toMatchObject({ text: expect.stringContaining("eskirgan"), show_alert: true });
    await cb(ADMIN, `lcn:${uzum}:${NCH2}`);
    expect(shown()).toContain("Nasiya: «Uzum» uchun ulandi");
    expect(await prisma.nasiyaCompany.findUnique({ where: { id: uzum } })).toMatchObject({ channelChatId: BigInt(NCH2), botIsAdmin: true });

    const { nasiyaAvailability } = await nasiyaSvc();
    expect(await nasiyaAvailability()).toBe("disabled");
    calls = [];
    await text(CLIENT, "/start");
    expect(last("sendPhoto", CLIENT)!.payload.reply_markup.keyboard.flat().map((b: any) => b.text)).not.toContain("💳 Rasrochka (nasiya savdo)");
  });

  it("nasiya: admin yoqadi — tugma paydo bo'ladi", async () => {
    const { setNasiyaEnabled, nasiyaAvailability } = await nasiyaSvc();
    await setNasiyaEnabled(true);
    expect(await nasiyaAvailability()).toBe("ok");
    calls = [];
    await text(CLIENT, "/start");
    expect(last("sendPhoto", CLIENT)!.payload.reply_markup.keyboard.flat().map((b: any) => b.text)).toContain("💳 Rasrochka (nasiya savdo)");
  });

  /** Shu ondan beri mijozga yuborilgan yangi xabarlar (har bir kompaniya — alohida xabar). */
  const sentTo = (chatId: number) => calls.filter((c) => c.method === "sendMessage" && c.payload.chat_id === chatId).map((c) => c.payload);
  const byCompany = (name: string) => sentTo(CLIENT).find((p) => String(p.text).startsWith(`🏦 <b>${name}</b>`));

  it("nasiya: narx → boshlang'ich to'lov (bor/yo'q) → har bir kompaniya alohida xabar (foizsiz, «Tasdiqlash») → kompaniya kanali", async () => {
    calls = [];
    await text(CLIENT, "💳 Rasrochka (nasiya savdo)");
    expect(shown()).toContain("Tovar narxini so'mda yozing");
    expect(shown()).not.toContain("tovarni");
    await text(CLIENT, "arzon");
    expect(shown()).toContain("Narxni raqamlarda yozing");
    await text(CLIENT, "10 mln");
    expect(shown()).toContain("Narxi: <b>10 000 000 so'm</b>");
    expect(shown()).toContain("Boshlang'ich to'lov qilasizmi?");
    expect(lastKb()).toEqual(["n:dy", "n:d0", "n:a", "m"]);
    await cb(CLIENT, "n:dy");
    expect(shown()).toContain("Boshlang'ich to'lov summasini so'mda yozing");
    expect(lastKb()).toEqual(["n:d0", "n:d", "m"]);
    await text(CLIENT, "10 000 000");
    expect(shown()).toContain("tovar narxidan (10 000 000 so'm) kam bo'lishi kerak");
    calls = [];
    await text(CLIENT, "3 000 000");

    // 2 ta kompaniya xabari + umumiy xabar
    const msgs = sentTo(CLIENT);
    expect(msgs).toHaveLength(3);
    const a = byCompany("Alif")!;
    expect(a.text).toContain("Nasiyaga qoladi: <b>7 000 000 so'm</b>");
    expect(a.text).toContain("▫️ 3 oy — oyiga <b>2 566 667 so'm</b> (jami 10 700 000 so'm)"); // 7 000 000 × 1.1 / 3
    expect(a.text).toContain("▫️ 6 oy — oyiga <b>1 400 000 so'm</b> (jami 11 400 000 so'm)");
    expect(a.text).not.toContain("12 oy"); // o'chiq muddat
    expect(a.text).toContain("Alif sharti");
    expect(kbData(a)).toEqual([`n:c:${alif}`]);
    expect(a.reply_markup.inline_keyboard[0][0].text).toBe("✅ Tasdiqlash");
    const u = byCompany("Uzum")!;
    expect(u.text).toContain("▫️ 6 oy — oyiga <b>1 516 667 so'm</b> (jami 12 100 000 so'm)"); // 7 000 000 × 1.3 / 6
    expect(u.text).toContain("▫️ 12 oy — oyiga <b>875 000 so'm</b> (jami 13 500 000 so'm)");
    expect(u.text.indexOf("<b>1.</b> 18 yoshdan katta")).toBeGreaterThan(0);
    expect(u.text).toContain("<b>2.</b> Pasport &lt;shart&gt;");
    expect(u.text).not.toContain("Alif sharti");
    expect(kbData(u)).toEqual([`n:c:${uzum}`]);
    for (const m of msgs) expect(m.text).not.toContain("%"); // foizlar mijozga ko'rsatilmaydi
    expect(msgs[2].text).toContain("Boshlang'ich to'lov: <b>3 000 000 so'm</b>");
    expect(msgs[2].text).toContain("«✅ Tasdiqlash» tugmasini bosing");
    expect(kbData(msgs[2])).toEqual(["n:d", "n:a", "m"]);

    // admin shu orada foizni o'zgartirdi — arizaga joriy foiz bilan hisob tushadi
    await prisma.nasiyaPlan.updateMany({ where: { companyId: uzum, months: 12 }, data: { percent: 40 } });
    const offerIds = ((await prisma.userState.findUnique({ where: { userId: BigInt(CLIENT) } }))!.data as any).msgs as number[];
    expect(offerIds).toHaveLength(3); // Alif, Uzum, umumiy xabar
    calls = [];
    await cb(CLIENT, `n:c:${uzum}`, CLIENT, offerIds[1]); // Uzum xabaridagi tugma
    const post = last("sendMessage", NCH2)!.payload;
    expect(post.text).toContain("Nasiya zakaz #1</b> · Uzum\n\n💰 Narxi: 10 000 000 so'm");
    expect(post.text).not.toContain("📦");
    expect(post.text).toContain("Boshlang'ich to'lov: 3 000 000 so'm");
    expect(post.text).toContain("▫️ 6 oy (ustama 30%) — oyiga 1 516 667 so'm, jami 12 100 000 so'm");
    expect(post.text).toContain("▫️ 12 oy (ustama 40%) — oyiga 816 667 so'm, jami 12 800 000 so'm");
    expect(post.reply_markup.inline_keyboard[0][0].url).toBe("https://t.me/user111"); // «📞 Mijoz bilan bog'lanish»
    expect(last("sendMessage", NCH)).toBeUndefined(); // boshqa kompaniyaga bormaydi
    // shu kompaniya xabari qoladi (tagida «yuborildi»), qolgan takliflar (Alif va umumiy xabar) o'chiriladi
    const kept = last("editMessageText", CLIENT)!.payload.text;
    expect(kept).toContain("🏦 <b>Uzum</b>");
    expect(kept).toContain("12 oy — oyiga <b>816 667 so'm</b>");
    expect(kept).toContain("#1</b> nasiya arizangiz «Uzum» ga yuborildi");
    expect(last("deleteMessages", CLIENT)!.payload.message_ids).toEqual([offerIds[0], offerIds[2]]);
    expect(last("editMessageText", CLIENT)!.payload.message_id).toBe(offerIds[1]);
    expect(await prisma.nasiyaOrder.findUnique({ where: { id: 1 } })).toMatchObject({
      companyId: uzum,
      companyName: "Uzum",
      product: "",
      amount: 10000000n,
      downPayment: 3000000n,
      months: 0,
      terms: [
        { months: 6, percent: 30, monthly: 1516667, total: 12100000 },
        { months: 12, percent: 40, monthly: 816667, total: 12800000 },
      ],
      channelChatId: BigInt(NCH2),
    });

    // ikki marta bosish yoki o'chirilgan xabarning tugmasi — yangi ariza yo'q, zakaz xabari o'zgarmaydi, ogohlantirish yo'q
    calls = [];
    await cb(CLIENT, `n:c:${uzum}`, CLIENT, offerIds[1]);
    expect(calls.some((c) => c.method === "editMessageText" || c.method === "sendMessage")).toBe(false);
    expect(alert().text).toBeUndefined();
    await cb(CLIENT, `n:c:${alif}`);
    expect(last("sendMessage", NCH)).toBeUndefined();
    expect(await prisma.nasiyaOrder.count()).toBe(1);

    // xuddi shu narx bilan shu kompaniyaga qayta — «javobini kuting» chiqmaydi, ariza yuboriladi
    await text(CLIENT, "💳 Rasrochka (nasiya savdo)");
    await text(CLIENT, "10 mln");
    await cb(CLIENT, "n:dy");
    await text(CLIENT, "3 mln");
    calls = [];
    await cb(CLIENT, `n:c:${uzum}`);
    expect(alert().text).toBeUndefined();
    expect(last("sendMessage", NCH2)!.payload.text).toContain("Nasiya zakaz #2</b> · Uzum");
    expect(await prisma.nasiyaOrder.count()).toBe(2);
  });

  it("nasiya: boshlang'ich to'lovsiz — kompaniya talabi bo'lsa mos kelmaydi; eski tugmalar ta'sirsiz", async () => {
    await text(CLIENT, "💳 Rasrochka (nasiya savdo)");
    await text(CLIENT, "8 000 000");
    calls = [];
    await cb(CLIENT, "n:d0");
    expect(last("deleteMessage", CLIENT)).toBeDefined(); // savol xabari o'chiriladi
    expect(byCompany("Alif")!.text).toContain("3 oy — oyiga <b>2 933 334 so'm</b>"); // 8 000 000 × 1.1 / 3
    expect(byCompany("Alif")!.text).not.toContain("Nasiyaga qoladi");
    expect(byCompany("Uzum")).toBeUndefined();
    const footer = sentTo(CLIENT).at(-1)!;
    expect(footer.text).toContain("Boshlang'ich to'lov: <b>yo'q</b>");
    expect(footer.text).toContain("Mos kelmagan kompaniyalar:\n🏦 <b>Uzum</b> — ⚠️ Boshlang'ich to'lov kamida 2 400 000 so'm");
    await cb(CLIENT, `n:c:${uzum}`); // mos kelmaydigan kompaniyaning eski tugmasi
    expect(alert()).toMatchObject({ text: expect.stringContaining("kamida 2 400 000"), show_alert: true });
    expect(await prisma.nasiyaOrder.count()).toBe(2);
    // avvalgi versiyaning muddat / «Zakaz berish» tugmalari — nasiya boshidan
    calls = [];
    await cb(CLIENT, `n:t:${alif}:3`);
    expect(shown()).toContain("Tovar narxini so'mda yozing");
    await cb(CLIENT, "n:y");
    expect(await prisma.nasiyaOrder.count()).toBe(2);
    await cb(CLIENT, "m");
  });

  it("nasiya: «Mening zakazlarim» da kompaniya bilan ko'rinadi va bekor qilinadi", async () => {
    calls = [];
    await text(CLIENT, "/my");
    expect(shown()).toContain("Nasiya arizalari");
    expect(shown()).toContain("<b>#1</b> · 10 000 000 so'm\n    🏦 Uzum · 6, 12 oy");
    expect(kbData(last("sendMessage", CLIENT)!.payload)).toContain("nx:1");
    calls = [];
    await cb(CLIENT, "nx:1");
    const edit = last("editMessageText", NCH2)!.payload;
    expect(edit.text).toContain("Mijoz nasiya arizasini bekor qildi");
    expect(edit.reply_markup).toBeUndefined();
    expect((await prisma.nasiyaOrder.findUnique({ where: { id: 1 } })).status).toBe("cancelled");
  });

  it("nasiya: kompaniya chegaralari — mos taklif yo'q", async () => {
    await prisma.nasiyaCompany.update({ where: { id: alif }, data: { maxAmount: 5_000_000n } });
    await text(CLIENT, "💳 Rasrochka (nasiya savdo)");
    await text(CLIENT, "20 mln");
    calls = [];
    await cb(CLIENT, "n:d0");
    expect(sentTo(CLIENT)).toHaveLength(1); // faqat umumiy xabar
    const txt = shown();
    expect(txt).toContain("🏦 <b>Alif</b> — ⚠️ Bu kompaniyada nasiyaning eng ko'p summasi 5 000 000 so'm");
    expect(txt).toContain("🏦 <b>Uzum</b> — ⚠️ Boshlang'ich to'lov kamida 6 000 000 so'm");
    expect(txt).toContain("mos taklif yo'q");
    expect(lastKb()).toEqual(["n:d", "n:a", "m"]);
    // boshlang'ich to'lovni o'zgartirish → Uzum ochiladi
    await cb(CLIENT, "n:d");
    expect(lastKb()).toEqual(["n:dy", "n:d0", "n:a", "m"]);
    await cb(CLIENT, "n:dy");
    calls = [];
    await text(CLIENT, "6 mln");
    expect(byCompany("Uzum")).toBeDefined();
    expect(byCompany("Alif")).toBeUndefined();
    // narxni o'zgartirish → boshlang'ich to'lov qayta so'raladi
    await cb(CLIENT, "n:a");
    expect(shown()).toContain("Tovar narxini so'mda yozing");
    await text(CLIENT, "4 000 000");
    expect(shown()).toContain("Boshlang'ich to'lov qilasizmi?");
    calls = [];
    await cb(CLIENT, "n:d0");
    expect(byCompany("Alif")).toBeDefined();
    expect(byCompany("Uzum")).toBeUndefined();
    await prisma.nasiyaCompany.update({ where: { id: alif }, data: { maxAmount: 0n } });
    await cb(CLIENT, "m");
  });

  it("nasiya: avvalgi versiya tugmalari va bosqichlari — nasiya boshidan", async () => {
    calls = [];
    await cb(CLIENT, "n:ok");
    expect(shown()).toContain("Tovar narxini so'mda yozing");
    await cb(CLIENT, "n:ct:3");
    expect(shown()).toContain("Tovar narxini so'mda yozing");
    await prisma.userState.update({ where: { userId: BigInt(CLIENT) }, data: { step: "n_calc_term", data: { amount: 1000000 } } });
    calls = [];
    await text(CLIENT, "5000000");
    expect(shown()).toContain("Tovar narxini so'mda yozing");
    await cb(CLIENT, "m");
  });

  it("nasiya: telefonsiz mijozdan avval raqam so'raladi, keyin narx", async () => {
    await text(CLIENT3, "/start");
    await cb(CLIENT3, "lang:uz");
    calls = [];
    await text(CLIENT3, "💳 Nasiya");
    expect(last("sendMessage", CLIENT3)!.payload.reply_markup.keyboard[0][0].request_contact).toBe(true);
    calls = [];
    await contact(CLIENT3);
    const saved = calls.find((c) => c.method === "sendMessage" && c.payload.text === "✅ Raqam saqlandi")!.payload;
    expect(saved.reply_markup.keyboard.flat().map((b: any) => b.text)).toContain("💳 Rasrochka (nasiya savdo)");
    expect(shown()).toContain("Tovar narxini so'mda yozing");
  });

  it("nasiya: bot kompaniya kanalida huquqini yo'qotsa — adminga xabar, kompaniya ko'rsatilmaydi", async () => {
    const member = (status: string) => ({ status, user: { id: BOT_ID, is_bot: true, first_name: "Ama" } });
    const lose = (chat: number, title: string) =>
      send({
        my_chat_member: {
          chat: { id: chat, type: "channel", title },
          from: user(ADMIN),
          date: 0,
          old_chat_member: member("administrator"),
          new_chat_member: member("left"),
        },
      });
    calls = [];
    await lose(NCH2, "Uzum nasiya");
    expect(last("sendMessage", ADMIN)!.payload.text).toContain("nasiya kanali: Uzum");
    expect(last("sendMessage", ADMIN)!.payload.reply_markup).toBeUndefined(); // bo'lim tanlash taklif qilinmaydi
    await text(CLIENT, "💳 Rasrochka (nasiya savdo)");
    await text(CLIENT, "10 000 000");
    calls = [];
    await text(CLIENT, "5 000 000");
    expect(byCompany("Alif")).toBeDefined();
    expect(sentTo(CLIENT).some((p) => String(p.text).includes("Uzum"))).toBe(false);

    await lose(NCH, "Alif nasiya");
    await text(CLIENT, "💳 Nasiya");
    expect(shown()).toContain("hozircha mavjud emas");
    const { setChannelBotAdmin } = await nasiyaSvc();
    await setChannelBotAdmin(BigInt(NCH), true);
    await setChannelBotAdmin(BigInt(NCH2), true);
  });

  // ───────────── Trade In (narxlash) ─────────────

  const TCH = -1007777777777; // Trade In kanali
  const CLIENT4 = 114; // telefonsiz yangi mijoz
  const TI = "🔄 Trade In (narxlash)";
  const tradeinSvc = () => import("../src/services/tradein.ts");
  const photo = (from: number, fileId: string, extra: Record<string, unknown> = {}) =>
    pm(from, { photo: [{ file_id: `${fileId}_s`, file_unique_id: `${fileId}s`, width: 90, height: 90 }, { file_id: fileId, file_unique_id: fileId, width: 800, height: 800 }], ...extra });
  const menuButtons = () => last("sendPhoto", CLIENT)!.payload.reply_markup.keyboard.flat().map((b: any) => b.text);

  it("trade in: o'chiq — ko'rinmaydi; kanal botni admin qilish orqali ulanadi; yoqilgach tugma chiqadi", async () => {
    await text(CLIENT, "/start");
    expect(menuButtons()).not.toContain(TI);
    calls = [];
    await text(CLIENT, TI);
    expect(shown()).toContain("Trade In xizmati hozircha mavjud emas");

    const member = (status: string) => ({ status, user: { id: BOT_ID, is_bot: true, first_name: "Ama" } });
    calls = [];
    await send({
      my_chat_member: {
        chat: { id: TCH, type: "channel", title: "Trade In baholash" },
        from: user(ADMIN),
        date: 0,
        old_chat_member: member("left"),
        new_chat_member: { ...member("administrator"), can_post_messages: true, can_edit_messages: true, can_invite_users: true },
      },
    });
    expect(kbData(last("sendMessage", ADMIN)!.payload)).toContain(`lct:${TCH}`);
    await cb(SELLER, `lct:${TCH}`);
    expect(alert()).toMatchObject({ text: "Faqat bot admini" });
    calls = [];
    await cb(ADMIN, `lct:${TCH}`);
    expect(shown()).toContain("Trade In arizalari uchun ulandi");

    const { tradeinAvailability, tradeinChannel, setTradeinEnabled } = await tradeinSvc();
    expect(await tradeinChannel()).toMatchObject({ chatId: BigInt(TCH), botIsAdmin: true });
    expect(await tradeinAvailability()).toBe("disabled");
    await setTradeinEnabled(true);
    expect(await tradeinAvailability()).toBe("ok");
    await text(CLIENT, "/start");
    expect(menuButtons()).toContain(TI);
  });

  it("trade in: nom → holat → rasmlar → o'zgartirish → kanalga albom + matn", async () => {
    calls = [];
    await text(CLIENT, TI);
    expect(shown()).toContain("Tovar nomini yozing");
    // nom so'ralganda rasm — avval nomi
    calls = [];
    await photo(CLIENT, "early");
    expect(shown()).toContain("Avval tovar nomini yozing");
    calls = [];
    await text(CLIENT, "A");
    expect(shown()).toContain("Tovar nomi 2 dan 200 belgigacha");
    calls = [];
    await text(CLIENT, "  iPhone 12   Pro 128GB ");
    expect(shown()).toContain("📦 Tovar: <b>iPhone 12 Pro 128GB</b>");
    expect(shown()).toContain("holatini tasvirlab bering");
    expect(lastKb()).toEqual(["ti:p", "m"]);
    calls = [];
    await text(CLIENT, "ok");
    expect(shown()).toContain("3 dan 1000 belgigacha");
    calls = [];
    await text(CLIENT, "Ideal holatda\nbatareya 87%,   qutisi bor");
    expect(shown()).toContain("rasmlarini yuboring (ixtiyoriy, 10 tagacha)");
    expect(lastKb()).toEqual(["ti:ok", "ti:c", "m"]);
    // matn — rasm yoki tugma kutilmoqda
    calls = [];
    await text(CLIENT, "salom");
    expect(shown()).toContain("Rasm yuboring yoki pastdagi tugmani bosing");
    // fayl — rasm sifatida yuborish so'raladi
    calls = [];
    await pm(CLIENT, { document: { file_id: "doc1", file_unique_id: "d1", mime_type: "image/jpeg" } });
    expect(shown()).toContain("oddiy rasm (photo) sifatida");
    calls = [];
    await photo(CLIENT, "ph1");
    expect(shown()).toContain("1 ta rasm qabul qilindi");
    expect(lastKb()).toEqual(["ti:ok", "ti:fx", "ti:c", "m"]);
    await photo(CLIENT, "ph2");
    expect(shown()).toContain("2 ta rasm qabul qilindi");
    calls = [];
    await cb(CLIENT, "ti:ok");
    let txt = shown();
    expect(txt).toContain("📦 Tovar: <b>iPhone 12 Pro 128GB</b>");
    expect(txt).toContain("📝 Holati: Ideal holatda\nbatareya 87%, qutisi bor");
    expect(txt).toContain("🖼 Rasmlar: 2 ta");
    expect(lastKb()).toEqual(["ti:go", "ti:p", "ti:c", "ti:f", "m"]);

    // holatini o'zgartirish → yana tasdiqlash
    await cb(CLIENT, "ti:c");
    expect(shown()).toContain("Hozirgi: <i>Ideal holatda");
    expect(lastKb()).toEqual(["ti:cf", "m"]);
    calls = [];
    await text(CLIENT, "Yaxshi holatda, ekranida mayda tirnalish bor");
    expect(shown()).toContain("📝 Holati: Yaxshi holatda, ekranida mayda tirnalish bor");
    expect(shown()).toContain("🖼 Rasmlar: 2 ta");
    // nomini o'zgartirishdan voz kechish
    await cb(CLIENT, "ti:p");
    expect(shown()).toContain("Hozirgi: <i>iPhone 12 Pro 128GB</i>");
    await cb(CLIENT, "ti:cf");
    expect(lastKb()[0]).toBe("ti:go");
    // tasdiqlash bosqichida matn — tugmalar eslatiladi
    calls = [];
    await text(CLIENT, "qalay");
    expect(sentTo(CLIENT).some((p) => String(p.text).includes("tugmalardan foydalaning"))).toBe(true);

    calls = [];
    await cb(CLIENT, "ti:go");
    const album = last("sendMediaGroup", TCH)!.payload;
    expect(album.media.map((m: any) => m.media)).toEqual(["ph1", "ph2"]);
    const post = last("sendMessage", TCH)!.payload;
    expect(post.text).toContain("🔄 <b>Trade In #1</b>");
    expect(post.text).toContain("📦 Tovar: <b>iPhone 12 Pro 128GB</b>");
    expect(post.text).toContain("📝 Holati: Yaxshi holatda, ekranida mayda tirnalish bor");
    expect(post.text).toContain("🖼 Rasmlar: 2 ta");
    expect(post.text).toContain(`ID: <code>${CLIENT}</code>`);
    expect(post.reply_parameters.message_id).toBeGreaterThan(0);
    expect(post.reply_markup.inline_keyboard[0][0].url).toBe(`https://t.me/user${CLIENT}`);
    expect(shown()).toContain("<b>#1</b> Trade In arizangiz qabul qilindi");
    expect(await prisma.tradeInRequest.findUnique({ where: { id: 1 } })).toMatchObject({
      userId: BigInt(CLIENT),
      product: "iPhone 12 Pro 128GB",
      photos: ["ph1", "ph2"],
      status: "new",
      channelChatId: BigInt(TCH),
    });
    // ikkinchi marta bosish — yangi ariza yo'q
    calls = [];
    await cb(CLIENT, "ti:go");
    expect(calls.some((c) => c.payload.chat_id === TCH)).toBe(false);
    expect(await prisma.tradeInRequest.count()).toBe(1);
  });

  it("trade in: rasmsiz va rasm izohi bilan holat", async () => {
    await text(CLIENT, TI);
    await text(CLIENT, "Samsung S21");
    await text(CLIENT, "Yangi kabi, qutisi bor");
    calls = [];
    await cb(CLIENT, "ti:ok");
    expect(shown()).toContain("🖼 Rasmlar: yo'q");
    calls = [];
    await cb(CLIENT, "ti:go");
    expect(last("sendPhoto", TCH)).toBeUndefined();
    expect(last("sendMediaGroup", TCH)).toBeUndefined();
    expect(last("sendMessage", TCH)!.payload.text).toContain("🖼 Rasmlar: yo'q");
    expect(last("sendMessage", TCH)!.payload.reply_parameters).toBeUndefined();

    // holat — rasm izohida; izohsiz rasm saqlanib, holat so'raladi
    await text(CLIENT, TI);
    await text(CLIENT, "AirPods Pro 2");
    calls = [];
    await photo(CLIENT, "box");
    expect(shown()).toContain("Rasm saqlandi. Endi tovar holatini");
    calls = [];
    await photo(CLIENT, "case", { caption: "Ishlatilgan, chap quloqchin biroz past" });
    expect(shown()).toContain("2 ta rasm qabul qilindi");
    // rasmlarni o'chirish
    await cb(CLIENT, "ti:fx");
    expect(shown()).toContain("rasmlarini yuboring");
    await photo(CLIENT, "case2");
    await cb(CLIENT, "ti:ok");
    expect(shown()).toContain("📝 Holati: Ishlatilgan, chap quloqchin biroz past");
    expect(shown()).toContain("🖼 Rasmlar: 1 ta");
    calls = [];
    await cb(CLIENT, "ti:go");
    expect(last("sendPhoto", TCH)!.payload.photo).toBe("case2");
    expect(await prisma.tradeInRequest.findUnique({ where: { id: 3 } })).toMatchObject({ photos: ["case2"] });
  });

  it("trade in: «Mening zakazlarim» da ko'rinadi va bekor qilinadi; eski tugmalar ta'sirsiz", async () => {
    calls = [];
    await text(CLIENT, "/my");
    expect(shown()).toContain("Trade In arizalari");
    expect(shown()).toContain("<b>#1</b> · iPhone 12 Pro 128GB · 🖼 2");
    expect(kbData(last("sendMessage", CLIENT)!.payload)).toContain("tx:1");
    calls = [];
    await cb(CLIENT, "tx:1");
    const edit = last("editMessageText", TCH)!.payload;
    expect(edit.text).toContain("Mijoz Trade In arizasini bekor qildi");
    expect(edit.reply_markup).toBeUndefined();
    expect((await prisma.tradeInRequest.findUnique({ where: { id: 1 } })).status).toBe("cancelled");
    calls = [];
    await cb(CLIENT, "tx:1");
    expect(alert()).toMatchObject({ show_alert: true });
    // boshqa mijoz bekor qila olmaydi
    await cb(CLIENT2, "tx:2");
    expect((await prisma.tradeInRequest.findUnique({ where: { id: 2 } })).status).toBe("new");
    // eskirgan tugmalar — boshidan
    calls = [];
    await cb(CLIENT, "ti:ok");
    expect(shown()).toContain("Tovar nomini yozing");
    await cb(CLIENT, "m");
  });

  it("trade in: telefonsiz mijozdan avval raqam so'raladi", async () => {
    await text(CLIENT4, "/start");
    await cb(CLIENT4, "lang:uz");
    calls = [];
    await text(CLIENT4, TI);
    expect(last("sendMessage", CLIENT4)!.payload.reply_markup.keyboard[0][0].request_contact).toBe(true);
    calls = [];
    await contact(CLIENT4);
    expect(shown()).toContain("Tovar nomini yozing");
  });

  it("trade in: bot kanalda huquqini yo'qotsa — adminga xabar, tugma yo'qoladi", async () => {
    const member = (status: string) => ({ status, user: { id: BOT_ID, is_bot: true, first_name: "Ama" } });
    calls = [];
    await send({
      my_chat_member: {
        chat: { id: TCH, type: "channel", title: "Trade In baholash" },
        from: user(ADMIN),
        date: 0,
        old_chat_member: member("administrator"),
        new_chat_member: member("left"),
      },
    });
    expect(last("sendMessage", ADMIN)!.payload.text).toContain("Trade In kanali");
    expect(last("sendMessage", ADMIN)!.payload.reply_markup).toBeUndefined();
    await text(CLIENT, "/start");
    expect(menuButtons()).not.toContain(TI);
    calls = [];
    await text(CLIENT, TI);
    expect(shown()).toContain("hozircha mavjud emas");
  });
});
