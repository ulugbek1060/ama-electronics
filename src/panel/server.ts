/**
 * Web panel: mijozlar, kategoriyalar va zakazlarni boshqarish.
 * Bot bilan bitta jarayonda ishlaydi (kesh va Telegram API umumiy).
 * Kirish — PANEL_PASSWORD; sessiya HMAC bilan imzolangan cookie'da.
 */
import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { serve, type ServerType } from "@hono/node-server";
import type { Api } from "grammy";
import { Hono, type Context } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { csrf } from "hono/csrf";
import { html } from "hono/html";
import { HTTPException } from "hono/http-exception";
import { config } from "../config.ts";
import { prisma } from "../db.ts";
import type { OrderStatus, Prisma } from "../generated/prisma/client.ts";
import { logger } from "../logger.ts";
import { invalidateCatalog } from "../services/catalog.ts";
import { startOfTashkentDay } from "../services/orders.ts";
import { setBanned } from "../services/users.ts";
import { icon, type IconName } from "./icons.ts";
import { flash, fmtDate, heading, page, STATUS_LABEL, statusBadge } from "./layout.ts";

const COOKIE = "oga_panel";
const SESSION_TTL = 7 * 24 * 3600; // soniya
const PAGE_SIZE = 50;

type Deps = { api: Api; botUsername: string };

// ───────────── Sessiya ─────────────

const secret = config.PANEL_SECRET ?? createHash("sha256").update(`panel:${config.BOT_TOKEN}`).digest("hex");
const sign = (v: string) => createHmac("sha256", secret).update(v).digest("base64url");

function makeSession(): string {
  const exp = String(Math.floor(Date.now() / 1000) + SESSION_TTL);
  return `${exp}.${sign(exp)}`;
}

function validSession(v: string | undefined): boolean {
  if (!v) return false;
  const [exp, sig] = v.split(".");
  if (!exp || !sig || Number(exp) < Date.now() / 1000) return false;
  const a = Buffer.from(sig);
  const b = Buffer.from(sign(exp));
  return a.length === b.length && timingSafeEqual(a, b);
}

function passwordOk(input: string): boolean {
  const a = createHash("sha256").update(input).digest();
  const b = createHash("sha256").update(config.PANEL_PASSWORD ?? "").digest();
  return Boolean(config.PANEL_PASSWORD) && timingSafeEqual(a, b);
}

/** Parolni taxmin qilishdan himoya: IP bo'yicha 15 daqiqada 5 ta xato. */
const failures = new Map<string, { n: number; at: number }>();
function clientIp(c: Context): string {
  return c.req.header("x-forwarded-for")?.split(",")[0]?.trim() || c.env?.incoming?.socket?.remoteAddress || "?";
}
function blocked(ip: string): boolean {
  const f = failures.get(ip);
  if (f && Date.now() - f.at > 15 * 60_000) failures.delete(ip);
  return (failures.get(ip)?.n ?? 0) >= 5;
}

// ───────────── Yordamchilar ─────────────

const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
const back = (c: Context, url: string, msg: string, kind: "ok" | "err" = "ok") =>
  c.redirect(`${url}${url.includes("?") ? "&" : "?"}${kind}=${encodeURIComponent(msg)}`, 303);
const flashFrom = (c: Context) => (c.req.query("err") ? flash(c.req.query("err"), "err") : flash(c.req.query("ok")));

