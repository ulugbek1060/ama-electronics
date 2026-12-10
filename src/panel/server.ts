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
import { bodyLimit } from "hono/body-limit";
import { HTTPException } from "hono/http-exception";
import { config } from "../config.ts";
import { prisma } from "../db.ts";
import type { OrderStatus, Prisma } from "../generated/prisma/client.ts";
import { logger } from "../logger.ts";
import {
  activeBroadcast,
  AUDIENCES,
  CAPTION_MAX,
  cancelBroadcast,
  countAudience,
  isAudience,
  PHOTO_MAX_BYTES,
  startBroadcast,
  TEXT_MAX,
  type Audience,
} from "../services/broadcast.ts";
import { invalidateCatalog } from "../services/catalog.ts";
import { startOfTashkentDay } from "../services/orders.ts";
import { setBanned } from "../services/users.ts";
import { icon, type IconName } from "./icons.ts";
import { ago, flash, fmtDate, heading, kpi, memberEventBadge, memberEventIcon, page, panel, person, STATUS_LABEL, statusBadge, tabs } from "./layout.ts";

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

// ───────────── Kanal a'zolari: yordamchilar ─────────────

/** chatId → kanal nomi (ulangan sotuvchilar kanallari). */
async function channelTitles(): Promise<Map<string, string>> {
  const gs = await prisma.group.findMany({ select: { chatId: true, title: true }, orderBy: { title: "asc" } });
  return new Map(gs.map((g) => [String(g.chatId), g.title]));
}

/** Bu ID lardan qaysilari botga /start bosgan (mijoz sahifasi bor). */
async function knownClients(ids: bigint[]): Promise<Set<string>> {
  if (!ids.length) return new Set();
  const rows = await prisma.user.findMany({ where: { id: { in: [...new Set(ids)] } }, select: { id: true } });
  return new Set(rows.map((r) => String(r.id)));
}

type Who = { userId: bigint; fullName: string; username: string | null };
function memberCell(m: Who, known: Set<string>) {
  const sub = html`${m.username ? html`<a href="https://t.me/${m.username}" target="_blank" rel="noopener">@${m.username}</a>` : html`ID ${String(m.userId)}`}${known.has(String(m.userId)) ? html` · <span class="tag blue">bot foydalanuvchisi</span>` : ""}`;
  return person(m.fullName, m.userId, sub, known.has(String(m.userId)) ? `/clients/${m.userId}` : undefined);
}

const MEMBER_STATUS: Record<string, [string, string]> = {
  member: ["A'zo", "green"],
  administrator: ["Admin", "violet"],
  creator: ["Egasi", "violet"],
  restricted: ["Cheklangan", "amber"],
  left: ["Chiqib ketgan", "slate"],
  kicked: ["Chiqarilgan", "red"],
};
function memberStatus(s: string) {
  const [label, tone] = MEMBER_STATUS[s] ?? [s, "slate"];
  return html`<span class="tag ${tone}">${label}</span>`;
}

type Ev = Who & { kind: string; actorName: string | null; inviteLink: string | null };
function eventDetail(e: Ev) {
  const parts: unknown[] = [];
  if (e.actorName) parts.push(e.kind === "join" ? html`qo'shgan: <b>${e.actorName}</b>` : html`chiqargan: <b>${e.actorName}</b>`);
  if (e.inviteLink) parts.push(html`havola: ${e.inviteLink}`);
  return parts.length ? parts.map((p, i) => html`${i ? " · " : ""}${p}`) : "—";
}

