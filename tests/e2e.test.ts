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

    await prisma.$executeRawUnsafe(`TRUNCATE orders, join_requests, user_state, admins, groups, settings, users, channel_members, channel_events, nasiya_orders, nasiya_plans, nasiya_conditions RESTART IDENTITY CASCADE`);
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
  // ───────────── Nasiya ─────────────

  const NCH = -1005555555555; // nasiya kanali
  const CLIENT3 = 113; // telefonsiz yangi mijoz
  const nasiyaSvc = () => import("../src/services/nasiya.ts");
  const kbData = (p: any) => (p.reply_markup?.inline_keyboard ?? []).flat().map((b: any) => b.callback_data ?? b.url);

  it("nasiya: o'chiq bo'lsa ko'rinmaydi; kanal /link orqali ulanadi", async () => {
    calls = [];
    await text(CLIENT, "💳 Rasrochka (nasiya savdo)");
    expect(shown()).toContain("hozircha mavjud emas");

    await send({
      channel_post: {
        message_id: ++msgId,
        date: 0,
        chat: { id: NCH, type: "channel", title: "Nasiya sotuvchilar" },
        text: "/link",
        entities: [{ type: "bot_command", offset: 0, length: 5 }],
      },
    });
    expect(kbData(last("sendMessage", NCH)!.payload)).toContain("lkn");
    await cb(SELLER, "lkn", NCH);
    expect(alert().text).toContain("Faqat bot admini");
    await cb(ADMIN, "lkn", NCH);
    expect(last("sendMessage", ADMIN)!.payload.text).toContain("Nasiya zakazlari uchun ulandi");
    const { nasiyaConfig, nasiyaAvailability } = await nasiyaSvc();
    expect((await nasiyaConfig()).channel).toMatchObject({ chatId: BigInt(NCH), botIsAdmin: true });
    expect(await nasiyaAvailability()).toBe("disabled");

    calls = [];
    await text(CLIENT, "/start");
    expect(last("sendPhoto", CLIENT)!.payload.reply_markup.keyboard.flat().map((b: any) => b.text)).not.toContain("💳 Rasrochka (nasiya savdo)");
  });

  it("nasiya: admin yoqadi, shartlar va muddatlar — tugma paydo bo'ladi", async () => {
    const { setNasiyaEnabled, nasiyaAvailability } = await nasiyaSvc();
    await setNasiyaEnabled(true);
    expect(await nasiyaAvailability()).toBe("no_plans");
    await prisma.nasiyaPlan.createMany({
      data: [
        { months: 6, percent: 20 },
        { months: 3, percent: 10 },
        { months: 12, percent: 38, isActive: false },
      ],
    });
    await prisma.nasiyaCondition.createMany({
      data: [
        { text: "Pasport <shart>", sortOrder: 20 },
        { text: "18 yoshdan katta", sortOrder: 10 },
      ],
    });
    expect(await nasiyaAvailability()).toBe("ok");
    calls = [];
    await text(CLIENT, "/start");
    expect(last("sendPhoto", CLIENT)!.payload.reply_markup.keyboard.flat().map((b: any) => b.text)).toContain("💳 Rasrochka (nasiya savdo)");
  });

  it("nasiya: shartlar → tovar → narx → muddat → hisob → tasdiq → kanal", async () => {
    calls = [];
    await text(CLIENT, "💳 Nasiya");
    let txt = shown();
    expect(txt).toContain("Shartlar:");
    expect(txt.indexOf("<b>1.</b> 18 yoshdan katta")).toBeGreaterThan(0); // tartib raqami — admin belgilagan tartibda
    expect(txt).toContain("<b>2.</b> Pasport &lt;shart&gt;");
    await cb(CLIENT, "n:ok");
    expect(shown()).toContain("Qaysi tovarni");
    await text(CLIENT, "S");
    expect(shown()).toContain("2 dan 200");
    await text(CLIENT, "Samsung  S24");
    expect(shown()).toContain("Tovar narxini");
    await text(CLIENT, "besh million");
    expect(shown()).toContain("raqamlarda");
    await text(CLIENT, "5 000 000");
    expect(shown()).toContain("Boshlang'ich to'lov qilasizmi");
    expect(kbData(last("sendMessage", CLIENT)!.payload)).toEqual(["n:d0", "n:a", "m"]);
    calls = [];
    await cb(CLIENT, "n:d0");
    const terms = last("editMessageText", CLIENT)!.payload;
    expect(terms.text).toContain("Samsung S24");
    expect(terms.text).toContain("3 oy — oyiga <b>1 833 334 so'm</b>"); // 5 500 000 / 3
    expect(terms.text).toContain("6 oy — oyiga <b>1 000 000 so'm</b>"); // 6 000 000 / 6
    expect(terms.text).not.toContain("12 oy"); // o'chirilgan muddat ko'rinmaydi
    expect(terms.text.indexOf("3 oy")).toBeLessThan(terms.text.indexOf("6 oy"));
    expect(kbData(terms)).toEqual(expect.arrayContaining(["n:t:3", "n:t:6", "n:d", "n:a", "m"]));
    expect(terms.text).toContain("Boshlang'ich to'lov: <b>yo'q</b>");

    await cb(CLIENT, "n:t:12");
    expect(alert()).toMatchObject({ text: expect.stringContaining("o'zgardi"), show_alert: true });
    await cb(CLIENT, "n:t:6");
    txt = shown();
    expect(txt).toContain("Muddat: 6 oy");
    expect(txt).toContain("Ustama: 20% — 1 000 000 so'm");
    expect(txt).toContain("Jami to'lov: <b>6 000 000 so'm</b>");
    expect(txt).toContain("Oylik to'lov: <b>1 000 000 so'm</b> × 6 oy");
    expect(kbData(last("editMessageText", CLIENT)!.payload)).toEqual(["n:y", "n:b", "n:x"]);

    // admin shu orada foizni o'zgartirdi — mijoz yangi hisobni ko'rib, qayta tasdiqlaydi
    await prisma.nasiyaPlan.update({ where: { months: 6 }, data: { percent: 25 } });
    calls = [];
    await cb(CLIENT, "n:y");
    expect(alert().show_alert).toBe(true);
    expect(last("sendMessage", NCH)).toBeUndefined();
    expect(shown()).toContain("Ustama: 25% — 1 250 000 so'm");
    expect(shown()).toContain("Oylik to'lov: <b>1 041 667 so'm</b>");

    calls = [];
    await cb(CLIENT, "n:y");
    const post = last("sendMessage", NCH)!.payload;
    expect(post.text).toContain("Nasiya zakaz #1");
    expect(post.text).toContain("Samsung S24");
    expect(post.text).toContain("Narxi: 5 000 000 so'm");
    expect(post.text).toContain("6 oy (ustama 25%)");
    expect(post.text).toContain("Jami: 6 250 000 so'm");
    expect(post.text).toContain("Oylik to'lov: 1 041 667 so'm");
    expect(post.text).toContain(`+99890${CLIENT}0000`);
    expect(post.reply_markup.inline_keyboard).toEqual([[{ text: "📞 Mijoz bilan bog'lanish", url: `https://t.me/user${CLIENT}` }]]);
    expect(shown()).toContain("#1</b> nasiya arizangiz qabul qilindi");

    const o = await prisma.nasiyaOrder.findUnique({ where: { id: 1 } });
    expect(o).toMatchObject({ status: "new", amount: 5000000n, months: 6, percent: 25, total: 6250000n, monthly: 1041667n, channelChatId: BigInt(NCH) });
    expect(o.channelMessageId).toBeTruthy();
    expect(await prisma.userState.findUnique({ where: { userId: BigInt(CLIENT) } })).toBeNull();
  });

  it("nasiya: bekor qilish, takroriy ariza, eski tugma", async () => {
    // tasdiqlashdan oldin bekor qilish — hech narsa yuborilmaydi
    await text(CLIENT, "💳 Nasiya");
    await cb(CLIENT, "n:ok");
    await text(CLIENT, "Samsung S24");
    await text(CLIENT, "5000000");
    await cb(CLIENT, "n:d0");
    await cb(CLIENT, "n:t:6");
    calls = [];
    await cb(CLIENT, "n:x");
    expect(shown()).toContain("bekor qilindi");
    expect(last("sendMessage", NCH)).toBeUndefined();
    // eski xabardagi «Tasdiqlash» — holat yo'q, ariza yaratilmaydi
    await cb(CLIENT, "n:y");
    expect(await prisma.nasiyaOrder.count()).toBe(1);

    // xuddi shu tovar va summa 24 soat ichida — rad etiladi
    await text(CLIENT, "💳 Nasiya");
    await cb(CLIENT, "n:ok");
    await text(CLIENT, "samsung s24");
    await text(CLIENT, "5 mln");
    await cb(CLIENT, "n:d0");
    await cb(CLIENT, "n:t:3");
    calls = [];
    await cb(CLIENT, "n:y");
    expect(alert().text).toContain("24 soat");
    expect(await prisma.nasiyaOrder.count()).toBe(1);
    // tasdiqlash bosqichida yangi narx yozilsa — muddatlar qayta hisoblanadi
    await text(CLIENT, "3 000 000");
    expect(shown()).toContain("Boshlang'ich to'lov qilasizmi");
    await text(CLIENT, "0");
    expect(shown()).toContain("3 oy — oyiga <b>1 100 000 so'm</b>");
    await cb(CLIENT, "m");
  });

  it("nasiya: «Mening zakazlarim» da ko'rinadi va bekor qilinadi", async () => {
    calls = [];
    await text(CLIENT, "📋 Mening zakazlarim");
    expect(shown()).toContain("Nasiya arizalari");
    expect(shown()).toContain("Samsung S24 · 5 000 000");
    expect(shown()).toContain("6 oy · oyiga 1 041 667 so'm");
    expect(kbData(last("sendMessage", CLIENT)!.payload)).toContain("nx:1");

    await cb(CLIENT2, "nx:1"); // begona mijoz bekor qila olmaydi (CLIENT2 — rus tilida)
    expect(alert().text).toContain("не найден");
    calls = [];
    await cb(CLIENT, "nx:1");
    const edit = last("editMessageText", NCH)!.payload;
    expect(edit.text).toContain("bekor qildi");
    expect(edit.reply_markup).toBeUndefined();
    expect((await prisma.nasiyaOrder.findUnique({ where: { id: 1 } })).status).toBe("cancelled");
    await cb(CLIENT, "nx:1");
    expect(alert().text).toContain("topilmadi");
  });

  it("nasiya: summa chegarasi va «5 mln» yozuvi", async () => {
    const { setNasiyaLimits } = await nasiyaSvc();
    await setNasiyaLimits(1_000_000, 50_000_000);
    await text(CLIENT, "💳 Nasiya");
    await cb(CLIENT, "n:ok");
    await text(CLIENT, "MacBook Air");
    await text(CLIENT, "500 000");
    expect(shown()).toContain("1 000 000 so'mdan boshlanadi");
    await text(CLIENT, "60 mln");
    expect(shown()).toContain("50 000 000 so'm");
    await text(CLIENT, "12,5 mln");
    expect(shown()).toContain("Narxi: <b>12 500 000 so'm</b>");
    await setNasiyaLimits(0, 0);
    await cb(CLIENT, "m");
  });

  it("nasiya: shartlardan keyin taxminiy hisob yo'q; kalkulyator → jadval → shu hisob bilan ariza", async () => {
    calls = [];
    await text(CLIENT, "💳 Rasrochka (nasiya savdo)");
    let txt = shown();
    expect(txt).toContain("Shartlar:");
    expect(txt).not.toContain("Taxminiy");
    expect(txt).not.toContain("oyiga");
    expect(kbData(last("sendMessage", CLIENT)!.payload)).toEqual(["n:ok", "n:c", "m"]);

    await cb(CLIENT, "n:c");
    expect(shown()).toContain("Nasiya kalkulyatori");
    await text(CLIENT, "qimmat");
    expect(shown()).toContain("raqamlarda");
    calls = [];
    await text(CLIENT, "1 000 000");
    txt = shown();
    expect(txt).toContain("3 oy — oyiga <b>366 667 so'm</b>");
    expect(txt).toContain("muddatni tanlang");
    let kb = kbData(last("sendMessage", CLIENT)!.payload);
    expect(kb).toEqual(expect.arrayContaining(["n:ct:3", "n:ct:6", "n:c", "n", "m"]));
    expect(kb).not.toContain("n:cy");

    await cb(CLIENT, "n:ct:12");
    expect(alert()).toMatchObject({ text: expect.stringContaining("o'zgardi"), show_alert: true });
    await cb(CLIENT, "n:ct:3");
    txt = shown();
    expect(txt).toContain("3 oylik to'lov jadvali");
    expect(txt).toContain("Jami: <b>1 100 000 so'm</b>");
    expect(txt).toContain("1-oy — 366 667 so'm");
    expect(txt).toContain("3-oy — 366 666 so'm"); // yig'indi aniq jamiga teng
    kb = kbData(last("editMessageText", CLIENT)!.payload);
    expect(kb).toContain("n:cy");
    expect(last("editMessageText", CLIENT)!.payload.reply_markup.inline_keyboard[0][0].text).toBe("✅ 3 oy");

    // jadval ochiq turganda yangi narx — tanlangan muddat saqlanadi
    await text(CLIENT, "2 mln");
    expect(shown()).toContain("Jami: <b>2 200 000 so'm</b>");
    expect(shown()).toContain("1-oy — 733 334 so'm");

    await cb(CLIENT, "n:cy");
    expect(shown()).toContain("Qaysi tovarni");
    expect(kbData(last("editMessageText", CLIENT)!.payload)).toContain("n:cb");
    await text(CLIENT, "Redmi Note 13");
    txt = shown();
    expect(txt).toContain("Redmi Note 13");
    expect(txt).toContain("Narxi: 2 000 000 so'm");
    expect(txt).toContain("Muddat: 3 oy");
    calls = [];
    await cb(CLIENT, "n:y");
    expect(last("sendMessage", NCH)!.payload.text).toContain("Redmi Note 13");
    expect(await prisma.nasiyaOrder.findFirst({ where: { product: "Redmi Note 13" } })).toMatchObject({ amount: 2000000n, months: 3, total: 2200000n });

    // shartlar yo'q — kirish ekrani: «Ariza berish» va kalkulyator
    const conds = await prisma.nasiyaCondition.findMany();
    await prisma.nasiyaCondition.deleteMany();
    calls = [];
    await text(CLIENT, "💳 Rasrochka (nasiya savdo)");
    expect(shown()).not.toContain("Shartlar:");
    expect(last("sendMessage", CLIENT)!.payload.reply_markup.inline_keyboard[0][0].text).toBe("📝 Ariza berish");
    await prisma.nasiyaCondition.createMany({ data: conds.map(({ text, sortOrder }) => ({ text, sortOrder })) });
    await cb(CLIENT, "m");
  });

  it("nasiya: boshlang'ich to'lov — ixtiyoriy summa, admin eng kam foizi, kalkulyatorda ham", async () => {
    await text(CLIENT, "💳 Rasrochka (nasiya savdo)");
    await cb(CLIENT, "n:ok");
    await text(CLIENT, "Galaxy S24 Ultra");
    await text(CLIENT, "10 000 000");
    await text(CLIENT, "ko'p");
    expect(shown()).toContain("raqamlarda");
    await text(CLIENT, "10 mln");
    expect(shown()).toContain("narxidan (10 000 000 so'm) kam");
    calls = [];
    await text(CLIENT, "2 000 000");
    let txt = shown();
    expect(txt).toContain("Boshlang'ich to'lov: <b>2 000 000 so'm</b>");
    expect(txt).toContain("Nasiyaga qoladi: <b>8 000 000 so'm</b>");
    expect(txt).toContain("3 oy — oyiga <b>2 933 334 so'm</b>"); // (8 000 000 + 10%) / 3
    await cb(CLIENT, "n:t:3");
    txt = shown();
    expect(txt).toContain("Boshlang'ich to'lov: 2 000 000 so'm");
    expect(txt).toContain("Nasiyaga qoladi: 8 000 000 so'm");
    expect(txt).toContain("Ustama: 10% — 800 000 so'm");
    expect(txt).toContain("Jami to'lov: <b>10 800 000 so'm</b>");
    expect(txt).toContain("Oylik to'lov: <b>2 933 334 so'm</b> × 3 oy");

    // admin shu orada eng kam boshlang'ich to'lovni 30% qildi — tasdiqlashda qayta so'raladi
    const { setNasiyaMinDown } = await nasiyaSvc();
    await setNasiyaMinDown(30);
    calls = [];
    await cb(CLIENT, "n:y");
    expect(alert()).toMatchObject({ text: expect.stringContaining("kamida 3 000 000"), show_alert: true });
    expect(shown()).toContain("kamida <b>3 000 000 so'm</b> (30%)");
    expect(kbData(last("editMessageText", CLIENT)!.payload)).toEqual(["n:dm", "n:a", "m"]);
    await cb(CLIENT, "n:d0"); // eski tugma: boshlang'ich to'lovsiz endi mumkin emas
    expect(alert().show_alert).toBe(true);
    await cb(CLIENT, "n:dm");
    await cb(CLIENT, "n:t:6");
    calls = [];
    await cb(CLIENT, "n:y");
    const post = last("sendMessage", NCH)!.payload.text;
    expect(post).toContain("Boshlang'ich to'lov: 3 000 000 so'm");
    expect(post).toContain("Jami: 11 750 000 so'm"); // 3 000 000 + 7 000 000 × 1.25
    expect(post).toContain("Oylik to'lov: 1 458 334 so'm");
    expect(await prisma.nasiyaOrder.findFirst({ where: { product: "Galaxy S24 Ultra" } })).toMatchObject({
      amount: 10000000n,
      downPayment: 3000000n,
      total: 11750000n,
      monthly: 1458334n,
    });

    // kirish ekrani: eng kam boshlang'ich to'lov eslatmasi
    calls = [];
    await text(CLIENT, "💳 Rasrochka (nasiya savdo)");
    expect(shown()).toContain("narxning kamida 30%");

    // kalkulyator: avtomatik eng kam boshlang'ich, o'zgartirish mumkin
    await cb(CLIENT, "n:c");
    await text(CLIENT, "1 000 000");
    expect(shown()).toContain("Boshlang'ich to'lov: <b>300 000 so'm</b>");
    await cb(CLIENT, "n:ct:3");
    expect(shown()).toContain("1-oy — 256 667 so'm"); // 700 000 × 1.1 / 3
    expect(shown()).toContain("Jami: <b>1 070 000 so'm</b>");
    await cb(CLIENT, "n:cd");
    expect(shown()).toContain("kamida <b>300 000 so'm</b>");
    await text(CLIENT, "100 000");
    expect(shown()).toContain("kamida 300 000 so'm");
    await text(CLIENT, "500 000");
    expect(shown()).toContain("1-oy — 183 334 so'm"); // 500 000 × 1.1 / 3, muddat saqlangan
    await setNasiyaMinDown(0);
    await cb(CLIENT, "n:cd");
    await cb(CLIENT, "n:d0");
    expect(shown()).toContain("Boshlang'ich to'lov: <b>yo'q</b>");
    expect(shown()).toContain("1-oy — 366 667 so'm");
    await cb(CLIENT, "m");
  });

  it("nasiya: telefonsiz mijozdan avval raqam so'raladi, keyin shartlar", async () => {
    await text(CLIENT3, "/start");
    await cb(CLIENT3, "lang:uz");
    calls = [];
    await text(CLIENT3, "💳 Nasiya");
    expect(last("sendMessage", CLIENT3)!.payload.reply_markup.keyboard[0][0].request_contact).toBe(true);
    calls = [];
    await contact(CLIENT3);
    const saved = calls.find((c) => c.method === "sendMessage" && c.payload.text === "✅ Raqam saqlandi")!.payload;
    expect(saved.reply_markup.keyboard.flat().map((b: any) => b.text)).toContain("💳 Rasrochka (nasiya savdo)");
    expect(shown()).toContain("Shartlar:");
  });

  it("nasiya: bot kanalda huquqini yo'qotsa — adminga xabar, mijozga «mavjud emas»", async () => {
    calls = [];
    const member = (status: string) => ({ status, user: { id: BOT_ID, is_bot: true, first_name: "Ama" } });
    await send({
      my_chat_member: {
        chat: { id: NCH, type: "channel", title: "Nasiya sotuvchilar" },
        from: user(ADMIN),
        date: 0,
        old_chat_member: member("administrator"),
        new_chat_member: member("left"),
      },
    });
    expect(last("sendMessage", ADMIN)!.payload.text).toContain("nasiya kanali");
    expect(last("sendMessage", ADMIN)!.payload.reply_markup).toBeUndefined(); // bo'lim tanlash taklif qilinmaydi
    await text(CLIENT, "💳 Nasiya");
    expect(shown()).toContain("hozircha mavjud emas");
    const { setNasiyaBotAdmin } = await nasiyaSvc();
    await setNasiyaBotAdmin(true);
  });
});
