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
    const api = { banChatMember: async (_c: number, u: number) => void banned.push(u), unbanChatMember: async () => true };
    app = createPanel({ api: api as any, botUsername: "test_bot" });

    await prisma.$executeRawUnsafe(`TRUNCATE orders, join_requests, user_state, admins, groups, settings, users, channel_members, channel_events RESTART IDENTITY CASCADE`);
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
});