function toSlug(s: string): string {
  return s
    .toLowerCase()
    .replace(/[ʻʼ’'`]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32);
}

function pager(c: Context, pageNo: number, total: number) {
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  if (pages === 1) return "";
  const url = (p: number) => {
    const u = new URL(c.req.url);
    u.searchParams.set("page", String(p));
    return `${u.pathname}${u.search}`;
  };
  return html`<div class="pager">
    ${pageNo > 1 ? html`<a class="btn" href="${url(pageNo - 1)}">${icon("chevronLeft")}Oldingi</a>` : ""}
    <span class="muted small">${pageNo} / ${pages} · jami ${total}</span>
    ${pageNo < pages ? html`<a class="btn" href="${url(pageNo + 1)}">Keyingi${icon("chevronRight")}</a>` : ""}
  </div>`;
}

// ───────────── Ilova ─────────────

export function createPanel({ api, botUsername }: Deps): Hono {
  const app = new Hono();

  // POST so'rovlar faqat panelning o'z sahifalaridan. Nginx (HTTPS) orqasida ham ishlashi uchun
  // protokolni emas, faqat domenni solishtiramiz: https://panel.uz ≡ Host: panel.uz
  app.use(
    csrf({
      origin: (origin, c) => {
        try {
          return new URL(origin).host === (c.req.header("host") ?? new URL(c.req.url).host);
        } catch {
          return false;
        }
      },
    }),
  );
  app.use(async (c, next) => {
    c.header("X-Frame-Options", "DENY");
    c.header("Referrer-Policy", "same-origin");
    c.header("X-Content-Type-Options", "nosniff");
    await next();
  });

  // ── Kirish ──
  app.get("/login", (c) =>
    c.html(
      page(
        "Kirish",
        "",
        html`<div class="card login">
          <h1>${icon("cart", 22)}<span>Oga panel</span></h1>
          ${flashFrom(c)}
          <form method="post" action="/login" class="form">
            <label>Parol <input type="password" name="password" autofocus required></label>
            <button class="primary">${icon("lock")}Kirish</button>
          </form>
        </div>`,
        { bare: true },
      ),
    ),
  );

  app.post("/login", async (c) => {
    const ip = clientIp(c);
    if (blocked(ip)) return back(c, "/login", "Juda ko'p urinish. 15 daqiqadan so'ng qayta urinib ko'ring.", "err");
    const body = await c.req.parseBody();
    if (!passwordOk(str(body.password))) {
      const f = failures.get(ip) ?? { n: 0, at: Date.now() };
      failures.set(ip, { n: f.n + 1, at: Date.now() });
      logger.warn({ ip }, "panel login failed");
      return back(c, "/login", "Parol noto'g'ri", "err");
    }
    failures.delete(ip);
    setCookie(c, COOKIE, makeSession(), {
      httpOnly: true,
      sameSite: "Strict",
      path: "/",
      maxAge: SESSION_TTL,
      secure: new URL(c.req.url).protocol === "https:" || c.req.header("x-forwarded-proto") === "https",
    });
    return c.redirect("/", 303);
  });

  app.get("/health", (c) => c.text("ok"));

  app.use(async (c, next) => {
    if (validSession(getCookie(c, COOKIE))) return next();
    return c.req.method === "GET" ? c.redirect("/login") : c.text("Unauthorized", 401);
  });

  app.post("/logout", (c) => {
    deleteCookie(c, COOKIE, { path: "/" });
    return c.redirect("/login", 303);
  });

  // ── Bosh sahifa ──
  app.get("/", async (c) => {
    const today = startOfTashkentDay();
    const week = new Date(Date.now() - 7 * 24 * 3600_000);
    const [clients, clientsToday, banned, orders, ordersToday, ordersWeek, byStatus, byCat, cats, bySource] = await Promise.all([
      prisma.user.count({ where: { phone: { not: null } } }),
      prisma.user.count({ where: { phone: { not: null }, createdAt: { gte: today } } }),
      prisma.user.count({ where: { isBanned: true } }),
      prisma.order.count(),
      prisma.order.count({ where: { createdAt: { gte: today } } }),
      prisma.order.count({ where: { createdAt: { gte: week } } }),
      prisma.order.groupBy({ by: ["status"], _count: true }),
      prisma.order.groupBy({ by: ["categoryId"], _count: true, where: { createdAt: { gte: week } } }),
      prisma.category.findMany(),
      prisma.user.groupBy({ by: ["source"], _count: true, where: { phone: { not: null } } }),
    ]);
    const catName = new Map(cats.map((x) => [x.id, x.nameUz]));
    const max = Math.max(1, ...byCat.map((b) => b._count));
    const maxSrc = Math.max(1, ...bySource.map((b) => b._count));
    const stat = (ic: IconName, n: number, l: string) =>
      html`<div class="card stat">${icon(ic, 20)}<div><div class="n">${n}</div><div class="l">${l}</div></div></div>`;
    return c.html(
      page(
        "Bosh sahifa",
        "/",
        html`${heading("dashboard", "Bosh sahifa")}
        <div class="grid">
          ${stat("users", clients, "Mijozlar (raqam ulashgan)")} ${stat("userPlus", clientsToday, "Bugun yangi mijozlar")}
          ${stat("calendar", ordersToday, "Bugungi zakazlar")} ${stat("trending", ordersWeek, "7 kunlik zakazlar")}
          ${stat("package", orders, "Jami zakazlar")} ${stat("ban", banned, "Bloklanganlar")}
        </div>
        <div class="grid" style="margin-top:12px">
          <div class="card">
            <h2 class="h2i" style="margin-top:0">${icon("chart")}Kategoriyalar bo'yicha (7 kun)</h2>
            <div class="bars">
              ${byCat.length
                ? byCat
                    .sort((a, b) => b._count - a._count)
                    .map(
                      (b) =>
                        html`<div><span class="k">${catName.get(b.categoryId) ?? b.categoryId}</span><span class="b" style="width:${Math.round((b._count / max) * 200)}px"></span><span class="num">${b._count}</span></div>`,
                    )
                : html`<span class="muted">Hali zakaz yo'q</span>`}
            </div>
          </div>
          <div class="card">
            <h2 class="h2i" style="margin-top:0">${icon("globe")}Mijozlar qayerdan kelgan</h2>
            <div class="bars">
              ${bySource
                .sort((a, b) => b._count - a._count)
                .map(
                  (b) =>
                    html`<div><span class="k">${b.source ?? "to'g'ridan-to'g'ri"}</span><span class="b" style="width:${Math.round((b._count / maxSrc) * 200)}px"></span><span class="num">${b._count}</span></div>`,
                )}
            </div>
          </div>
          <div class="card">
            <h2 class="h2i" style="margin-top:0">${icon("package")}Zakaz holatlari</h2>
            ${byStatus.map((s) => html`<div class="row" style="justify-content:space-between;margin:6px 0">${statusBadge(s.status)}<b>${s._count}</b></div>`)}
          </div>
        </div>`,
      ),
    );
  });

  // ── Mijozlar ──
  app.get("/clients", async (c) => {
    const q = str(c.req.query("q")).replace(/^@/, "");
    const filter = c.req.query("f") ?? "clients";
    const pageNo = Math.max(1, Number(c.req.query("page")) || 1);
    const and: Prisma.UserWhereInput[] = [];
    if (filter === "clients") and.push({ phone: { not: null } });
    if (filter === "banned") and.push({ isBanned: true });
    if (q) {
      const or: Prisma.UserWhereInput[] = [
        { fullName: { contains: q, mode: "insensitive" } },
        { username: { contains: q, mode: "insensitive" } },
      ];
      const digits = q.replace(/\D/g, "");
      if (digits.length >= 3) or.push({ phone: { contains: digits } });
      if (/^\d{5,15}$/.test(q)) or.push({ id: BigInt(q) });
      and.push({ OR: or });
    }
    const where: Prisma.UserWhereInput = { AND: and };
    const [total, users] = await Promise.all([
      prisma.user.count({ where }),
      prisma.user.findMany({
        where,
        orderBy: { createdAt: "desc" },
        skip: (pageNo - 1) * PAGE_SIZE,
        take: PAGE_SIZE,
        include: { _count: { select: { orders: true } } },
      }),
    ]);
    const tab = (f: string, label: string) =>
      html`<a class="btn ${filter === f ? "primary" : ""}" href="/clients?f=${f}${q ? `&q=${encodeURIComponent(q)}` : ""}">${label}</a>`;
    return c.html(
      page(
        "Mijozlar",
        "/clients",
        html`${heading("users", "Mijozlar")}
        ${flashFrom(c)}
        <div class="toolbar">
          ${tab("clients", "Mijozlar")} ${tab("all", "Barcha foydalanuvchilar")} ${tab("banned", "Bloklanganlar")}
          <span class="spacer" style="flex:1"></span>
          <form class="row" method="get" action="/clients">
            <input type="hidden" name="f" value="${filter}">
            <input name="q" value="${q}" placeholder="Ism, @username, telefon yoki ID" size="30">
            <button>${icon("search")}Qidirish</button>
          </form>
        </div>
        <div class="scroll"><table>
          <tr><th>Ism</th><th>Username</th><th>Telefon</th><th>Til</th><th>Manba</th><th class="num">Zakazlar</th><th>Qo'shilgan</th><th></th></tr>
          ${users.map(
            (u) => html`<tr>
              <td><a href="/clients/${String(u.id)}">${u.fullName || String(u.id)}</a>
                ${u.isBanned ? html` <span class="tag red">bloklangan</span>` : ""}</td>
              <td>${u.username ? html`<a href="https://t.me/${u.username}" target="_blank" rel="noopener">@${u.username}</a>` : html`<span class="muted">—</span>`}</td>
              <td>${u.phone ?? html`<span class="muted">—</span>`}</td>
              <td class="small">${u.lang ?? "—"}</td>
              <td class="small">${u.source ?? "—"}</td>
              <td class="num">${u._count.orders}</td>
              <td class="small muted">${fmtDate(u.createdAt)}</td>
              <td><a class="btn" href="/clients/${String(u.id)}">Ochish</a></td>
            </tr>`,
          )}
          ${users.length ? "" : html`<tr><td colspan="8" class="muted">Hech kim topilmadi</td></tr>`}
        </table></div>
        ${pager(c, pageNo, total)}`,
      ),
    );
  });

  app.get("/clients/:id{[0-9]+}", async (c) => {
    const id = BigInt(c.req.param("id"));
    const u = await prisma.user.findUnique({
      where: { id },
      include: { orders: { orderBy: { createdAt: "desc" }, take: 100, include: { category: true } } },
    });
    if (!u) return c.html(page("Topilmadi", "/clients", html`<h1>Foydalanuvchi topilmadi</h1><a class="btn" href="/clients">${icon("arrowLeft")}Mijozlar</a>`), 404);
    const profile = u.username ? `https://t.me/${u.username}` : u.phone ? `https://t.me/+${u.phone.replace(/\D/g, "")}` : "";
    return c.html(
      page(
        u.fullName,
        "/clients",
        html`<p><a class="btn" href="/clients">${icon("arrowLeft")}Mijozlar</a></p>
        <h1>${u.fullName || String(u.id)} ${u.isBanned ? html`<span class="tag red">bloklangan</span>` : ""}</h1>
        ${flashFrom(c)}
        <div class="grid">
          <div class="card">
            <div class="muted small">Telegram ID</div><div><code>${String(u.id)}</code></div>
            <div class="muted small" style="margin-top:8px">Username</div><div>${u.username ? `@${u.username}` : "—"}</div>
            <div class="muted small" style="margin-top:8px">Telefon</div><div>${u.phone ?? "—"}</div>
          </div>
          <div class="card">
            <div class="muted small">Til</div><div>${u.lang ?? "—"}</div>
            <div class="muted small" style="margin-top:8px">Manba</div><div>${u.source ?? "—"}</div>
            <div class="muted small" style="margin-top:8px">Qo'shilgan / oxirgi faollik</div><div>${fmtDate(u.createdAt)} · ${fmtDate(u.lastSeenAt)}</div>
          </div>
          <div class="card row" style="align-content:center">
            ${profile ? html`<a class="btn primary" href="${profile}" target="_blank" rel="noopener">${icon("send")}Telegramda ochish</a>` : ""}
            <form method="post" action="/clients/${String(u.id)}/ban" class="inline">
              <input type="hidden" name="banned" value="${u.isBanned ? "0" : "1"}">
              ${u.isBanned
                ? html`<button>${icon("checkCircle")}Blokdan chiqarish</button>`
                : html`<button class="danger" onclick="return confirm('Bloklansinmi? U zakaz bera olmaydi va sotuvchi kanallaridan chiqariladi.')">${icon("ban")}Bloklash</button>`}
            </form>
          </div>
        </div>
        <h2>Zakazlar (${u.orders.length})</h2>
        <div class="scroll"><table>
          <tr><th>#</th><th>Kategoriya</th><th>Mahsulot</th><th>Holat</th><th>Sana</th></tr>
          ${u.orders.map(
            (o) => html`<tr><td>${o.id}</td><td>${o.category.nameUz}</td><td>${o.product}</td>
              <td>${statusBadge(o.status)}</td><td class="small muted">${fmtDate(o.createdAt)}</td></tr>`,
          )}
          ${u.orders.length ? "" : html`<tr><td colspan="5" class="muted">Zakaz yo'q</td></tr>`}
        </table></div>`,
      ),
    );
  });

  app.post("/clients/:id{[0-9]+}/ban", async (c) => {
    const id = BigInt(c.req.param("id"));
    const banned = str((await c.req.parseBody()).banned) === "1";
    if (!(await prisma.user.findUnique({ where: { id } }))) return back(c, "/clients", "Topilmadi", "err");
    await setBanned(api, id, banned);
    return back(c, `/clients/${id}`, banned ? "Bloklandi" : "Blokdan chiqarildi");
  });

  // ── Kategoriyalar ──
  app.get("/categories", async (c) => {
    const cats = await prisma.category.findMany({
      orderBy: [{ sortOrder: "asc" }, { id: "asc" }],
      include: { groups: true, _count: { select: { orders: true } } },
    });
    return c.html(
      page(
        "Kategoriyalar",
        "/categories",
        html`${heading("folder", "Kategoriyalar")}
        ${flashFrom(c)}
        <div class="toolbar"><a class="btn primary" href="/categories/new">${icon("plus")}Yangi kategoriya</a>
          <span class="muted small">Kanal ulash: botni sotuvchilar kanaliga admin qiling — bot sizga bo'lim tanlashni yuboradi (yoki kanalda <code>/link</code>).</span></div>
        <div class="scroll"><table>
          <tr><th></th><th>Nomi</th><th>Kanal</th><th class="num">Zakazlar</th><th>Holat</th><th>Instagram havolasi</th><th></th></tr>
          ${cats.map((x, i) => {
            const g = x.groups[0];
            const link = `https://t.me/${botUsername}?start=ig_cat_${x.slug}`;
            return html`<tr>
              <td><div class="row" style="flex-wrap:nowrap;gap:4px">
                <form method="post" action="/categories/${x.id}/move" class="inline"><input type="hidden" name="dir" value="up"><button class="icon-only" title="Yuqoriga" aria-label="Yuqoriga" ${i === 0 ? "disabled" : ""}>${icon("arrowUp")}</button></form>
                <form method="post" action="/categories/${x.id}/move" class="inline"><input type="hidden" name="dir" value="down"><button class="icon-only" title="Pastga" aria-label="Pastga" ${i === cats.length - 1 ? "disabled" : ""}>${icon("arrowDown")}</button></form>
              </div></td>
              <td><b>${x.nameUz}</b><div class="small muted">${x.nameUzCyrl} · ${x.nameRu} · <code style="white-space:nowrap">${x.slug}</code></div></td>
              <td>${g
                ? html`${g.title} ${g.botIsAdmin ? "" : html`<span class="tag red">bot admin emas</span>`}`
                : html`<span class="tag red">ulanmagan</span>`}</td>
              <td class="num">${x._count.orders}</td>
              <td>${x.isActive ? html`<span class="tag green">ko'rinadi</span>` : html`<span class="tag">yashirin</span>`}</td>
              <td><span class="row" style="flex-wrap:nowrap;gap:6px">${icon("link", 14)}<code>${link}</code></span></td>
              <td><div class="row" style="flex-wrap:nowrap">
                <a class="btn" href="/categories/${x.id}/edit">${icon("pencil")}Tahrirlash</a>
                <form method="post" action="/categories/${x.id}/toggle" class="inline"><button>${x.isActive ? html`${icon("eyeOff")}Yashirish` : html`${icon("eye")}Ko'rsatish`}</button></form>
              </div></td>
            </tr>`;
          })}
          ${cats.length ? "" : html`<tr><td colspan="7" class="muted">Kategoriya yo'q</td></tr>`}
        </table></div>`,
      ),
    );
  });

  type CatForm = { emoji: string; nameUz: string; nameUzCyrl: string; nameRu: string; slug: string };
  const catForm = (title: string, action: string, v: CatForm, err?: string, extra: unknown = "") =>
    page(
      title,
      "/categories",
      html`<p><a class="btn" href="/categories">${icon("arrowLeft")}Kategoriyalar</a></p>
      ${heading(title.startsWith("Yangi") ? "plus" : "pencil", title)}
      ${flash(err, "err")}
      <form method="post" action="${action}" class="card form">
        <label>Telegram botdagi belgi (emoji, ixtiyoriy) <input name="emoji" value="${v.emoji}" maxlength="8"></label>
        <label>Nomi (o'zbekcha, lotin) * <input name="nameUz" value="${v.nameUz}" required maxlength="60" placeholder="Televizorlar"></label>
        <label>Номи (ўзбекча, кирилл) <input name="nameUzCyrl" value="${v.nameUzCyrl}" maxlength="60" placeholder="Бўш қолса — лотинчаси"></label>
        <label>Название (русский) <input name="nameRu" value="${v.nameRu}" maxlength="60" placeholder="Пусто — как на узбекском"></label>
        <label>Slug (havola uchun, lotin harflar) <input name="slug" value="${v.slug}" maxlength="32" pattern="[a-z0-9-]{2,32}" placeholder="Bo'sh qolsa — nomidan"></label>
        <div class="row"><button class="primary">${icon("checkCircle")}Saqlash</button><a class="btn" href="/categories">Bekor qilish</a></div>
      </form>
      ${extra}`,
    );

  function readCat(body: Record<string, unknown>): { v: CatForm; err?: string } {
    const nameUz = str(body.nameUz);
    const v: CatForm = {
      emoji: str(body.emoji).slice(0, 8),
      nameUz,
      nameUzCyrl: str(body.nameUzCyrl) || nameUz,
      nameRu: str(body.nameRu) || nameUz,
      slug: str(body.slug).toLowerCase() || toSlug(nameUz),
    };
    if (!nameUz || nameUz.length > 60) return { v, err: "Nomini kiriting (60 belgigacha)" };
    if (!/^[a-z0-9-]{2,32}$/.test(v.slug)) return { v, err: "Slug: 2–32 ta kichik lotin harf, raqam yoki «-»" };
    return { v };
  }

  app.get("/categories/new", (c) =>
    c.html(catForm("Yangi kategoriya", "/categories", { emoji: "", nameUz: "", nameUzCyrl: "", nameRu: "", slug: "" })),
  );

  app.post("/categories", async (c) => {
    const { v, err } = readCat(await c.req.parseBody());
    if (err) return c.html(catForm("Yangi kategoriya", "/categories", v, err), 400);
    if (await prisma.category.findUnique({ where: { slug: v.slug } })) {
      return c.html(catForm("Yangi kategoriya", "/categories", v, "Bu slug band, boshqasini yozing"), 400);
    }
    const max = await prisma.category.aggregate({ _max: { sortOrder: true } });
    await prisma.category.create({ data: { ...v, sortOrder: (max._max.sortOrder ?? 0) + 10 } });
    invalidateCatalog();
    return back(c, "/categories", `«${v.nameUz}» qo'shildi. Endi uning kanaliga botni admin qiling.`);
  });

  app.get("/categories/:id{[0-9]+}/edit", async (c) => {
    const x = await prisma.category.findUnique({ where: { id: Number(c.req.param("id")) }, include: { _count: { select: { orders: true } } } });
    if (!x) return back(c, "/categories", "Topilmadi", "err");
    return c.html(catForm(`Tahrirlash: ${x.nameUz}`, `/categories/${x.id}`, x, undefined, deleteBlock(x.id, x._count.orders)));
  });

  const deleteBlock = (id: number, orders: number) =>
    html`<h2>O'chirish</h2>
    <div class="card">
      ${orders
        ? html`<p class="muted">Bu kategoriyada ${orders} ta zakaz bor, shuning uchun o'chirib bo'lmaydi. Uni «Yashirish» mumkin — mijozlarga ko'rinmaydi.</p>`
        : html`<form method="post" action="/categories/${id}/delete" class="inline">
            <button class="danger" onclick="return confirm('Kategoriya butunlay o\\'chirilsinmi?')">${icon("trash")}O'chirish</button>
          </form>`}
    </div>`;

  app.post("/categories/:id{[0-9]+}", async (c) => {
    const id = Number(c.req.param("id"));
    const x = await prisma.category.findUnique({ where: { id }, include: { _count: { select: { orders: true } } } });
    if (!x) return back(c, "/categories", "Topilmadi", "err");
    const { v, err } = readCat(await c.req.parseBody());
    const title = `Tahrirlash: ${x.nameUz}`;
    const extra = deleteBlock(id, x._count.orders);
    if (err) return c.html(catForm(title, `/categories/${id}`, v, err, extra), 400);
    const clash = await prisma.category.findUnique({ where: { slug: v.slug } });
    if (clash && clash.id !== id) return c.html(catForm(title, `/categories/${id}`, v, "Bu slug band, boshqasini yozing", extra), 400);
    await prisma.category.update({ where: { id }, data: v });
    invalidateCatalog();
    const note = v.slug !== x.slug ? " Diqqat: slug o'zgardi — eski Instagram havolasi endi bu kategoriyani ochmaydi." : "";
    return back(c, "/categories", `Saqlandi.${note}`);
  });

  app.post("/categories/:id{[0-9]+}/toggle", async (c) => {
    const x = await prisma.category.findUnique({ where: { id: Number(c.req.param("id")) } });
    if (!x) return back(c, "/categories", "Topilmadi", "err");
    await prisma.category.update({ where: { id: x.id }, data: { isActive: !x.isActive } });
    invalidateCatalog();
    return back(c, "/categories", x.isActive ? `«${x.nameUz}» yashirildi` : `«${x.nameUz}» endi ko'rinadi`);
  });

  app.post("/categories/:id{[0-9]+}/move", async (c) => {
    const id = Number(c.req.param("id"));
    const dir = str((await c.req.parseBody()).dir) === "up" ? -1 : 1;
    const cats = await prisma.category.findMany({ orderBy: [{ sortOrder: "asc" }, { id: "asc" }] });
    const i = cats.findIndex((x) => x.id === id);
    const j = i + dir;
    if (i < 0 || j < 0 || j >= cats.length) return c.redirect("/categories", 303);
    [cats[i], cats[j]] = [cats[j]!, cats[i]!];
    await prisma.$transaction(cats.map((x, k) => prisma.category.update({ where: { id: x.id }, data: { sortOrder: (k + 1) * 10 } })));
    invalidateCatalog();
    return c.redirect("/categories", 303);
  });

  app.post("/categories/:id{[0-9]+}/delete", async (c) => {
    const id = Number(c.req.param("id"));
    const x = await prisma.category.findUnique({ where: { id }, include: { _count: { select: { orders: true } } } });
    if (!x) return back(c, "/categories", "Topilmadi", "err");
    if (x._count.orders) return back(c, "/categories", "Zakazlari bor kategoriyani o'chirib bo'lmaydi — yashiring", "err");
    await prisma.$transaction([prisma.group.deleteMany({ where: { categoryId: id } }), prisma.category.delete({ where: { id } })]);
    invalidateCatalog();
    return back(c, "/categories", `«${x.nameUz}» o'chirildi`);
  });

  // ── Zakazlar ──
  app.get("/orders", async (c) => {
    const status = c.req.query("status") ?? "";
    const cat = Number(c.req.query("cat")) || 0;
    const pageNo = Math.max(1, Number(c.req.query("page")) || 1);
    const where: Prisma.OrderWhereInput = {
      ...(status in STATUS_LABEL ? { status: status as OrderStatus } : {}),
      ...(cat ? { categoryId: cat } : {}),
    };
    const [total, orders, cats] = await Promise.all([
      prisma.order.count({ where }),
      prisma.order.findMany({
        where,
        orderBy: { createdAt: "desc" },
        skip: (pageNo - 1) * PAGE_SIZE,
        take: PAGE_SIZE,
        include: { user: true, category: true },
      }),
      prisma.category.findMany({ orderBy: [{ sortOrder: "asc" }, { id: "asc" }] }),
    ]);
    return c.html(
      page(
        "Zakazlar",
        "/orders",
        html`${heading("package", "Zakazlar")}
        <form class="toolbar" method="get" action="/orders">
          <select name="status"><option value="">Barcha holatlar</option>
            ${Object.entries(STATUS_LABEL).map(([k, l]) => html`<option value="${k}" ${k === status ? "selected" : ""}>${l}</option>`)}
          </select>
          <select name="cat"><option value="">Barcha kategoriyalar</option>
            ${cats.map((x) => html`<option value="${x.id}" ${x.id === cat ? "selected" : ""}>${x.nameUz}</option>`)}
          </select>
          <button>${icon("search")}Ko'rsatish</button>
        </form>
        <div class="scroll"><table>
          <tr><th>#</th><th>Mijoz</th><th>Telefon</th><th>Kategoriya</th><th>Mahsulot</th><th>Holat</th><th>Sana</th></tr>
          ${orders.map(
            (o) => html`<tr><td>${o.id}</td>
              <td><a href="/clients/${String(o.userId)}">${o.user.fullName || String(o.userId)}</a></td>
              <td>${o.phone}</td><td>${o.category.nameUz}</td><td>${o.product}</td>
              <td>${statusBadge(o.status)}</td><td class="small muted">${fmtDate(o.createdAt)}</td></tr>`,
          )}
          ${orders.length ? "" : html`<tr><td colspan="7" class="muted">Zakaz yo'q</td></tr>`}
        </table></div>
        ${pager(c, pageNo, total)}`,
      ),
    );
  });

  app.onError((err, c) => {
    if (err instanceof HTTPException) return err.getResponse(); // masalan, CSRF → 403
    logger.error({ err, path: c.req.path }, "panel error");
    return c.html(page("Xato", "", html`<h1>Xatolik yuz berdi</h1><p><a href="/">Bosh sahifa</a></p>`), 500);
  });

  return app;
}

export function startPanel(deps: Deps): ServerType | null {
  if (!config.PANEL_PASSWORD) {
    logger.info("web panel o'chiq (PANEL_PASSWORD berilmagan)");
    return null;
  }
  const app = createPanel(deps);
  return serve({ fetch: app.fetch, port: config.PANEL_PORT, hostname: config.PANEL_HOST }, (info) =>
    logger.info({ url: `http://${config.PANEL_HOST}:${info.port}` }, "web panel listening"),
  );
}