const EVENT_VERB: Record<string, string> = { join: "kanalga qo'shildi", leave: "kanaldan chiqib ketdi", kick: "kanaldan chiqarildi" };
function memberFeed(events: Array<Ev & { chatId: bigint; createdAt: Date }>, groups: Map<string, string>) {
  if (!events.length) return html`<div class="empty">Hali hodisa yo'q.<div class="small">Kimdir kanalga qo'shilsa yoki chiqsa, shu yerda ko'rinadi.</div></div>`;
  return html`<ul class="feed">${events.map(
    (e) => html`<li>${memberEventIcon(e.kind)}<div class="ft"><b>${e.fullName}</b> ${EVENT_VERB[e.kind] ?? e.kind}
      <div class="fm">${groups.get(String(e.chatId)) ?? String(e.chatId)} · <span title="${fmtDate(e.createdAt)}">${ago(e.createdAt)}</span></div></div></li>`,
  )}</ul>`;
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
          <h1><span class="logo">${icon("cart", 20)}</span><span>Ama Electronics</span></h1>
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
    const [clients, clientsToday, banned, orders, ordersToday, ordersWeek, byStatus, byCat, cats, bySource, recent, members, joinedToday, leftToday, events, groups] =
      await Promise.all([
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
        prisma.order.findMany({ orderBy: { createdAt: "desc" }, take: 8, include: { user: true, category: true } }),
        prisma.channelMember.count({ where: { isActive: true } }),
        prisma.channelEvent.count({ where: { kind: "join", createdAt: { gte: today } } }),
        prisma.channelEvent.count({ where: { kind: { in: ["leave", "kick"] }, createdAt: { gte: today } } }),
        prisma.channelEvent.findMany({ orderBy: { createdAt: "desc" }, take: 10 }),
        channelTitles(),
      ]);
    const catName = new Map(cats.map((x) => [x.id, x.nameUz]));
    const bars = (rows: Array<[string, number]>) => {
      const max = Math.max(1, ...rows.map((r) => r[1]));
      return rows.length
        ? html`<div class="bars">${rows
            .sort((a, b) => b[1] - a[1])
            .map(([k, n]) => html`<div><span class="k">${k}</span><span class="t"><span class="b" style="width:${Math.round((n / max) * 100)}%"></span></span><span class="num">${n}</span></div>`)}</div>`
        : html`<div class="muted">Hali ma'lumot yo'q</div>`;
    };
    return c.html(
      page(
        "Bosh sahifa",
        "/",
        html`${heading("dashboard", "Bosh sahifa", "Mijozlar, zakazlar va sotuvchilar kanallari bo'yicha umumiy ko'rinish")}
        <div class="grid k3">
          ${kpi("users", clients, "Mijozlar (raqam ulashgan)", "blue", "", "/clients")}
          ${kpi("userPlus", clientsToday, "Bugun yangi mijozlar", "violet", "", "/clients")}
          ${kpi("calendar", ordersToday, "Bugungi zakazlar", "amber", "", "/orders")}
          ${kpi("trending", ordersWeek, "7 kunlik zakazlar", "green", html`jami: ${orders}`, "/orders")}
          ${kpi("megaphone", members, "Kanal a'zolari", "violet", html`<span class="up">+${joinedToday}</span> / <span class="down">−${leftToday}</span> bugun`, "/members")}
          ${kpi("ban", banned, "Bloklanganlar", "red", "", "/clients?f=banned")}
        </div>
        <div class="cols">
          <div class="stack">
            ${panel(
              "package",
              "So'nggi zakazlar",
              html`<div class="scroll"><table>
                <tr><th>#</th><th>Mijoz</th><th>Mahsulot</th><th>Holat</th><th>Vaqt</th></tr>
                ${recent.map(
                  (o) => html`<tr><td class="muted">${o.id}</td>
                    <td>${person(o.user.fullName, o.userId, o.phone, `/clients/${o.userId}`)}</td>
                    <td>${o.product}<div class="small muted">${o.category.nameUz}</div></td>
                    <td>${statusBadge(o.status)}</td><td class="small muted" title="${fmtDate(o.createdAt)}">${ago(o.createdAt)}</td></tr>`,
                )}
                ${recent.length ? "" : html`<tr><td colspan="5" class="empty">Hali zakaz yo'q</td></tr>`}
              </table></div>`,
              html`<a href="/orders">Barchasi →</a>`,
            )}
            <div class="cols2" style="margin-top:0">
              ${panel("chart", "Kategoriyalar bo'yicha (7 kun)", bars(byCat.map((b) => [catName.get(b.categoryId) ?? String(b.categoryId), b._count])))}
              ${panel("globe", "Mijozlar qayerdan kelgan", bars(bySource.map((b) => [b.source ?? "to'g'ridan-to'g'ri", b._count])))}
            </div>
          </div>
          <div class="stack">
            ${panel(
              "activity",
              "Kanal faolligi",
              memberFeed(events, groups),
              html`<a href="/members?tab=events">Barchasi →</a>`,
            )}
            ${panel(
              "package",
              "Zakaz holatlari",
              byStatus.length
                ? byStatus.map(
                    (s) => html`<div class="row" style="justify-content:space-between;margin:8px 0">${statusBadge(s.status)}<b>${s._count}</b></div>`,
                  )
                : html`<div class="muted">Hali zakaz yo'q</div>`,
            )}
          </div>
        </div>`,
      ),
    );
  });

  // ── Kanal a'zolari ──
  app.get("/members", async (c) => {
    const tab = ["active", "left", "events"].includes(c.req.query("tab") ?? "") ? c.req.query("tab")! : "events";
    const ch = /^-?\d+$/.test(c.req.query("ch") ?? "") ? BigInt(c.req.query("ch")!) : null;
    const q = str(c.req.query("q")).replace(/^@/, "");
    const pageNo = Math.max(1, Number(c.req.query("page")) || 1);
    const today = startOfTashkentDay();
    const week = new Date(Date.now() - 7 * 24 * 3600_000);

    const who: Prisma.ChannelMemberWhereInput[] = [];
    if (q) {
      const or: Prisma.ChannelMemberWhereInput[] = [
        { fullName: { contains: q, mode: "insensitive" } },
        { username: { contains: q, mode: "insensitive" } },
      ];
      if (/^\d{5,15}$/.test(q)) or.push({ userId: BigInt(q) });
      who.push({ OR: or });
    }
    const byChat = ch ? { chatId: ch } : {};
    const memberWhere: Prisma.ChannelMemberWhereInput = { AND: [...who, byChat, { isActive: tab === "active" }] };
    const eventWhere = { AND: [...(who as Prisma.ChannelEventWhereInput[]), byChat] } as Prisma.ChannelEventWhereInput;

    const [groups, activeN, leftN, eventsN, joinedToday, leftToday, joinedWeek, leftWeek] = await Promise.all([
      channelTitles(),
      prisma.channelMember.count({ where: { ...byChat, isActive: true } }),
      prisma.channelMember.count({ where: { ...byChat, isActive: false } }),
      prisma.channelEvent.count({ where: byChat }),
      prisma.channelEvent.count({ where: { ...byChat, kind: "join", createdAt: { gte: today } } }),
      prisma.channelEvent.count({ where: { ...byChat, kind: { in: ["leave", "kick"] }, createdAt: { gte: today } } }),
      prisma.channelEvent.count({ where: { ...byChat, kind: "join", createdAt: { gte: week } } }),
      prisma.channelEvent.count({ where: { ...byChat, kind: { in: ["leave", "kick"] }, createdAt: { gte: week } } }),
    ]);

    let total: number;
    let table: unknown;
    if (tab === "events") {
      const [n, rows] = await Promise.all([
        prisma.channelEvent.count({ where: eventWhere }),
        prisma.channelEvent.findMany({ where: eventWhere, orderBy: { createdAt: "desc" }, skip: (pageNo - 1) * PAGE_SIZE, take: PAGE_SIZE }),
      ]);
      const known = await knownClients(rows.map((r) => r.userId));
      total = n;
      table = html`<table>
        <tr><th>Vaqt</th><th>Hodisa</th><th>Foydalanuvchi</th><th>Kanal</th><th>Tafsilot</th></tr>
        ${rows.map(
          (e) => html`<tr>
            <td class="small" style="white-space:nowrap">${fmtDate(e.createdAt)}<div class="muted">${ago(e.createdAt)}</div></td>
            <td>${memberEventBadge(e.kind)}</td>
            <td>${memberCell(e, known)}</td>
            <td>${groups.get(String(e.chatId)) ?? String(e.chatId)}</td>
            <td class="small muted">${eventDetail(e)}</td>
          </tr>`,
        )}
        ${rows.length ? "" : html`<tr><td colspan="5" class="empty">Hali hodisa yo'q</td></tr>`}
      </table>`;
    } else {
      const [n, rows] = await Promise.all([
        prisma.channelMember.count({ where: memberWhere }),
        prisma.channelMember.findMany({
          where: memberWhere,
          orderBy: tab === "active" ? { joinedAt: { sort: "desc", nulls: "last" } } : { leftAt: { sort: "desc", nulls: "last" } },
          skip: (pageNo - 1) * PAGE_SIZE,
          take: PAGE_SIZE,
        }),
      ]);
      const known = await knownClients(rows.map((r) => r.userId));
      total = n;
      table = html`<table>
        <tr><th>Foydalanuvchi</th><th>Kanal</th><th>Holat</th><th>Qo'shilgan</th>${tab === "left" ? html`<th>Chiqib ketgan</th>` : ""}</tr>
        ${rows.map(
          (m) => html`<tr>
            <td>${memberCell(m, known)}</td>
            <td>${groups.get(String(m.chatId)) ?? String(m.chatId)}</td>
            <td>${memberStatus(m.status)}</td>
            <td class="small">${fmtDate(m.joinedAt)}</td>
            ${tab === "left" ? html`<td class="small">${fmtDate(m.leftAt)}</td>` : ""}
          </tr>`,
        )}
        ${rows.length ? "" : html`<tr><td colspan="5" class="empty">Hech kim topilmadi</td></tr>`}
      </table>`;
    }

    const url = (t: string) => `/members?tab=${t}${ch !== null ? `&ch=${ch}` : ""}${q ? `&q=${encodeURIComponent(q)}` : ""}`;
    return c.html(
      page(
        "Kanal a'zolari",
        "/members",
        html`${heading("megaphone", "Kanal a'zolari", "Sotuvchilar kanallariga kim qo'shildi va kim chiqib ketdi")}
        <div class="note">${icon("info")}<span>Telegram bot API kanal obunachilarining to'liq ro'yxatini bermaydi. Bu yerda bot kanalga admin bo'lgan paytdan keyingi qo'shilish va chiqishlar ko'rinadi. Kanaldagi jami obunachilar soni «Kategoriyalar» sahifasida.</span></div>
        <div class="grid">
          ${kpi("users", activeN, "Kuzatilayotgan a'zolar", "blue")}
          ${kpi("userPlus", joinedToday, "Bugun qo'shildi", "green", html`7 kunda: ${joinedWeek}`)}
          ${kpi("userMinus", leftToday, "Bugun chiqib ketdi", "red", html`7 kunda: ${leftWeek}`)}
          ${kpi("trending", joinedWeek - leftWeek, "7 kunlik o'sish", joinedWeek >= leftWeek ? "green" : "red")}
        </div>
        <div class="toolbar" style="margin-top:18px">
          ${tabs([
            [url("events"), "Hodisalar", tab === "events", eventsN],
            [url("active"), "Kanalda", tab === "active", activeN],
            [url("left"), "Chiqib ketganlar", tab === "left", leftN],
          ])}
          <span class="spacer"></span>
          <form class="row" method="get" action="/members">
            <input type="hidden" name="tab" value="${tab}">
            <select name="ch" onchange="this.form.submit()"><option value="">Barcha kanallar</option>
              ${[...groups].map(([id, title]) => html`<option value="${id}" ${ch !== null && String(ch) === id ? "selected" : ""}>${title}</option>`)}
            </select>
            <input name="q" value="${q}" placeholder="Ism, @username yoki ID" size="22">
            <button>${icon("search")}Qidirish</button>
          </form>
        </div>
        <div class="scroll">${table}</div>
        ${pager(c, pageNo, total)}`,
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
    const furl = (f: string) => `/clients?f=${f}${q ? `&q=${encodeURIComponent(q)}` : ""}`;
    return c.html(
      page(
        "Mijozlar",
        "/clients",
        html`${heading("users", "Mijozlar", "Botga kirgan foydalanuvchilar va ularning zakazlari")}
        ${flashFrom(c)}
        <div class="toolbar">
          ${tabs([
            [furl("clients"), "Mijozlar", filter === "clients", filter === "clients" ? total : undefined],
            [furl("all"), "Barcha foydalanuvchilar", filter === "all", filter === "all" ? total : undefined],
            [furl("banned"), "Bloklanganlar", filter === "banned", filter === "banned" ? total : undefined],
          ])}
          <span class="spacer"></span>
          <form class="row" method="get" action="/clients">
            <input type="hidden" name="f" value="${filter}">
            <input name="q" value="${q}" placeholder="Ism, @username, telefon yoki ID" size="30">
            <button>${icon("search")}Qidirish</button>
          </form>
        </div>
        <div class="scroll"><table>
          <tr><th>Mijoz</th><th>Telefon</th><th>Til</th><th>Manba</th><th class="num">Zakazlar</th><th>Qo'shilgan</th><th></th></tr>
          ${users.map(
            (u) => html`<tr>
              <td>${person(
                u.fullName,
                u.id,
                html`${u.username ? html`<a href="https://t.me/${u.username}" target="_blank" rel="noopener">@${u.username}</a>` : html`ID ${String(u.id)}`}${u.isBanned ? html` · <span class="tag red">bloklangan</span>` : ""}`,
                `/clients/${String(u.id)}`,
              )}</td>
              <td>${u.phone ?? html`<span class="muted">—</span>`}</td>
              <td class="small">${u.lang ?? "—"}</td>
              <td class="small">${u.source ?? "—"}</td>
              <td class="num">${u._count.orders}</td>
              <td class="small muted">${fmtDate(u.createdAt)}</td>
              <td><a class="btn" href="/clients/${String(u.id)}">Ochish</a></td>
            </tr>`,
          )}
          ${users.length ? "" : html`<tr><td colspan="7" class="empty">Hech kim topilmadi</td></tr>`}
        </table></div>
        ${pager(c, pageNo, total)}`,
      ),
    );
  });

  app.get("/clients/:id{[0-9]+}", async (c) => {
    const id = BigInt(c.req.param("id"));
    const [u, memberships, events, groups] = await Promise.all([
      prisma.user.findUnique({
        where: { id },
        include: { orders: { orderBy: { createdAt: "desc" }, take: 100, include: { category: true } } },
      }),
      prisma.channelMember.findMany({ where: { userId: id }, orderBy: { updatedAt: "desc" } }),
      prisma.channelEvent.findMany({ where: { userId: id }, orderBy: { createdAt: "desc" }, take: 20 }),
      channelTitles(),
    ]);
    if (!u) return c.html(page("Topilmadi", "/clients", html`<h1>Foydalanuvchi topilmadi</h1><a class="btn" href="/clients">${icon("arrowLeft")}Mijozlar</a>`), 404);
    const profile = u.username ? `https://t.me/${u.username}` : u.phone ? `https://t.me/+${u.phone.replace(/\D/g, "")}` : "";
    return c.html(
      page(
        u.fullName,
        "/clients",
        html`<p><a class="btn" href="/clients">${icon("arrowLeft")}Mijozlar</a></p>
        ${flashFrom(c)}
        <div class="card page-head">
          <div class="profile">
            <span class="av lg" style="--h:${Number(u.id % 360n)}">${(u.fullName || "?").split(/\s+/).slice(0, 2).map((w) => [...w][0]?.toUpperCase() ?? "").join("")}</span>
            <div>
              <h1>${u.fullName || String(u.id)} ${u.isBanned ? html`<span class="tag red">bloklangan</span>` : ""}</h1>
              <div class="sub">${u.username ? `@${u.username} · ` : ""}${u.phone ?? "telefon yo'q"} · ${u.orders.length} ta zakaz</div>
            </div>
          </div>
          <div class="row">
            ${profile ? html`<a class="btn primary" href="${profile}" target="_blank" rel="noopener">${icon("send")}Telegramda ochish</a>` : ""}
            <form method="post" action="/clients/${String(u.id)}/ban" class="inline">
              <input type="hidden" name="banned" value="${u.isBanned ? "0" : "1"}">
              ${u.isBanned
                ? html`<button>${icon("checkCircle")}Blokdan chiqarish</button>`
                : html`<button class="danger" onclick="return confirm('Bloklansinmi? U zakaz bera olmaydi va sotuvchi kanallaridan chiqariladi.')">${icon("ban")}Bloklash</button>`}
            </form>
          </div>
        </div>
        <div class="cols">
          ${panel(
            "package",
            `Zakazlar (${u.orders.length})`,
            html`<div class="scroll"><table>
              <tr><th>#</th><th>Kategoriya</th><th>Mahsulot</th><th>Holat</th><th>Sana</th></tr>
              ${u.orders.map(
                (o) => html`<tr><td class="muted">${o.id}</td><td>${o.category.nameUz}</td><td>${o.product}</td>
                  <td>${statusBadge(o.status)}</td><td class="small muted">${fmtDate(o.createdAt)}</td></tr>`,
              )}
              ${u.orders.length ? "" : html`<tr><td colspan="5" class="empty">Zakaz yo'q</td></tr>`}
            </table></div>`,
          )}
          <div class="stack">
            ${panel(
              "users",
              "Ma'lumotlar",
              html`<dl class="kv">
                <dt>Telegram ID</dt><dd><code>${String(u.id)}</code></dd>
                <dt>Username</dt><dd>${u.username ? `@${u.username}` : "—"}</dd>
                <dt>Telefon</dt><dd>${u.phone ?? "—"}</dd>
                <dt>Til</dt><dd>${u.lang ?? "—"}</dd>
                <dt>Manba</dt><dd>${u.source ?? "—"}</dd>
                <dt>Qo'shilgan</dt><dd>${fmtDate(u.createdAt)}</dd>
                <dt>Oxirgi faollik</dt><dd>${fmtDate(u.lastSeenAt)}</dd>
              </dl>`,
            )}
            ${panel(
              "megaphone",
              "Sotuvchilar kanallari",
              memberships.length
                ? html`${memberships.map(
                    (m) => html`<div class="row" style="justify-content:space-between;margin:6px 0">
                      <span>${groups.get(String(m.chatId)) ?? String(m.chatId)}</span>
                      ${m.isActive ? html`<span class="tag green">kanalda</span>` : html`<span class="tag red">chiqib ketgan</span>`}
                    </div>`,
                  )}
                  ${events.length ? memberFeed(events, groups) : ""}`
                : html`<div class="muted">Kanallarga qo'shilgani qayd etilmagan</div>`,
            )}
          </div>
        </div>`,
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
        html`${heading("folder", "Kategoriyalar", "Bo'limlar va ularga ulangan sotuvchilar kanallari", html`<a class="btn primary" href="/categories/new">${icon("plus")}Yangi kategoriya</a>`)}
        ${flashFrom(c)}
        <div class="note">${icon("info")}<span>Kanal ulash: botni sotuvchilar kanaliga admin qiling — bot sizga bo'lim tanlashni yuboradi (yoki kanalda <code>/link</code>).</span></div>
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
                ? html`${g.title} ${g.botIsAdmin ? "" : html`<span class="tag red">bot admin emas</span>`}<div class="small muted"><a href="/members?ch=${String(g.chatId)}">${g.membersCount} obunachi</a></div>`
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
          ${cats.length ? "" : html`<tr><td colspan="7" class="empty">Kategoriya yo'q</td></tr>`}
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

  // ── Ommaviy xabar (skidka, yangiliklar) ──
  const BC_STATUS: Record<string, [string, string]> = {
    sending: ["Yuborilmoqda", "amber"],
    done: ["Yuborildi", "green"],
    cancelled: ["To'xtatildi", "slate"],
    failed: ["Xato", "red"],
  };
  const bcStatus = (s: string) => {
    const [label, tone] = BC_STATUS[s] ?? [s, "slate"];
    return html`<span class="tag ${tone}">${label}</span>`;
  };
  const PHOTO_TYPES = ["image/jpeg", "image/png", "image/webp"];

  app.get("/broadcasts", async (c) => {
    const [active, history, ...counts] = await Promise.all([
      activeBroadcast(),
      prisma.broadcast.findMany({ orderBy: { createdAt: "desc" }, take: 30 }),
      ...(Object.keys(AUDIENCES) as Audience[]).map((a) => countAudience(a)),
    ]);
    const n = Object.fromEntries((Object.keys(AUDIENCES) as Audience[]).map((a, i) => [a, counts[i] ?? 0])) as Record<Audience, number>;
    const blockedN = await prisma.user.count({ where: { botBlocked: true } });
    const done = (b: { sent: number; failed: number; blocked: number }) => b.sent + b.failed + b.blocked;

    const progress = active
      ? panel(
          "send",
          `Yuborilmoqda: #${active.id}`,
          html`<div class="row" style="gap:14px">
              <div class="progress" style="flex:1"><span style="width:${active.total ? Math.min(100, Math.round((done(active) / active.total) * 100)) : 100}%"></span></div>
              <b>${done(active)} / ${active.total}</b>
            </div>
            <p class="small muted">Yetkazildi: ${active.sent} · botni bloklagan: ${active.blocked} · xato: ${active.failed}. Sahifa o'zi yangilanadi.</p>
            <form method="post" action="/broadcasts/${active.id}/cancel" class="inline">
              <button class="danger" onclick="return confirm('Yuborish to\\'xtatilsinmi?')">${icon("xCircle")}To'xtatish</button>
            </form>
            <meta http-equiv="refresh" content="4">`,
        )
      : html`<form method="post" action="/broadcasts" enctype="multipart/form-data" class="cols" style="margin-top:0" id="bc">
          <section class="card panel">
            <div class="panel-h"><h2 class="h2i">${icon("pencil")}Yangi xabar</h2></div>
            <div class="panel-b form bc-form">
              <label>Matn
                <textarea name="text" id="bc-text" maxlength="${TEXT_MAX}" placeholder="🔥 Chegirma! Barcha smartfonlarga −15% faqat shu hafta oxirigacha..."></textarea>
                <span class="counter" id="bc-count"></span>
              </label>
              <label>Rasm (ixtiyoriy, JPG/PNG/WEBP, 10 MB gacha)
                <input type="file" name="photo" id="bc-photo" accept="${PHOTO_TYPES.join(",")}">
              </label>
              <label>Kimga
                <select name="audience" id="bc-aud">
                  ${(Object.keys(AUDIENCES) as Audience[]).map((a) => html`<option value="${a}" data-n="${n[a]}">${AUDIENCES[a]} — ${n[a]} kishi</option>`)}
                </select>
              </label>
              <div class="row">
                <button class="primary" id="bc-send">${icon("send")}Yuborish</button>
                <span class="small muted">Avval «Sinov: faqat adminlarga» bilan o'zingizga yuborib ko'ring.</span>
              </div>
            </div>
          </section>
          <section class="card panel">
            <div class="panel-h"><h2 class="h2i">${icon("eye")}Telegramda ko'rinishi</h2></div>
            <div class="panel-b"><div class="tg-preview"><div class="tg-msg"><img id="bc-img" alt="" hidden><div class="tx" id="bc-tx"></div></div></div></div>
          </section>
        </form>
        <script>
          (() => {
            const t = document.getElementById("bc-text"), f = document.getElementById("bc-photo"), cnt = document.getElementById("bc-count");
            const img = document.getElementById("bc-img"), tx = document.getElementById("bc-tx"), aud = document.getElementById("bc-aud");
            const limit = () => (f.files.length ? ${CAPTION_MAX} : ${TEXT_MAX});
            const upd = () => {
              tx.textContent = t.value;
              const over = t.value.length > limit();
              cnt.textContent = t.value.length + " / " + limit() + (f.files.length ? " (rasm bilan)" : "");
              cnt.classList.toggle("over", over);
            };
            t.addEventListener("input", upd);
            f.addEventListener("change", () => {
              const file = f.files[0];
              if (file) { img.src = URL.createObjectURL(file); img.hidden = false; } else { img.hidden = true; img.removeAttribute("src"); }
              upd();
            });
            document.getElementById("bc").addEventListener("submit", (e) => {
              if (!t.value.trim() && !f.files.length) { e.preventDefault(); alert("Matn yozing yoki rasm tanlang"); return; }
              if (t.value.length > limit()) { e.preventDefault(); alert("Matn juda uzun: rasm bilan ko'pi bilan ${CAPTION_MAX} belgi"); return; }
              const o = aud.selectedOptions[0];
              if (!confirm("Xabar " + o.dataset.n + " kishiga yuborilsinmi?")) { e.preventDefault(); return; }
              document.getElementById("bc-send").disabled = true;
            });
            upd();
          })();
        </script>`;

    return c.html(
      page(
        "Xabar yuborish",
        "/broadcasts",
        html`${heading("send", "Xabar yuborish", "Skidka va yangiliklar — botdan foydalanayotgan barcha mijozlarga")}
        ${flashFrom(c)}
        <div class="grid">
          ${kpi("users", n.all, "Xabar oladiganlar", "blue", "bloklanmagan va botni o'chirmaganlar")}
          ${kpi("phone", n.clients, "Raqam ulashgan mijozlar", "green")}
          ${kpi("userX", blockedN, "Botni bloklaganlar", "red", "ularga xabar yetmaydi")}
        </div>
        <div style="margin-top:14px">${progress}</div>
        ${panel(
          "clock",
          "Yuborilganlar tarixi",
          html`<div class="scroll"><table>
            <tr><th>#</th><th>Xabar</th><th>Kimga</th><th>Holat</th><th class="num">Yetkazildi</th><th class="num">Bloklagan</th><th class="num">Xato</th><th>Sana</th></tr>
            ${history.map(
              (b) => html`<tr>
                <td class="muted">${b.id}</td>
                <td>${b.hasPhoto ? html`<span class="tag violet">${icon("image", 13)}rasm</span> ` : ""}<div class="bc-text small">${b.text || html`<span class="muted">matnsiz</span>`}</div></td>
                <td class="small">${AUDIENCES[b.audience as Audience] ?? b.audience}</td>
                <td>${bcStatus(b.status)}${b.error ? html`<div class="small muted">${b.error}</div>` : ""}${b.status === "sending" ? html`<div class="small muted">${done(b)} / ${b.total}</div>` : ""}</td>
                <td class="num">${b.sent}</td>
                <td class="num">${b.blocked}</td>
                <td class="num">${b.failed}</td>
                <td class="small muted" style="white-space:nowrap" title="${fmtDate(b.createdAt)}">${fmtDate(b.createdAt)}</td>
              </tr>`,
            )}
            ${history.length ? "" : html`<tr><td colspan="8" class="empty">Hali xabar yuborilmagan</td></tr>`}
          </table></div>`,
          "",
          "",
        )}`,
      ),
    );
  });

  app.post(
    "/broadcasts",
    bodyLimit({ maxSize: PHOTO_MAX_BYTES + 512 * 1024, onError: (c) => back(c, "/broadcasts", "Rasm juda katta (10 MB gacha)", "err") }),
    async (c) => {
      const body = await c.req.parseBody();
      const text = str(body.text).replace(/\r\n/g, "\n");
      const audience = str(body.audience);
      const file = body.photo instanceof File && body.photo.size > 0 ? body.photo : null;

      if (!isAudience(audience)) return back(c, "/broadcasts", "Qabul qiluvchilarni tanlang", "err");
      if (!text && !file) return back(c, "/broadcasts", "Matn yozing yoki rasm tanlang", "err");
      if (file && !PHOTO_TYPES.includes(file.type)) return back(c, "/broadcasts", "Rasm JPG, PNG yoki WEBP bo'lishi kerak", "err");
      if (file && file.size > PHOTO_MAX_BYTES) return back(c, "/broadcasts", "Rasm juda katta (10 MB gacha)", "err");
      const max = file ? CAPTION_MAX : TEXT_MAX;
      if (text.length > max) return back(c, "/broadcasts", `Matn juda uzun: ${text.length} belgi (ko'pi bilan ${max}${file ? ", rasm bilan" : ""})`, "err");
      if (await activeBroadcast()) return back(c, "/broadcasts", "Oldingi xabar hali yuborilmoqda — tugashini kuting yoki to'xtating", "err");
      if (!(await countAudience(audience))) return back(c, "/broadcasts", "Bu guruhda hech kim yo'q", "err");

      const photo = file ? { data: new Uint8Array(await file.arrayBuffer()), name: file.name || "photo.jpg" } : undefined;
      const id = await startBroadcast(api, { text, audience, photo });
      return back(c, "/broadcasts", `#${id} yuborilmoqda`);
    },
  );

  app.post("/broadcasts/:id{[0-9]+}/cancel", async (c) => {
    const ok = await cancelBroadcast(Number(c.req.param("id")));
    return back(c, "/broadcasts", ok ? "Yuborish to'xtatildi" : "Bu xabar allaqachon tugagan", ok ? "ok" : "err");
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
        html`${heading("package", "Zakazlar", `Jami ${total} ta zakaz`)}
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
          <tr><th>#</th><th>Mijoz</th><th>Kategoriya</th><th>Mahsulot</th><th>Holat</th><th>Sana</th></tr>
          ${orders.map(
            (o) => html`<tr><td class="muted">${o.id}</td>
              <td>${person(o.user.fullName, o.userId, o.phone, `/clients/${String(o.userId)}`)}</td>
              <td>${o.category.nameUz}</td><td>${o.product}</td>
              <td>${statusBadge(o.status)}</td><td class="small muted" title="${ago(o.createdAt)}">${fmtDate(o.createdAt)}</td></tr>`,
          )}
          ${orders.length ? "" : html`<tr><td colspan="6" class="empty">Zakaz yo'q</td></tr>`}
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
