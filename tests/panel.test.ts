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
      getFile: async (fileId: string) => ({ file_id: fileId, file_unique_id: "u", file_path: fileId === "gone" ? undefined : `photos/${fileId}.jpg` }),
      sendPhoto: async (chat: number, photo: unknown, o: { caption?: string } = {}) => {
        if (chat === 503) throw blockedErr();
        sent.push({ chat, kind: "photo", text: o.caption, photo });
        return { message_id: 1, photo: [{ file_id: "small" }, { file_id: "FILE_ID_BIG" }] };
      },
    };
    app = createPanel({ api: api as any, botUsername: "test_bot" });

    await prisma.$executeRawUnsafe(`TRUNCATE orders, join_requests, user_state, admins, groups, settings, users, channel_members, channel_events, broadcasts, nasiya_orders, nasiya_plans, nasiya_conditions, nasiya_companies, tradein_requests RESTART IDENTITY CASCADE`);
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
  it("nasiya: kompaniyalar — qo'shish, muddat/foizlar, shartlar, chegaralar, kanal, arizalar", async () => {
    const flashOf = (res: Response) => decodeURIComponent(res.headers.get("location") ?? "");
    const view = async (path: string) => (await (await get(path)).text()).replaceAll("&#39;", "'");
    const svc = await import("../src/services/nasiya.ts");
    let page = await view("/nasiya");
    expect(page).toContain("Nasiya kompaniyasi qo'shish"); // bo'sh ro'yxatda — qo'shish kartasi

    // kompaniya qo'shish: o'ng tarafdan ochiladigan oyna, barcha maydonlar bir yo'la
    expect(page).toContain('<dialog class="drawer" id="new-company"');
    expect(page).toContain('name="months"');
    expect(page).toContain('name="condition"');
    const create = (f: Array<[string, string]>) =>
      app.request(`${ORIGIN}/nasiya/companies`, {
        method: "POST",
        headers: { cookie, origin: ORIGIN, "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams(f).toString(),
      });
    expect(flashOf(await create([["name", "   "], ["months", "6"], ["percent", "20"]]))).toContain("/nasiya?new=1&err=");
    expect(flashOf(await create([["name", "X"]]))).toContain("Kamida bitta muddat");
    expect(flashOf(await create([["name", "X"], ["months", "6"], ["percent", ""]]))).toContain("err=6 oy:");
    expect(flashOf(await create([["name", "X"], ["months", "6"], ["percent", "1"], ["months", "6"], ["percent", "2"]]))).toContain("ikki marta");
    expect(flashOf(await create([["name", "X"], ["months", "6"], ["percent", "1"], ["min", "9 000"], ["max", "1 000"]]))).toContain("err=");
    expect(flashOf(await create([["name", "X"], ["months", "6"], ["percent", "1"], ["down", "95"]]))).toContain("err=");
    expect(await prisma.nasiyaCompany.count()).toBe(0);
    // to'liq: muddatlar (bo'sh qator tashlanadi), chegaralar, shartlar, yoqilgan
    const res = await create([
      ["name", "  Alif   Nasiya "], ["active", "1"],
      ["months", "6"], ["percent", "12,5"], ["months", ""], ["percent", ""], ["months", "3"], ["percent", "10"],
      ["min", "500 000"], ["max", ""], ["down", "10"],
      ["condition", "Pasport kerak"], ["condition", "  "], ["condition", "18 yosh"],
    ]);
    expect(flashOf(res)).toContain("ok=«Alif Nasiya» yaratildi");
    const alif = await svc.getCompany((await prisma.nasiyaCompany.findFirst({ where: { name: "Alif Nasiya" } })).id);
    expect(res.headers.get("location")).toContain(`/nasiya/companies/${alif!.id}`);
    expect(alif).toMatchObject({ isActive: true, minAmount: 500000n, maxAmount: 0n, minDownPercent: 10 });
    expect(alif!.plans.map((p: any) => [p.months, p.percent])).toEqual([[3, 10], [6, 12.5]]);
    expect(alif!.conditions.map((x: any) => x.text)).toEqual(["Pasport kerak", "18 yosh"]);
    // yoqilmagan holda yaratish
    await create([["name", "Uzum <Nasiya>"], ["months", "12"], ["percent", "40"]]);
    const uzum = await prisma.nasiyaCompany.findFirst({ where: { name: "Uzum <Nasiya>" } });
    expect(uzum.isActive).toBe(false);
    await prisma.nasiyaCompany.update({ where: { id: uzum.id }, data: { isActive: true } });
    await prisma.nasiyaPlan.deleteMany({ where: { companyId: { in: [alif!.id, uzum.id] } } });
    await prisma.nasiyaCondition.deleteMany({ where: { companyId: alif!.id } });
    await prisma.nasiyaCompany.update({ where: { id: alif!.id }, data: { minAmount: 0n, minDownPercent: 0 } });
    page = await view("/nasiya");
    expect(page).toContain("Alif Nasiya");
    expect(page).toContain("Muddat yo'q");
    const A = `/nasiya/companies/${alif!.id}`;
    const U = `/nasiya/companies/${uzum.id}`;

    page = await view(A);
    expect(page).toContain("Kompaniya kanali");
    expect(page).toContain("ulanmagan");
    expect(page).toContain("Faol muddat yo'q");

    // muddatlar — har bir kompaniyada alohida
    expect(flashOf(await post(`${A}/plans`, { months: "6", percent: "12,5" }))).toContain("ok=6 oy — 12.5%");
    expect(flashOf(await post(`${A}/plans`, { months: "6", percent: "20" }))).toContain("allaqachon bor");
    expect(flashOf(await post(`${A}/plans`, { months: "0", percent: "20" }))).toContain("err=");
    expect(flashOf(await post(`${A}/plans`, { months: "3", percent: "-5" }))).toContain("err=");
    expect(flashOf(await post(`${A}/plans`, { months: "3", percent: "abc" }))).toContain("err=");
    expect(flashOf(await post(`${A}/plans`, { months: "3", percent: "" }))).toContain("err=");
    await post(`${A}/plans`, { months: "3", percent: "10" });
    expect(flashOf(await post(`${U}/plans`, { months: "6", percent: "30" }))).toContain("ok="); // boshqa kompaniyada 6 oy — mumkin
    const six = await prisma.nasiyaPlan.findFirst({ where: { companyId: alif!.id, months: 6 } });
    expect(six.percent).toBe(12.5);
    await post(`${A}/plans/${six.id}`, { percent: "20" });
    expect((await prisma.nasiyaPlan.findUnique({ where: { id: six.id } })).percent).toBe(20);
    // boshqa kompaniya manzili orqali o'zgartirib bo'lmaydi
    expect(flashOf(await post(`${U}/plans/${six.id}`, { percent: "99" }))).toContain("err=Topilmadi");
    expect((await prisma.nasiyaPlan.findUnique({ where: { id: six.id } })).percent).toBe(20);
    await post(`${A}/plans/${six.id}/toggle`, {});
    expect((await prisma.nasiyaPlan.findUnique({ where: { id: six.id } })).isActive).toBe(false);
    await post(`${A}/plans/${six.id}/toggle`, {});
    page = await view(A);
    expect(page).toContain("1 200 000 / <b>200 000</b> so'm"); // 1 000 000 × 1.2 / 6

    // shartlar: qo'shish, tartib, tahrirlash, o'chirish
    await post(`${A}/conditions`, { text: "Pasport kerak" });
    await post(`${A}/conditions`, { text: "<b>18</b> yoshdan katta" });
    await post(`${U}/conditions`, { text: "Uzum sharti" });
    expect(flashOf(await post(`${A}/conditions`, { text: "   " }))).toContain("err=");
    const [c1, c2] = await prisma.nasiyaCondition.findMany({ where: { companyId: alif!.id }, orderBy: { id: "asc" } });
    await post(`${A}/conditions/${c2.id}/move`, { dir: "up" });
    expect((await svc.getCompany(alif!.id))!.conditions.map((x: any) => x.id)).toEqual([c2.id, c1.id]);
    await post(`${A}/conditions/${c1.id}`, { text: "Pasport va ID karta" });
    expect((await prisma.nasiyaCondition.findUnique({ where: { id: c1.id } })).text).toBe("Pasport va ID karta");
    page = await view(A);
    expect(page).toContain("&lt;b&gt;18&lt;/b&gt; yoshdan katta");
    expect(page).not.toContain("Uzum sharti");
    expect(flashOf(await post(`${U}/conditions/${c1.id}/delete`, {}))).toContain("err=");
    await post(`${A}/conditions/${c1.id}/delete`, {});
    expect(await prisma.nasiyaCondition.count({ where: { companyId: alif!.id } })).toBe(1);

    // narx chegarasi va eng kam boshlang'ich to'lov
    expect(flashOf(await post(`${A}/limits`, { min: "5 000 000", max: "1 000 000", down: "0" }))).toContain("err=");
    expect(flashOf(await post(`${A}/limits`, { min: "abc", max: "", down: "0" }))).toContain("err=");
    expect(flashOf(await post(`${A}/limits`, { min: "", max: "", down: "95" }))).toContain("err=");
    await post(`${A}/limits`, { min: "1 000 000", max: "", down: "20,5" });
    expect(await prisma.nasiyaCompany.findUnique({ where: { id: alif!.id } })).toMatchObject({ minAmount: 1000000n, maxAmount: 0n, minDownPercent: 20.5 });

    // yoqish: kanal yo'q — ogohlantiradi, mijozlarga ko'rinmaydi
    expect(flashOf(await post("/nasiya/toggle", {}))).toContain("err=Yoqildi, lekin");
    expect(await svc.nasiyaAvailability()).toBe("no_companies");
    await svc.setCompanyChannel(alif!.id, { chatId: -100777n, title: "Alif kanali", link: "https://t.me/+n" });
    expect(await svc.nasiyaAvailability()).toBe("ok");
    expect((await svc.readyCompanies()).map((x: any) => x.id)).toEqual([alif!.id]);
    page = await view("/nasiya");
    expect(page).toContain("1 ta kompaniya taklifi solishtiriladi");
    expect(page).toContain("Alif kanali");
    expect(page).toContain("Uzum &lt;Nasiya&gt;");
    // kompaniyani o'chirish (yashirish) va tartib
    await post(`${A}/toggle`, {});
    expect(await svc.nasiyaAvailability()).toBe("no_companies");
    await post(`${A}/toggle`, {});
    await post(`${U}/move`, { dir: "up" });
    expect((await svc.listCompanies()).map((x: any) => x.id)).toEqual([uzum.id, alif!.id]);
    // nomini o'zgartirish
    await post(A, { name: "Alif" });
    expect((await prisma.nasiyaCompany.findUnique({ where: { id: alif!.id } })).name).toBe("Alif");
    await post(`${A}/channel/unlink`, {});
    expect((await prisma.nasiyaCompany.findUnique({ where: { id: alif!.id } })).channelChatId).toBeNull();
    expect(flashOf(await post("/nasiya/toggle", {}))).toContain("o'chirildi");
    expect(await svc.nasiyaEnabled()).toBe(false);

    // arizalar (kompaniya bo'yicha filtr) va mijoz sahifasi
    const base = { userId: 501n, phone: "+998901112233", amount: 5000000n, downPayment: 1000000n, months: 6, percent: 20, total: 5800000n, monthly: 800000n };
    await prisma.nasiyaOrder.create({ data: { ...base, companyId: alif!.id, companyName: "Alif", product: "Galaxy S24" } });
    await prisma.nasiyaOrder.create({ data: { ...base, companyId: uzum.id, companyName: "Uzum <Nasiya>", product: "Redmi 13" } });
    const list = await view("/nasiya/orders");
    expect(list).toContain("Galaxy S24");
    expect(list).toContain("Redmi 13");
    expect(list).toContain("5 800 000");
    expect(list).toContain("1 000 000"); // boshlang'ich to'lov
    const onlyAlif = await view(`/nasiya/orders?company=${alif!.id}`);
    expect(onlyAlif).toContain("Galaxy S24");
    expect(onlyAlif).not.toContain("Redmi 13");
    expect(await view("/nasiya/orders?status=cancelled")).toContain("Ariza yo'q");
    expect(await (await get("/clients/501")).text()).toContain("Nasiya arizalari (2)");

    // kompaniyani o'chirib tashlash: muddat/shartlar o'chadi, arizalar nomi bilan qoladi
    await post(`${U}/delete`, {});
    expect(await prisma.nasiyaCompany.count({ where: { id: uzum.id } })).toBe(0);
    expect(await prisma.nasiyaPlan.count({ where: { companyId: uzum.id } })).toBe(0);
    expect(await prisma.nasiyaOrder.findFirst({ where: { product: "Redmi 13" } })).toMatchObject({ companyId: null, companyName: "Uzum <Nasiya>" });
    expect(await view("/nasiya/orders")).toContain("Uzum &lt;Nasiya&gt;");
    expect(flashOf(await post(`${U}/plans`, { months: "3", percent: "1" }))).toContain("err=Kompaniya topilmadi");

    // boshqa saytdan o'zgartirib bo'lmaydi
    expect((await post("/nasiya/toggle", {}, "https://evil.example")).status).toBe(403);
  });

  it("trade in: yoqish, kanal holati, arizalar ro'yxati, ariza sahifasi va rasm", async () => {
    const svc = await import("../src/services/tradein.ts");
    const flashOf = (res: Response) => decodeURIComponent(res.headers.get("location") ?? "");
    const view = async (path: string) => (await (await get(path)).text()).replaceAll("&#39;", "'");
    let page = await view("/tradein");
    expect(page).toContain("Arizalar kanali");
    expect(page).toContain("ulanmagan");
    expect(page).toContain("@test_bot");

    // kanalsiz yoqilsa — ogohlantirish
    expect(flashOf(await post("/tradein/toggle", {}))).toContain("err=");
    expect(await svc.tradeinEnabled()).toBe(true);
    await svc.setTradeinChannel({ chatId: -100900n, title: "Trade In <baholash>", link: "https://t.me/+ti" });
    page = await view("/tradein");
    expect(page).toContain("Trade In &lt;baholash&gt;");
    expect(page).toContain("Mijozlar botda");
    expect(await svc.tradeinAvailability()).toBe("ok");

    await prisma.tradeInRequest.create({ data: { userId: 501n, product: "iPhone 12 <Pro>", condition: "Ideal\nbatareya 90%", photos: ["p1", "gone"], phone: "+998901112233", channelChatId: -100900n, channelMessageId: 55 } });
    await prisma.tradeInRequest.create({ data: { userId: 501n, product: "Galaxy S21", condition: "Ekrani singan", phone: "+998901112233", status: "cancelled" } });
    const list = await view("/tradein/requests");
    expect(list).toContain("iPhone 12 &lt;Pro&gt;");
    expect(list).toContain("Galaxy S21");
    expect(await view("/tradein/requests?status=new")).not.toContain("Galaxy S21");
    expect(await view("/tradein/requests?q=singan")).not.toContain("iPhone 12");

    const one = await view("/tradein/1");
    expect(one).toContain("Rasmlar (2)");
    expect(one).toContain("/tradein/1/photo/1");
    expect(one).toContain("https://t.me/c/900/55");
    expect((await get("/tradein/99")).status).toBe(404);
    expect(await (await get("/clients/501")).text()).toContain("Trade In arizalari (2)");

    // rasm Telegramdan olib beriladi
    const realFetch = globalThis.fetch;
    let asked = "";
    globalThis.fetch = (async (url: string) => {
      asked = String(url);
      return new Response(new Uint8Array([1, 2, 3]), { headers: { "content-type": "image/jpeg" } });
    }) as typeof fetch;
    try {
      const img = await get("/tradein/1/photo/0");
      expect(img.status).toBe(200);
      expect(img.headers.get("content-type")).toBe("image/jpeg");
      expect(asked).toContain("/photos/p1.jpg");
      expect((await get("/tradein/1/photo/1")).status).toBe(404); // file_path yo'q
      expect((await get("/tradein/1/photo/5")).status).toBe(404);
    } finally {
      globalThis.fetch = realFetch;
    }

    expect(flashOf(await post("/tradein/channel/unlink", {}))).toContain("uzildi");
    expect(await svc.tradeinChannel()).toBeNull();
    expect(flashOf(await post("/tradein/toggle", {}))).toContain("o'chirildi");
    expect(await svc.tradeinEnabled()).toBe(false);
    expect((await post("/tradein/toggle", {}, "https://evil.example")).status).toBe(403);
  });
});
