/**
 * Web panel testi: haqiqiy PostgreSQL, Telegram API soxta.
 * TEST_DATABASE_URL=postgres://... npm run test:e2e
 */
import { beforeAll, describe, expect, it } from "vitest";

const DB = process.env.TEST_DATABASE_URL;

describe.skipIf(!DB)("web panel", () => {
  let app: any;
  let prisma: any;
  let cookie = "";
  const banned: number[] = [];
  const sent: Array<{ chat: number; kind: string; text?: string; photo?: unknown }> = [];
  const ORIGIN = "http://localhost";

  const get = (path: string) => app.request(`${ORIGIN}${path}`, { headers: { cookie } });
  const post = (path: string, form: Record<string, string>, origin = ORIGIN) =>
    app.request(`${ORIGIN}${path}`, {
      method: "POST",
      headers: { cookie, origin, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(form).toString(),
    });

  beforeAll(async () => {
    process.env.DATABASE_URL = DB;
    process.env.BOT_TOKEN ??= "123456:TEST_TOKEN_TEST_TOKEN_TEST";
    process.env.PANEL_PASSWORD = "test-parol-123";
    ({ prisma } = await import("../src/db.ts"));
    const { createPanel } = await import("../src/panel/server.ts");
    const { GrammyError } = await import("grammy");
    const blockedErr = () => new GrammyError("x", { ok: false, error_code: 403, description: "Forbidden: bot was blocked by the user" }, "sendMessage", {});
    const api = {
      banChatMember: async (_c: number, u: number) => void banned.push(u),
      unbanChatMember: async () => true,
      sendMessage: async (chat: number, text: string) => {
        if (chat === 503) throw blockedErr();
        sent.push({ chat, kind: "text", text });
        return { message_id: 1 };
      },
      sendPhoto: async (chat: number, photo: unknown, o: { caption?: string } = {}) => {
        if (chat === 503) throw blockedErr();
        sent.push({ chat, kind: "photo", text: o.caption, photo });
        return { message_id: 1, photo: [{ file_id: "small" }, { file_id: "FILE_ID_BIG" }] };
      },
    };
    app = createPanel({ api: api as any, botUsername: "test_bot" });

    await prisma.$executeRawUnsafe(`TRUNCATE orders, join_requests, user_state, admins, groups, settings, users, channel_members, channel_events, broadcasts, nasiya_orders, nasiya_plans, nasiya_conditions RESTART IDENTITY CASCADE`);
    await prisma.$executeRawUnsafe(`DELETE FROM categories WHERE slug NOT IN ('smartfon','noutbuk','aksessuar','gadjet')`);
    await prisma.user.create({ data: { id: 501n, fullName: "Ali Valiyev", username: "alivali", phone: "+998901112233", lang: "uz", source: "ig" } });
    await prisma.user.create({ data: { id: 502n, fullName: "Sotuvchi", username: "seller" } });
    await prisma.group.create({ data: { categoryId: 1, chatId: -100500n, title: "Sotuvchilar", inviteLink: "x", isPublic: false } });
    await prisma.order.create({ data: { userId: 501n, categoryId: 1, product: "iPhone 15", phone: "+998901112233" } });
    await prisma.channelMember.createMany({
      data: [
        { chatId: -100500n, userId: 501n, fullName: "Ali Valiyev", username: "alivali", status: "member", isActive: true, joinedAt: new Date() },
        { chatId: -100500n, userId: 777n, fullName: "Chiqqan Odam", status: "left", isActive: false, joinedAt: new Date(), leftAt: new Date() },
      ],
    });
    await prisma.channelEvent.createMany({
      data: [
        { chatId: -100500n, userId: 501n, fullName: "Ali Valiyev", username: "alivali", kind: "join", inviteLink: "sotuvchilar-smartfon" },
        { chatId: -100500n, userId: 777n, fullName: "Chiqqan Odam", kind: "leave" },
      ],
    });
  });

  it("kirishsiz sahifalar yopiq, noto'g'ri parol rad etiladi", async () => {
    expect((await get("/clients")).headers.get("location")).toBe("/login");
    expect((await post("/clients/501/ban", { banned: "1" })).status).toBe(401);
    const bad = await post("/login", { password: "xato" });
    expect(bad.headers.get("location")).toContain("err=");
    expect(bad.headers.get("set-cookie")).toBeNull();
  });

  it("parol bilan kiradi", async () => {
    const res = await post("/login", { password: "test-parol-123" });
    expect(res.status).toBe(303);
    cookie = res.headers.get("set-cookie")!.split(";")[0]!;
    expect(cookie).toMatch(/^oga_panel=/);
    const home = await (await get("/")).text();
    expect(home).toContain("Bosh sahifa");
    expect(home).toContain("Mijozlar (raqam ulashgan)");
  });

  it("soxta cookie bilan kirib bo'lmaydi", async () => {
    const res = await app.request(`${ORIGIN}/`, { headers: { cookie: "oga_panel=9999999999.abc" } });
    expect(res.headers.get("location")).toBe("/login");
  });

  it("boshqa saytdan POST (CSRF) rad etiladi", async () => {
    const res = await post("/clients/501/ban", { banned: "1" }, "https://evil.example");
    expect(res.status).toBe(403);
    expect((await prisma.user.findUnique({ where: { id: 501n } })).isBanned).toBe(false);
  });

  it("nginx + HTTPS orqasida (domen) ham ishlaydi", async () => {
    const res = await app.request("http://panel.example.uz/login", {
      method: "POST",
      headers: { host: "panel.example.uz", origin: "https://panel.example.uz", "x-forwarded-proto": "https", "content-type": "application/x-www-form-urlencoded" },
      body: "password=test-parol-123",
    });
    expect(res.status).toBe(303);
    expect(res.headers.get("set-cookie")).toContain("Secure");
  });

  it("mijozlar ro'yxati, qidiruv va mijoz sahifasi", async () => {
    const list = await (await get("/clients")).text();
    expect(list).toContain("Ali Valiyev");
    expect(list).not.toContain(">Sotuvchi<"); // raqam ulashmagan — «Mijozlar»da emas
    expect(await (await get("/clients?f=all")).text()).toContain("Sotuvchi");
    expect(await (await get("/clients?q=1112233")).text()).toContain("Ali Valiyev");
    expect(await (await get("/clients?q=yoqodam")).text()).toContain("Hech kim topilmadi");
    const one = await (await get("/clients/501")).text();
    expect(one).toContain("iPhone 15");
    expect(one).toContain("https://t.me/alivali");
  });

  it("HTML injeksiyadan himoya", async () => {
    await prisma.user.update({ where: { id: 501n }, data: { fullName: "<script>alert(1)</script>" } });
    const page = await (await get("/clients")).text();
    expect(page).not.toContain("<script>alert(1)");
    expect(page).toContain("&lt;script&gt;");
    await prisma.user.update({ where: { id: 501n }, data: { fullName: "Ali Valiyev" } });
  });

  it("mijozni bloklash va blokdan chiqarish", async () => {
    const res = await post("/clients/501/ban", { banned: "1" });
    expect(res.headers.get("location")).toContain("/clients/501");
    expect((await prisma.user.findUnique({ where: { id: 501n } })).isBanned).toBe(true);
    expect(banned).toEqual([501]);
    expect(await (await get("/clients?f=banned")).text()).toContain("Ali Valiyev");
    await post("/clients/501/ban", { banned: "0" });
    expect((await prisma.user.findUnique({ where: { id: 501n } })).isBanned).toBe(false);
  });

  it("kategoriya qo'shish, tahrirlash, tartib, yashirish, o'chirish", async () => {
    const add = await post("/categories", { emoji: "📺", nameUz: "Televizorlar", nameUzCyrl: "", nameRu: "Телевизоры", slug: "" });
    expect(add.status).toBe(303);
    const tv = await prisma.category.findUnique({ where: { slug: "televizorlar" } });
    expect(tv.nameUzCyrl).toBe("Televizorlar");
    expect(tv.nameRu).toBe("Телевизоры");

    expect((await post("/categories", { nameUz: "Boshqa", slug: "televizorlar" })).status).toBe(400);
    expect((await post("/categories", { nameUz: "" })).status).toBe(400);

    const list = await (await get("/categories")).text();
    expect(list).toContain("https://t.me/test_bot?start=ig_cat_televizorlar");
    expect(list).toContain("ulanmagan");

    await post(`/categories/${tv.id}`, { emoji: "📺", nameUz: "TV", nameUzCyrl: "ТВ", nameRu: "ТВ", slug: "tv" });
    expect((await prisma.category.findUnique({ where: { id: tv.id } })).slug).toBe("tv");

    await post(`/categories/${tv.id}/move`, { dir: "up" });
    const order = (await prisma.category.findMany({ orderBy: { sortOrder: "asc" } })).map((x: any) => x.slug);
    expect(order.slice(-2)).toEqual(["tv", "gadjet"]);

    await post(`/categories/${tv.id}/toggle`, {});
    expect((await prisma.category.findUnique({ where: { id: tv.id } })).isActive).toBe(false);
    const { categories } = await import("../src/services/catalog.ts");
    expect((await categories()).map((x: any) => x.slug)).not.toContain("tv");

    // zakazi bor kategoriya o'chmaydi
    await post(`/categories/1/delete`, {});
    expect(await prisma.category.findUnique({ where: { id: 1 } })).not.toBeNull();
    await post(`/categories/${tv.id}/delete`, {});
    expect(await prisma.category.findUnique({ where: { id: tv.id } })).toBeNull();
  });

  it("zakazlar ro'yxati va filtr", async () => {
    expect(await (await get("/orders")).text()).toContain("iPhone 15");
    expect(await (await get("/orders?status=sold")).text()).toContain("Zakaz yo'q");
  });

  it("kanal a'zolari: hodisalar, kanaldagilar, chiqib ketganlar", async () => {
    const home = await (await get("/")).text();
    expect(home).toContain("Kanal faolligi");
    expect(home).toContain("Chiqqan Odam");

    const ev = await (await get("/members")).text();
    expect(ev).toContain("Qo&#39;shildi");
    expect(ev).toContain("Chiqib ketdi");
    expect(ev).toContain("sotuvchilar-smartfon");
    expect(ev).toContain('href="/clients/501"'); // botdagi mijozga havola

    const active = await (await get("/members?tab=active")).text();
    expect(active).toContain("Ali Valiyev");
    expect(active).not.toContain("Chiqqan Odam");

    const left = await (await get("/members?tab=left")).text();
    expect(left).toContain("Chiqqan Odam");
    expect(left).not.toContain("Ali Valiyev");

    expect(await (await get("/members?q=yoqodam")).text()).toContain("Hali hodisa yo'q");
    expect(await (await get("/members?ch=-100500&tab=active")).text()).toContain("Ali Valiyev");
    expect(await (await get("/clients/501")).text()).toContain("kanalda");
  });

  it("ommaviy xabar: matn, rasm, bloklaganlar va bloklanganlar", async () => {
    await prisma.user.create({ data: { id: 503n, fullName: "Bloklagan", lang: "uz" } });
    await prisma.user.create({ data: { id: 504n, fullName: "Banlangan", isBanned: true } });
    const wait = async (id: number) => {
      for (let i = 0; i < 100; i++) {
        const b = await prisma.broadcast.findUnique({ where: { id } });
        if (b.status !== "sending") return b;
        await new Promise((r) => setTimeout(r, 50));
      }
      throw new Error("broadcast tugamadi");
    };
    const multipart = (fields: Record<string, string | Blob>) => {
      const fd = new FormData();
      for (const [k, v] of Object.entries(fields)) v instanceof Blob ? fd.append(k, v, "aksiya.jpg") : fd.append(k, v);
      return app.request(`${ORIGIN}/broadcasts`, { method: "POST", headers: { cookie, origin: ORIGIN }, body: fd });
    };

    const pageHtml = await (await get("/broadcasts")).text();
    expect(pageHtml).toContain("Yangi xabar");
    expect(pageHtml).toContain("Hali xabar yuborilmagan");

    // bo'sh xabar va noto'g'ri fayl rad etiladi
    expect((await multipart({ text: "", audience: "all" })).headers.get("location")).toContain("err=");
    expect((await multipart({ text: "x", audience: "all", photo: new Blob(["abc"], { type: "text/plain" }) })).headers.get("location")).toContain("err=");
    expect((await multipart({ text: "y".repeat(1100), audience: "all", photo: new Blob(["\xff\xd8"], { type: "image/jpeg" }) })).headers.get("location")).toContain("err=");
    expect(await prisma.broadcast.count()).toBe(0);

    // matn — barcha foydalanuvchilarga (banlangan 504 dan tashqari)
    const r1 = await multipart({ text: "🔥 −15% chegirma", audience: "all" });
    expect(r1.status).toBe(303);
    const b1 = await wait((await prisma.broadcast.findFirst({ orderBy: { id: "desc" } })).id);
    expect(b1.status).toBe("done");
    expect(b1.total).toBe(3);
    expect(b1.sent).toBe(2);
    expect(b1.blocked).toBe(1);
    expect(sent.map((x) => x.chat).sort()).toEqual([501, 502]);
    expect((await prisma.user.findUnique({ where: { id: 503n } })).botBlocked).toBe(true);

    // rasm bilan — faqat mijozlarga (raqam ulashgan: 501); 503 endi o'tkazib yuboriladi
    sent.length = 0;
    await multipart({ text: "Yangi iPhone keldi", audience: "clients", photo: new Blob(["\xff\xd8\xff"], { type: "image/jpeg" }) });
    const b2 = await wait((await prisma.broadcast.findFirst({ orderBy: { id: "desc" } })).id);
    expect(b2.status).toBe("done");
    expect(b2.sent).toBe(1);
    expect(b2.photoFileId).toBe("FILE_ID_BIG");
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ chat: 501, kind: "photo", text: "Yangi iPhone keldi" });

    const hist = await (await get("/broadcasts")).text();
    expect(hist).toContain("Yangi iPhone keldi");
    expect(hist).toContain("Yuborildi");

    // boshqa saytdan yuborib bo'lmaydi
    const evil = await app.request(`${ORIGIN}/broadcasts`, {
      method: "POST",
      headers: { cookie, origin: "https://evil.example", "content-type": "application/x-www-form-urlencoded" },
      body: "text=spam&audience=all",
    });
    expect(evil.status).toBe(403);
  });
  it("nasiya: yoqish, muddat va foizlar, shartlar, summa chegarasi, arizalar", async () => {
    const flashOf = (res: Response) => decodeURIComponent(res.headers.get("location") ?? "");
    const view = async (path: string) => (await (await get(path)).text()).replaceAll("&#39;", "'");
    let page = await view("/nasiya");
    expect(page).toContain("Nasiya kanali");
    expect(page).toContain("ulanmagan");
    expect(page).toContain("Faol muddat yo'q");

    // muddatlar
    expect(flashOf(await post("/nasiya/plans", { months: "6", percent: "12,5" }))).toContain("ok=6 oy — 12.5%");
    expect(flashOf(await post("/nasiya/plans", { months: "6", percent: "20" }))).toContain("allaqachon bor");
    expect(flashOf(await post("/nasiya/plans", { months: "0", percent: "20" }))).toContain("err=");
    expect(flashOf(await post("/nasiya/plans", { months: "3", percent: "-5" }))).toContain("err=");
    expect(flashOf(await post("/nasiya/plans", { months: "3", percent: "abc" }))).toContain("err=");
    await post("/nasiya/plans", { months: "3", percent: "10" });
    const six = await prisma.nasiyaPlan.findUnique({ where: { months: 6 } });
    expect(six.percent).toBe(12.5);
    await post(`/nasiya/plans/${six.id}`, { percent: "20" });
    expect((await prisma.nasiyaPlan.findUnique({ where: { months: 6 } })).percent).toBe(20);
    await post(`/nasiya/plans/${six.id}/toggle`, {});
    expect((await prisma.nasiyaPlan.findUnique({ where: { months: 6 } })).isActive).toBe(false);
    await post(`/nasiya/plans/${six.id}/toggle`, {});
    page = await view("/nasiya");
    expect(page).toContain("1 200 000 / <b>200 000</b> so'm"); // 1 000 000 × 1.2 / 6

    // shartlar: qo'shish, tartib, tahrirlash, o'chirish
    await post("/nasiya/conditions", { text: "Pasport kerak" });
    await post("/nasiya/conditions", { text: "<b>18</b> yoshdan katta" });
    expect(flashOf(await post("/nasiya/conditions", { text: "   " }))).toContain("err=");
    const [c1, c2] = await prisma.nasiyaCondition.findMany({ orderBy: { id: "asc" } });
    await post(`/nasiya/conditions/${c2.id}/move`, { dir: "up" });
    const { listConditions } = await import("../src/services/nasiya.ts");
    expect((await listConditions()).map((x: any) => x.id)).toEqual([c2.id, c1.id]);
    await post(`/nasiya/conditions/${c1.id}`, { text: "Pasport va ID karta" });
    expect((await prisma.nasiyaCondition.findUnique({ where: { id: c1.id } })).text).toBe("Pasport va ID karta");
    page = await view("/nasiya");
    expect(page).toContain("&lt;b&gt;18&lt;/b&gt; yoshdan katta");
    await post(`/nasiya/conditions/${c1.id}/delete`, {});
    expect(await prisma.nasiyaCondition.count()).toBe(1);

    // namuna tovarlar: standart 2 ta → tahrirlash, qo'shish, o'chirish
    const { listExamples } = await import("../src/services/nasiya.ts");
    page = await view("/nasiya");
    expect(page).toContain("Namuna tovarlar");
    expect(page).toContain("Samsung Galaxy A55");
    expect(flashOf(await post("/nasiya/examples/0", { name: "Redmi 13", price: "abc" }))).toContain("err=");
    await post("/nasiya/examples/0", { name: "  Redmi   13 ", price: "2 500 000" });
    expect((await listExamples())[0]).toEqual({ name: "Redmi 13", price: 2_500_000 });
    await post("/nasiya/examples", { name: "MacBook Air", price: "15000000" });
    expect((await listExamples()).map((x) => x.name)).toEqual(["Redmi 13", "iPhone 15 128GB", "MacBook Air"]);
    expect(flashOf(await post("/nasiya/examples", { name: "", price: "1" }))).toContain("err=");
    expect(flashOf(await post("/nasiya/examples/9/delete", {}))).toContain("err=");
    await post("/nasiya/examples/1/delete", {});
    await post("/nasiya/examples/0/delete", {});
    await post("/nasiya/examples/0/delete", {});
    expect(await listExamples()).toEqual([]); // hammasi o'chirilsa — standartlar qaytmaydi
    expect(await view("/nasiya")).toContain("Namuna yo'q");

    // summa chegarasi
    expect(flashOf(await post("/nasiya/limits", { min: "5 000 000", max: "1 000 000" }))).toContain("err=");
    expect(flashOf(await post("/nasiya/limits", { min: "abc", max: "" }))).toContain("err=");
    await post("/nasiya/limits", { min: "1 000 000", max: "" });
    const { nasiyaConfig, nasiyaAvailability } = await import("../src/services/nasiya.ts");
    expect(await nasiyaConfig()).toMatchObject({ minAmount: 1_000_000, maxAmount: 0 });

    // yoqish: kanal yo'q — ogohlantiradi, mijozlarga ko'rinmaydi
    expect(flashOf(await post("/nasiya/toggle", {}))).toContain("err=Yoqildi, lekin");
    expect(await nasiyaAvailability()).toBe("no_channel");
    const { setNasiyaChannel } = await import("../src/services/nasiya.ts");
    await setNasiyaChannel({ chatId: -100777n, title: "Nasiya sotuvchilar", link: "https://t.me/+n" });
    expect(await nasiyaAvailability()).toBe("ok");
    page = await view("/nasiya");
    expect(page).toContain("Mijozlar botda «💳 Rasrochka (nasiya savdo)» tugmasini ko'radi");
    expect(page).toContain("Nasiya sotuvchilar");
    await post("/nasiya/channel/unlink", {});
    expect((await nasiyaConfig()).channel).toBeNull();
    expect(flashOf(await post("/nasiya/toggle", {}))).toContain("o'chirildi");
    expect((await nasiyaConfig()).enabled).toBe(false);

    // arizalar va mijoz sahifasi
    await prisma.nasiyaOrder.create({
      data: { userId: 501n, product: "Galaxy S24", phone: "+998901112233", amount: 5000000n, months: 6, percent: 20, total: 6000000n, monthly: 1000000n },
    });
    const list = await view("/nasiya/orders");
    expect(list).toContain("Galaxy S24");
    expect(list).toContain("6 000 000");
    expect(await view("/nasiya/orders?status=cancelled")).toContain("Ariza yo'q");
    expect(await (await get("/clients/501")).text()).toContain("Nasiya arizalari (1)");

    // boshqa saytdan o'zgartirib bo'lmaydi
    expect((await post("/nasiya/toggle", {}, "https://evil.example")).status).toBe(403);
  });
});
