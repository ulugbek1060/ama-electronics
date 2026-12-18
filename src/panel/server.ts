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
import {
  AMOUNT_HARD_MAX,
  calcNasiya,
  clearCompanyChannel,
  type CompanyFull,
  COMPANY_NAME_MAX,
  companyReady,
  CONDITION_MAX,
  fmtPercent,
  orderTerms,
  termMonths,
  fmtSum,
  getCompany,
  listCompanies,
  MIN_DOWN_MAX,
  MONTHS_MAX,
  nasiyaAvailability,
  nasiyaEnabled,
  PERCENT_MAX,
  setNasiyaEnabled,
} from "../services/nasiya.ts";
import { startOfTashkentDay } from "../services/orders.ts";
import { clearTradeinChannel, PHOTOS_MAX, setTradeinEnabled, tradeinAvailability, tradeinChannel, tradeinEnabled } from "../services/tradein.ts";
import { setBanned } from "../services/users.ts";
import { icon, type IconName } from "./icons.ts";
import { ago, avatar, flash, fmtDate, heading, kpi, memberEventBadge, memberEventIcon, page, panel, person, STATUS_LABEL, statusBadge, tabs } from "./layout.ts";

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
  const map = new Map(gs.map((g) => [String(g.chatId), g.title]));
  const nasiya = await prisma.nasiyaCompany.findMany({ where: { channelChatId: { not: null } }, select: { channelChatId: true, channelTitle: true, name: true } });
  for (const n of nasiya) {
    const id = String(n.channelChatId);
    if (!map.has(id)) map.set(id, `${n.channelTitle || n.name} (nasiya: ${n.name})`);
  }
  const ti = await tradeinChannel();
  if (ti && !map.has(String(ti.chatId))) map.set(String(ti.chatId), `${ti.title || "Trade In"} (Trade In)`);
  return map;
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

// ───────────── Nasiya: holat belgisi ─────────────

const NASIYA_STATUS: Record<string, [string, string]> = {
  new: ["Yuborilgan", "blue"],
  cancelled: ["Mijoz bekor qildi", "red"],
  failed: ["Kanalga yetmadi", "amber"],
};
const TRADEIN_STATUS: Record<string, [string, string]> = {
  new: ["Kanalga yuborilgan", "blue"],
  cancelled: ["Mijoz bekor qildi", "red"],
  failed: ["Kanalga yetmadi", "amber"],
};
const tradeinStatus = (s: string) => {
  const [label, tone] = TRADEIN_STATUS[s] ?? [s, "slate"];
  return html`<span class="tag ${tone}">${label}</span>`;
};
/** Kanal postiga havola (yopiq kanal — t.me/c/…, faqat a'zolarga ochiladi). */
const postUrl = (chatId: bigint | null, messageId: number | null) =>
  chatId !== null && messageId ? `https://t.me/c/${String(chatId).replace(/^-100/, "")}/${messageId}` : "";
const nasiyaStatus = (s: string) => {
  const [label, tone] = NASIYA_STATUS[s] ?? [s, "slate"];
  return html`<span class="tag ${tone}">${label}</span>`;
};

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
        include: {
          orders: { orderBy: { createdAt: "desc" }, take: 100, include: { category: true } },
          nasiyaOrders: { orderBy: { createdAt: "desc" }, take: 50 },
          tradeIns: { orderBy: { createdAt: "desc" }, take: 50 },
        },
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
            ${u.nasiyaOrders.length
              ? panel(
                  "card",
                  `Nasiya arizalari (${u.nasiyaOrders.length})`,
                  html`${u.nasiyaOrders.map(
                    (o) => html`<div style="margin:6px 0"><div class="row" style="justify-content:space-between"><b>#${o.id}${o.product ? ` · ${o.product}` : ""}</b>${nasiyaStatus(o.status)}</div>
                      <div class="small muted">${o.companyName ? `${o.companyName} · ` : ""}${fmtSum(o.amount)} so'm${o.downPayment > 0n ? ` · boshlang'ich ${fmtSum(o.downPayment)}` : ""} · ${o.months > 0 ? `${o.months} oy · oyiga ${fmtSum(o.monthly)}` : `${termMonths(orderTerms(o))} oy`} · ${fmtDate(o.createdAt)}</div></div>`,
                  )}`,
                )
              : ""}
            ${u.tradeIns.length
              ? panel(
                  "refresh",
                  `Trade In arizalari (${u.tradeIns.length})`,
                  html`${u.tradeIns.map(
                    (r) => html`<div style="margin:6px 0"><div class="row" style="justify-content:space-between"><a href="/tradein/${r.id}"><b>#${r.id} · ${r.product}</b></a>${tradeinStatus(r.status)}</div>
                      <div class="small muted">${r.photos.length ? `${r.photos.length} ta rasm · ` : ""}${fmtDate(r.createdAt)}</div></div>`,
                  )}`,
                )
              : ""}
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

  // ── Nasiya (bo'lib to'lash): kompaniyalar ──
  /** «5 000 000» / «5000000» → son; bo'sh → 0; noto'g'ri → null */
  const sumField = (v: unknown): number | null => {
    const s = str(v).replace(/[\s,.'’]/g, "");
    if (!s) return 0;
    if (!/^\d+$/.test(s)) return null;
    const n = Number(s);
    return n <= AMOUNT_HARD_MAX ? n : null;
  };
  const percentField = (v: unknown, max = PERCENT_MAX): number | null => {
    const s = str(v).replace(",", ".") || "0";
    if (!/^\d+(\.\d{1,2})?$/.test(s)) return null;
    const n = Number(s);
    return n <= max ? n : null;
  };
  const EXAMPLE = 1_000_000;
  const nasiyaTabs = (on: "set" | "orders", count: number) =>
    tabs([
      ["/nasiya", "Kompaniyalar", on === "set"],
      ["/nasiya/orders", "Arizalar", on === "orders", count],
    ]);
  const companyUrl = (id: number) => `/nasiya/companies/${id}`;
  /** Kompaniya mijozga ko'rinmasa — sabablari. */
  const companyProblems = (x: CompanyFull): string[] => {
    const w: string[] = [];
    if (!x.isActive) w.push("O'chirilgan");
    if (x.channelChatId === null) w.push("Kanal ulanmagan");
    else if (!x.botIsAdmin) w.push(`Bot «${x.channelTitle}» kanalida admin emas`);
    if (!x.plans.some((p) => p.isActive)) w.push("Faol muddat yo'q");
    return w;
  };
  const companyNameField = (v: unknown) => str(v).replace(/\s+/g, " ");
  const CONDITION_ERR = `Shart matni 1–${CONDITION_MAX} belgi bo'lsin`;
  const conditionText = (v: unknown) => str(v).replace(/\r\n/g, "\n").replace(/\n{3,}/g, "\n\n");
  const PERCENT_ERR = `Foiz 0 dan ${PERCENT_MAX} gacha son bo'lsin (masalan 12 yoki 12.5)`;

  /** «Yangi kompaniya» — o'ng tarafdan ochiladigan oyna: barcha maydonlar bir joyda. */
  const planRow = html`<div class="plan-row">
      <label class="suffix"><input name="months" type="number" min="1" max="${MONTHS_MAX}" step="1" placeholder="6" aria-label="Oylar soni"><span>oy</span></label>
      <label class="suffix"><input name="percent" inputmode="decimal" pattern="[0-9]+([.,][0-9]{1,2})?" placeholder="20" aria-label="Ustama foiz"><span>%</span></label>
      <div class="ex">—</div>
      <button type="button" class="icon-only danger" data-remove title="Olib tashlash" aria-label="Olib tashlash">${icon("trash", 14)}</button>
    </div>`;
  const condRow = html`<div class="cond-row">
      <textarea name="condition" maxlength="${CONDITION_MAX}" rows="2" placeholder="Masalan: Pasport va 18 yoshdan katta bo'lish shart"></textarea>
      <button type="button" class="icon-only danger" data-remove title="Olib tashlash" aria-label="Olib tashlash">${icon("trash", 14)}</button>
    </div>`;
  const newCompanyDrawer = (c: Context) => {
    const err = c.req.query("new") ? c.req.query("err") : undefined;
    return html`<dialog class="drawer" id="new-company" aria-labelledby="nc-title">
      <form method="post" action="/nasiya/companies" id="nc-form" novalidate>
        <div class="drawer-h">
          <span class="chip violet">${icon("handshake", 18)}</span>
          <div><h3 id="nc-title">Yangi nasiya kompaniyasi</h3><p>Mijozlar uning takliflarini boshqa kompaniyalar bilan solishtiradi.</p></div>
          <button type="button" class="icon-only x" data-close title="Yopish" aria-label="Yopish">${icon("xCircle", 18)}</button>
        </div>
        <div class="drawer-b">
          <div class="flash err form-err ${err ? "on" : ""}" id="nc-err" role="alert">${icon("info")}<span>${err ?? ""}</span></div>

          <section class="fs">
            <div class="fs-t"><span class="step">1</span>Asosiy</div>
            <label class="field"><span>Kompaniya nomi <span class="req" aria-hidden="true">*</span></span>
              <input name="name" maxlength="${COMPANY_NAME_MAX}" placeholder="Masalan: Uzum Nasiya" autocomplete="off" required>
              <span class="hint">Mijozga takliflar ro'yxatida va zakaz tasdiqlanayotganda shu nom ko'rinadi.</span></label>
            <label class="switch"><input type="checkbox" class="tgl" name="active" value="1" checked>
              <span><b>Darhol yoqilsin</b><span class="hint">Kanal ulangach mijozlarga avtomatik ko'rinadi. O'chirsangiz — keyin kompaniya sahifasida yoqasiz.</span></span></label>
          </section>

          <section class="fs">
            <div class="fs-t"><span class="step">2</span>Muddatlar va foizlar <span class="req" aria-hidden="true">*</span></div>
            <div class="hint">Ustama nasiyaga qolgan summaga bir marta qo'shiladi. <b>Foiz mijozga ko'rsatilmaydi</b> — u faqat oylik va jami to'lovni ko'radi. Misol: ${fmtSum(EXAMPLE)} so'mlik tovar, boshlang'ich to'lovsiz.</div>
            <div class="plan-head"><span>Muddat</span><span>Foiz</span><span class="exh">Misol</span><span></span></div>
            <div class="plans" id="nc-plans">${planRow}</div>
            <div class="row" style="justify-content:space-between">
              <button type="button" id="nc-add-plan">${icon("plus", 14)}Muddat qo'shish</button>
              <span class="chips">Tez qo'shish: ${[3, 6, 9, 12, 18, 24].map((m) => html`<button type="button" data-months="${m}">${m} oy</button>`)}</span>
            </div>
          </section>

          <section class="fs">
            <div class="fs-t"><span class="step">3</span>Narx va boshlang'ich to'lov <span class="opt">ixtiyoriy</span></div>
            <div class="f2">
              <label class="field">Eng kam narx<span class="suffix"><input name="min" inputmode="numeric" placeholder="0"><span>so'm</span></span></label>
              <label class="field">Eng ko'p narx<span class="suffix"><input name="max" inputmode="numeric" placeholder="0"><span>so'm</span></span></label>
            </div>
            <label class="field">Eng kam boshlang'ich to'lov<span class="suffix"><input name="down" inputmode="decimal" placeholder="0"><span>%</span></span>
              <span class="hint">Narxdan foiz. 0 yoki bo'sh — chegara yo'q, boshlang'ich to'lovsiz ham mumkin. Shartga to'g'ri kelmasa, mijoz sababini ko'radi.</span></label>
          </section>

          <section class="fs">
            <div class="fs-t"><span class="step">4</span>Shartlar <span class="opt">ixtiyoriy</span></div>
            <div class="hint">Mijoz kompaniyani tanlaganda shu tartibda, raqamlangan holda ko'rinadi.</div>
            <div class="conds" id="nc-conds"></div>
            <div><button type="button" id="nc-add-cond">${icon("plus", 14)}Shart qo'shish</button></div>
          </section>

          <div class="note" style="margin:0">${icon("megaphone")}<span><b>Kanal</b> yaratilgandan keyin ulanadi: botni kompaniya kanaliga admin qiling — bot sizga ro'yxat yuboradi, «💳 Nasiya: <i>kompaniya nomi</i>» ni tanlang. Zakazlar shu kanalga tushadi.</span></div>
        </div>
        <div class="drawer-f">
          <button type="button" data-close>Bekor qilish</button>
          <button class="primary" id="nc-submit">${icon("plus")}Kompaniyani yaratish</button>
        </div>
      </form>
      <template id="nc-plan-tpl">${planRow}</template>
      <template id="nc-cond-tpl">${condRow}</template>
    </dialog>
    <script>
      (() => {
        const dlg = document.getElementById("new-company"), form = document.getElementById("nc-form");
        const plans = document.getElementById("nc-plans"), conds = document.getElementById("nc-conds"), errBox = document.getElementById("nc-err");
        const tpl = (id) => document.getElementById(id).content.firstElementChild.cloneNode(true);
        const fmt = (n) => Math.ceil(n).toLocaleString("ru-RU");
        const num = (v) => (v || "").trim().replace(",", ".");
        const open = () => { dlg.showModal(); form.elements.name.focus(); };
        document.querySelectorAll("[data-open-company]").forEach((b) => b.addEventListener("click", open));
        dlg.querySelectorAll("[data-close]").forEach((b) => b.addEventListener("click", () => dlg.close()));
        dlg.addEventListener("mousedown", (e) => { if (e.target === dlg) dlg.close(); }); // fonga bosilsa yopiladi

        const preview = (row) => {
          const m = parseInt(row.querySelector("[name=months]").value, 10), p = num(row.querySelector("[name=percent]").value);
          const ex = row.querySelector(".ex");
          if (m > 0 && /^[0-9]+([.][0-9]{1,2})?$/.test(p)) {
            const credit = ${EXAMPLE} + Math.round(${EXAMPLE} * Number(p) / 100);
            ex.innerHTML = "oyiga <b>" + fmt(credit / m) + "</b> · jami " + fmt(credit);
          } else ex.textContent = "—";
        };
        const sync = () => {
          const rows = plans.querySelectorAll(".plan-row");
          rows.forEach((r) => (r.querySelector("[data-remove]").disabled = rows.length === 1));
        };
        const addPlan = (months) => {
          let row = months ? [...plans.querySelectorAll(".plan-row")].find((r) => !r.querySelector("[name=months]").value) : null;
          if (!row) { row = tpl("nc-plan-tpl"); plans.appendChild(row); }
          if (months) row.querySelector("[name=months]").value = months;
          preview(row); sync();
          row.querySelector(months ? "[name=percent]" : "[name=months]").focus();
        };
        document.getElementById("nc-add-plan").addEventListener("click", () => addPlan());
        dlg.querySelectorAll("[data-months]").forEach((b) => b.addEventListener("click", () => addPlan(b.dataset.months)));
        document.getElementById("nc-add-cond").addEventListener("click", () => {
          const row = tpl("nc-cond-tpl"); conds.appendChild(row); row.querySelector("textarea").focus();
        });
        plans.addEventListener("input", (e) => { const r = e.target.closest(".plan-row"); if (r) preview(r); });
        dlg.addEventListener("click", (e) => {
          const rm = e.target.closest("[data-remove]");
          if (rm && !rm.disabled) { rm.closest(".plan-row, .cond-row").remove(); sync(); }
        });

        const fail = (msg, el) => {
          errBox.querySelector("span").textContent = msg; errBox.classList.add("on");
          errBox.scrollIntoView({ block: "nearest" }); if (el) el.focus();
        };
        form.addEventListener("submit", (e) => {
          errBox.classList.remove("on");
          const name = form.elements.name;
          if (!name.value.trim()) { e.preventDefault(); return fail("Kompaniya nomini yozing", name); }
          const seen = new Set(); let count = 0;
          for (const r of plans.querySelectorAll(".plan-row")) {
            const mi = r.querySelector("[name=months]"), pi = r.querySelector("[name=percent]");
            const m = mi.value.trim(), p = num(pi.value);
            if (!m && !p) continue;
            if (!/^[0-9]+$/.test(m) || +m < 1 || +m > ${MONTHS_MAX}) { e.preventDefault(); return fail("Oylar soni 1 dan ${MONTHS_MAX} gacha butun son bo'lsin", mi); }
            if (!/^[0-9]+([.][0-9]{1,2})?$/.test(p) || +p > ${PERCENT_MAX}) { e.preventDefault(); return fail(m + " oy uchun foizni yozing (0 dan ${PERCENT_MAX} gacha, masalan 20 yoki 12.5)", pi); }
            if (seen.has(+m)) { e.preventDefault(); return fail(m + " oylik muddat ikki marta yozilgan", mi); }
            seen.add(+m); count++;
          }
          if (!count) { e.preventDefault(); return fail("Kamida bitta muddat va foiz kiriting", plans.querySelector("[name=months]")); }
          document.getElementById("nc-submit").disabled = true;
        });
        sync();
        if (new URLSearchParams(location.search).has("new")) open();
      })();
    </script>`;
  };

  app.get("/nasiya", async (c) => {
    const [enabled, companies, count, perCompany] = await Promise.all([
      nasiyaEnabled(),
      listCompanies(),
      prisma.nasiyaOrder.count(),
      prisma.nasiyaOrder.groupBy({ by: ["companyId"], _count: { _all: true } }),
    ]);
    const orderCount = new Map(perCompany.map((r) => [r.companyId, r._count._all]));
    const ready = companies.filter(companyReady);
    const visible = enabled && ready.length > 0;

    return c.html(
      page(
        "Nasiya",
        "/nasiya",
        html`${heading("card", "Nasiya", "Nasiya kompaniyalari: har birining shartlari, muddat/foizlari va o'z kanali")}
        ${nasiyaTabs("set", count)}
        <div style="height:14px"></div>
        ${flashFrom(c)}
        <div class="grid">
          ${panel(
            "activity",
            "Holat",
            html`<div class="row" style="justify-content:space-between">
                ${enabled ? html`<span class="tag green">${icon("checkCircle", 13)}Yoqilgan</span>` : html`<span class="tag">${icon("xCircle", 13)}O'chirilgan</span>`}
                <form method="post" action="/nasiya/toggle" class="inline">
                  ${enabled
                    ? html`<button class="danger" onclick="return confirm('Nasiya o\\'chirilsinmi? Mijozlar botda «💳 Rasrochka (nasiya savdo)» tugmasini ko\\'rmaydi.')">${icon("eyeOff")}O'chirish</button>`
                    : html`<button class="primary">${icon("eye")}Yoqish</button>`}
                </form>
              </div>
              <p class="small ${visible ? "" : "muted"}">${visible
                ? `✅ Mijozlar botda «💳 Rasrochka (nasiya savdo)» tugmasini ko'radi — ${ready.length} ta kompaniya taklifi solishtiriladi.`
                : enabled
                  ? "⚠️ Yoqilgan, lekin tayyor kompaniya yo'q (kanal ulangan va kamida bitta faol muddati bor) — mijozlarga ko'rinmaydi."
                  : "Mijozlarga ko'rinmaydi."}</p>`,
          )}
          ${panel(
            "info",
            "Qanday ishlaydi",
            html`<ol class="small" style="margin:0;padding-left:18px;line-height:1.7">
              <li>Mijoz tovar nomi, narxi va boshlang'ich to'lovni yozadi.</li>
              <li>Bot barcha tayyor kompaniyalar bo'yicha har bir muddatga oylik to'lovni hisoblab ko'rsatadi (<b>foizlar ko'rsatilmaydi</b>).</li>
              <li>Mijoz kompaniyani, keyin muddatni tanlaydi — shartlar va oyma-oy to'lov grafigini ko'radi.</li>
              <li>«✅ Zakaz berish» — ariza shu kompaniyaning kanaliga tushadi, kompaniya mijoz bilan bog'lanadi.</li>
            </ol>`,
          )}
        </div>

        <div style="height:14px"></div>
        <div class="page-head" style="margin:6px 0 12px">
          <h2 class="h2i" style="font-size:16px">${icon("handshake")}Kompaniyalar <span class="tag">${companies.length}</span></h2>
          <button type="button" class="primary" data-open-company>${icon("plus")}Yangi kompaniya</button>
        </div>
        <div class="co-grid">
          ${companies.map((x, i) => {
            const problems = companyProblems(x);
            const active = x.plans.filter((p) => p.isActive);
            const limits = [x.minAmount ? `${fmtSum(x.minAmount)} dan` : "", x.maxAmount ? `${fmtSum(x.maxAmount)} gacha` : ""].filter(Boolean).join(" ");
            return html`<section class="card co">
              <div class="co-h">
                ${avatar(x.name, x.id * 47 + 11)}
                <div style="min-width:0">
                  <a class="nm" href="${companyUrl(x.id)}">${x.name}</a>
                  ${problems.length ? html`<span class="tag amber">Mijozlarga ko'rinmaydi</span>` : html`<span class="tag green">${icon("checkCircle", 12)}Faol</span>`}
                </div>
                <div class="ord">
                  <form method="post" action="${companyUrl(x.id)}/move" class="inline"><input type="hidden" name="dir" value="up"><button class="icon-only" title="Yuqoriga" aria-label="Yuqoriga" ${i === 0 ? "disabled" : ""}>${icon("arrowUp", 14)}</button></form>
                  <form method="post" action="${companyUrl(x.id)}/move" class="inline"><input type="hidden" name="dir" value="down"><button class="icon-only" title="Pastga" aria-label="Pastga" ${i === companies.length - 1 ? "disabled" : ""}>${icon("arrowDown", 14)}</button></form>
                </div>
              </div>
              <div class="co-terms">${active.length ? active.map((p) => html`<span>${p.months} oy · ${fmtPercent(p.percent)}%</span>`) : html`<span class="muted">Muddat yo'q</span>`}</div>
              <dl class="co-meta">
                <div><dt>Kanal</dt><dd>${x.channelChatId === null ? html`<span class="tag red">ulanmagan</span>` : x.botIsAdmin ? x.channelTitle : html`<span class="tag red">bot admin emas</span>`}</dd></div>
                <div><dt>Narx</dt><dd>${limits ? `${limits} so'm` : "chegara yo'q"}</dd></div>
                <div><dt>Boshlang'ich to'lov</dt><dd>${x.minDownPercent ? `kamida ${fmtPercent(x.minDownPercent)}%` : "ixtiyoriy"}</dd></div>
                <div><dt>Shartlar</dt><dd>${x.conditions.length} ta</dd></div>
                <div><dt>Arizalar</dt><dd><a href="/nasiya/orders?company=${x.id}">${orderCount.get(x.id) ?? 0} ta</a></dd></div>
              </dl>
              ${problems.length ? html`<div class="co-warn">${problems.map((w) => html`<span>• ${w}</span>`)}</div>` : ""}
              <div class="co-f"><a class="btn" href="${companyUrl(x.id)}">${icon("pencil")}Sozlash</a></div>
            </section>`;
          })}
          <button type="button" class="co-new" data-open-company>
            <div><span class="chip" style="margin:0 auto 8px">${icon("plus", 20)}</span>
            <b style="color:var(--text)">Nasiya kompaniyasi qo'shish</b>
            <div class="small">Nomi, muddat va foizlari, shartlari</div></div>
          </button>
        </div>
        ${newCompanyDrawer(c)}`,
      ),
    );
  });

  app.post("/nasiya/toggle", async (c) => {
    const enabled = await nasiyaEnabled();
    await setNasiyaEnabled(!enabled);
    if (enabled) return back(c, "/nasiya", "Nasiya o'chirildi — mijozlarga ko'rinmaydi");
    if ((await nasiyaAvailability()) === "ok") return back(c, "/nasiya", "Nasiya yoqildi — mijozlar botda «💳 Rasrochka (nasiya savdo)» tugmasini ko'radi");
    return back(c, "/nasiya", "Yoqildi, lekin tayyor kompaniya yo'qligi sababli mijozlarga hali ko'rinmaydi", "err");
  });

  /** Formadagi takrorlanuvchi maydon (months, percent, condition) → satrlar ro'yxati. */
  const many = (v: unknown): string[] => (Array.isArray(v) ? v : v === undefined ? [] : [v]).map(str);

  app.post("/nasiya/companies", async (c) => {
    const body = await c.req.parseBody({ all: true });
    const fail = (msg: string) => back(c, "/nasiya?new=1", msg, "err");
    const name = companyNameField(body.name);
    if (!name || name.length > COMPANY_NAME_MAX) return fail(`Kompaniya nomi 1–${COMPANY_NAME_MAX} belgi bo'lsin`);

    const months = many(body.months);
    const percents = many(body.percent);
    const plans: Array<{ months: number; percent: number }> = [];
    for (let i = 0; i < Math.max(months.length, percents.length); i++) {
      const m = months[i] ?? "";
      const p = percents[i] ?? "";
      if (!m && !p) continue;
      const n = Number(m);
      if (!/^\d+$/.test(m) || n < 1 || n > MONTHS_MAX) return fail(`Oylar soni 1 dan ${MONTHS_MAX} gacha butun son bo'lsin`);
      const percent = p ? percentField(p) : null;
      if (percent === null) return fail(`${n} oy: ${PERCENT_ERR}`);
      if (plans.some((x) => x.months === n)) return fail(`${n} oylik muddat ikki marta yozilgan`);
      plans.push({ months: n, percent });
    }
    if (!plans.length) return fail("Kamida bitta muddat va foiz kiriting");

    const min = sumField(body.min);
    const max = sumField(body.max);
    if (min === null || max === null) return fail("Narxni faqat raqamlarda yozing");
    if (min && max && min > max) return fail("Eng kam narx eng ko'pidan katta bo'lmasin");
    const down = percentField(body.down, MIN_DOWN_MAX);
    if (down === null) return fail(`Boshlang'ich to'lov foizi 0 dan ${MIN_DOWN_MAX} gacha son bo'lsin`);

    const conditions = many(body.condition).map(conditionText).filter(Boolean);
    if (conditions.some((t) => t.length > CONDITION_MAX)) return fail(CONDITION_ERR);

    const top = await prisma.nasiyaCompany.aggregate({ _max: { sortOrder: true } });
    const x = await prisma.nasiyaCompany.create({
      data: {
        name,
        isActive: str(body.active) === "1",
        sortOrder: (top._max.sortOrder ?? 0) + 10,
        minAmount: BigInt(min),
        maxAmount: BigInt(max),
        minDownPercent: down,
        plans: { create: plans.sort((a, b) => a.months - b.months) },
        conditions: { create: conditions.map((text, i) => ({ text, sortOrder: (i + 1) * 10 })) },
      },
    });
    return back(c, companyUrl(x.id), `«${name}» yaratildi — endi botni kompaniya kanaliga admin qilib, «💳 Nasiya: ${name}» ni tanlang`);
  });

  /** :id dagi kompaniya (yo'q bo'lsa — ro'yxatga qaytariladi). */
  const loadCompany = async (c: Context) => {
    const x = await getCompany(Number(c.req.param("id")));
    return x ?? null;
  };
  const notFound = (c: Context) => back(c, "/nasiya", "Kompaniya topilmadi", "err");

  app.get("/nasiya/companies/:id{[0-9]+}", async (c) => {
    const x = await loadCompany(c);
    if (!x) return notFound(c);
    const [count, orders] = await Promise.all([prisma.nasiyaOrder.count(), prisma.nasiyaOrder.count({ where: { companyId: x.id } })]);
    const url = companyUrl(x.id);
    const problems = companyProblems(x);
    const { plans, conditions } = x;

    return c.html(
      page(
        `Nasiya: ${x.name}`,
        "/nasiya",
        html`${heading(
          "handshake",
          x.name,
          html`Nasiya kompaniyasi · <a href="/nasiya/orders?company=${x.id}">${orders} ta ariza</a>`,
          html`<a class="btn" href="/nasiya">${icon("arrowLeft")}Kompaniyalar</a>`,
        )}
        ${nasiyaTabs("set", count)}
        <div style="height:14px"></div>
        ${flashFrom(c)}
        <div class="grid">
          ${panel(
            "activity",
            "Asosiy",
            html`<div class="row" style="justify-content:space-between">
                ${problems.length ? html`<span class="tag amber">Mijozlarga ko'rinmaydi</span>` : html`<span class="tag green">${icon("checkCircle", 13)}Mijozlarga ko'rinadi</span>`}
                <form method="post" action="${url}/toggle" class="inline">
                  ${x.isActive ? html`<button>${icon("eyeOff")}O'chirish</button>` : html`<button class="primary">${icon("eye")}Yoqish</button>`}
                </form>
              </div>
              ${problems.map((w) => html`<div class="small" style="color:var(--danger);margin:4px 0">• ${w}</div>`)}
              <form method="post" action="${url}" class="form" style="margin-top:12px">
                <label>Nomi (mijozga ko'rinadi) <input name="name" maxlength="${COMPANY_NAME_MAX}" value="${x.name}" required></label>
                <div><button class="primary">${icon("checkCircle")}Saqlash</button></div>
              </form>
              <form method="post" action="${url}/delete" class="inline" style="margin-top:12px">
                <button class="danger" onclick="return confirm('«${x.name.replace(/['\\]/g, "")}» o\\'chirib tashlansinmi? Muddatlar va shartlar ham o\\'chadi; arizalar tarixda qoladi.')">${icon("trash")}Kompaniyani o'chirib tashlash</button>
              </form>`,
          )}
          ${panel(
            "megaphone",
            "Kompaniya kanali",
            html`${x.channelChatId !== null
              ? html`<div><b>${x.channelTitle}</b> ${x.botIsAdmin ? html`<span class="tag green">bot admin</span>` : html`<span class="tag red">bot admin emas</span>`}</div>
                  <div class="small muted" style="margin:6px 0">ID <code>${String(x.channelChatId)}</code>${x.channelLink ? html` · <code>${x.channelLink}</code>` : ""}</div>
                  <form method="post" action="${url}/channel/unlink" class="inline">
                    <button class="danger" onclick="return confirm('Kanal uzilsinmi? Bu kompaniya mijozlarga ko\\'rsatilmaydi.')">${icon("trash")}Uzish</button>
                  </form>`
              : html`<span class="tag red">ulanmagan</span>`}
              <p class="small muted">Ulash: botni kompaniya kanaliga admin qiling — bot sizga tanlov yuboradi, «💳 Nasiya: ${x.name}» ni bosing (yoki kanalda <code>/link</code>). Mijozlar shu kompaniyani tanlab bergan zakazlar shu kanalga tushadi.</p>`,
          )}
          ${panel(
            "trending",
            "Narx va boshlang'ich to'lov",
            html`<form method="post" action="${url}/limits" class="form">
              <label>Eng kam narx, so'm (0 — chegara yo'q) <input name="min" inputmode="numeric" value="${x.minAmount ? fmtSum(x.minAmount) : "0"}"></label>
              <label>Eng ko'p narx, so'm (0 — chegara yo'q) <input name="max" inputmode="numeric" value="${x.maxAmount ? fmtSum(x.maxAmount) : "0"}"></label>
              <label>Eng kam boshlang'ich to'lov, narxdan % (0 — boshlang'ich to'lovsiz ham mumkin)
                <input name="down" inputmode="decimal" value="${fmtPercent(x.minDownPercent)}"></label>
              <div class="small muted">Mijoz narxi yoki boshlang'ich to'lovi bu shartlarga to'g'ri kelmasa, takliflar ro'yxatida kompaniya nomi ostida sababi yoziladi va uni tanlab bo'lmaydi.</div>
              <div><button class="primary">${icon("checkCircle")}Saqlash</button></div>
            </form>`,
          )}
        </div>

        <div style="height:14px"></div>
        ${panel(
          "calendar",
          "Muddatlar va foizlar",
          html`<div class="note">${icon("info")}<span>Foiz mijozga ko'rsatilmaydi — u faqat oylik va jami to'lovni ko'radi.
            <b>ustama = (narx − boshlang'ich to'lov) × foiz / 100</b>, <b>oylik to'lov = (narx − boshlang'ich + ustama) / oylar soni</b>. Misol ustunida ${fmtSum(EXAMPLE)} so'mlik tovar boshlang'ich to'lovsiz hisoblangan.</span></div>
          <div class="scroll"><table>
            <tr><th>Muddat</th><th>Foiz</th><th>Misol: jami / oylik</th><th>Holat</th><th></th></tr>
            ${plans.map((p) => {
              const r = calcNasiya(EXAMPLE, p.percent, p.months);
              return html`<tr>
                <td><b>${p.months} oy</b></td>
                <td><form method="post" action="${url}/plans/${p.id}" class="row" style="flex-wrap:nowrap;gap:6px">
                  <input name="percent" value="${fmtPercent(p.percent)}" inputmode="decimal" style="width:80px" required> %
                  <button title="Foizni saqlash">${icon("checkCircle")}Saqlash</button>
                </form></td>
                <td class="small">${fmtSum(r.total)} / <b>${fmtSum(r.monthly)}</b> so'm</td>
                <td>${p.isActive ? html`<span class="tag green">faol</span>` : html`<span class="tag">o'chiq</span>`}</td>
                <td><div class="row" style="flex-wrap:nowrap">
                  <form method="post" action="${url}/plans/${p.id}/toggle" class="inline"><button>${p.isActive ? html`${icon("eyeOff")}O'chirish` : html`${icon("eye")}Yoqish`}</button></form>
                  <form method="post" action="${url}/plans/${p.id}/delete" class="inline"><button class="danger icon-only" title="O'chirib tashlash" aria-label="O'chirib tashlash" onclick="return confirm('${p.months} oylik muddat o\\'chirilsinmi?')">${icon("trash")}</button></form>
                </div></td>
              </tr>`;
            })}
            ${plans.length ? "" : html`<tr><td colspan="5" class="empty">Muddat yo'q</td></tr>`}
          </table></div>
          <form method="post" action="${url}/plans" class="row" style="margin-top:12px">
            <input name="months" type="number" min="1" max="${MONTHS_MAX}" placeholder="Oy, masalan 6" required style="width:150px">
            <input name="percent" inputmode="decimal" placeholder="Foiz, masalan 20" required style="width:170px">
            <button class="primary">${icon("plus")}Muddat qo'shish</button>
          </form>`,
        )}

        <div style="height:14px"></div>
        ${panel(
          "info",
          "Kompaniya shartlari",
          html`<p class="small muted">Mijoz shu kompaniyani tanlaganda shartlar shu tartibda, raqamlangan holda ko'rsatiladi.</p>
          ${conditions.map(
            (y, i) => html`<div class="row" style="flex-wrap:nowrap;align-items:flex-start;margin:8px 0">
              <b style="min-width:24px;padding-top:8px">${i + 1}.</b>
              <form method="post" action="${url}/conditions/${y.id}" class="row" style="flex:1;flex-wrap:nowrap;align-items:flex-start">
                <textarea name="text" maxlength="${CONDITION_MAX}" required style="min-height:60px">${y.text}</textarea>
                <button title="Saqlash">${icon("checkCircle")}Saqlash</button>
              </form>
              <form method="post" action="${url}/conditions/${y.id}/move" class="inline"><input type="hidden" name="dir" value="up"><button class="icon-only" title="Yuqoriga" aria-label="Yuqoriga" ${i === 0 ? "disabled" : ""}>${icon("arrowUp")}</button></form>
              <form method="post" action="${url}/conditions/${y.id}/move" class="inline"><input type="hidden" name="dir" value="down"><button class="icon-only" title="Pastga" aria-label="Pastga" ${i === conditions.length - 1 ? "disabled" : ""}>${icon("arrowDown")}</button></form>
              <form method="post" action="${url}/conditions/${y.id}/delete" class="inline"><button class="danger icon-only" title="O'chirish" aria-label="O'chirish" onclick="return confirm('Shart o\\'chirilsinmi?')">${icon("trash")}</button></form>
            </div>`,
          )}
          ${conditions.length ? "" : html`<div class="empty">Shart kiritilmagan</div>`}
          <form method="post" action="${url}/conditions" class="form" style="max-width:none;margin-top:12px">
            <label>Yangi shart (${conditions.length + 1}-raqam bo'lib qo'shiladi)
              <textarea name="text" maxlength="${CONDITION_MAX}" required style="min-height:70px" placeholder="Masalan: Pasport va 18 yoshdan katta bo'lish shart"></textarea></label>
            <div><button class="primary">${icon("plus")}Shart qo'shish</button></div>
          </form>`,
        )}`,
      ),
    );
  });

  app.post("/nasiya/companies/:id{[0-9]+}", async (c) => {
    const x = await loadCompany(c);
    if (!x) return notFound(c);
    const name = companyNameField((await c.req.parseBody()).name);
    if (!name || name.length > COMPANY_NAME_MAX) return back(c, companyUrl(x.id), `Nom 1–${COMPANY_NAME_MAX} belgi bo'lsin`, "err");
    await prisma.nasiyaCompany.update({ where: { id: x.id }, data: { name } });
    return back(c, companyUrl(x.id), "Nom saqlandi");
  });

  app.post("/nasiya/companies/:id{[0-9]+}/toggle", async (c) => {
    const x = await loadCompany(c);
    if (!x) return notFound(c);
    await prisma.nasiyaCompany.update({ where: { id: x.id }, data: { isActive: !x.isActive } });
    return back(c, companyUrl(x.id), x.isActive ? `«${x.name}» o'chirildi — mijozlarga ko'rsatilmaydi` : `«${x.name}» yoqildi`);
  });

  app.post("/nasiya/companies/:id{[0-9]+}/delete", async (c) => {
    const x = await loadCompany(c);
    if (!x) return notFound(c);
    await prisma.nasiyaCompany.delete({ where: { id: x.id } });
    return back(c, "/nasiya", `«${x.name}» o'chirib tashlandi`);
  });

  app.post("/nasiya/companies/:id{[0-9]+}/move", async (c) => {
    const id = Number(c.req.param("id"));
    const dir = str((await c.req.parseBody()).dir) === "up" ? -1 : 1;
    const list = await prisma.nasiyaCompany.findMany({ orderBy: [{ sortOrder: "asc" }, { id: "asc" }], select: { id: true } });
    const i = list.findIndex((x) => x.id === id);
    const j = i + dir;
    if (i < 0 || j < 0 || j >= list.length) return c.redirect("/nasiya", 303);
    [list[i], list[j]] = [list[j]!, list[i]!];
    await prisma.$transaction(list.map((x, k) => prisma.nasiyaCompany.update({ where: { id: x.id }, data: { sortOrder: (k + 1) * 10 } })));
    return c.redirect("/nasiya", 303);
  });

  app.post("/nasiya/companies/:id{[0-9]+}/limits", async (c) => {
    const x = await loadCompany(c);
    if (!x) return notFound(c);
    const url = companyUrl(x.id);
    const body = await c.req.parseBody();
    const min = sumField(body.min);
    const max = sumField(body.max);
    const down = percentField(body.down, MIN_DOWN_MAX);
    if (min === null || max === null) return back(c, url, "Summani faqat raqamlarda yozing", "err");
    if (min && max && min > max) return back(c, url, "Eng kam narx eng ko'pidan katta bo'lmasin", "err");
    if (down === null) return back(c, url, `Boshlang'ich to'lov foizi 0 dan ${MIN_DOWN_MAX} gacha son bo'lsin`, "err");
    await prisma.nasiyaCompany.update({ where: { id: x.id }, data: { minAmount: BigInt(min), maxAmount: BigInt(max), minDownPercent: down } });
    return back(c, url, "Saqlandi");
  });

  app.post("/nasiya/companies/:id{[0-9]+}/channel/unlink", async (c) => {
    const x = await loadCompany(c);
    if (!x) return notFound(c);
    await clearCompanyChannel(x.id);
    return back(c, companyUrl(x.id), "Kanal uzildi");
  });

  // Muddatlar

  app.post("/nasiya/companies/:id{[0-9]+}/plans", async (c) => {
    const x = await loadCompany(c);
    if (!x) return notFound(c);
    const url = companyUrl(x.id);
    const body = await c.req.parseBody();
    const months = Number(str(body.months));
    const percent = str(body.percent) ? percentField(body.percent) : null;
    if (!Number.isInteger(months) || months < 1 || months > MONTHS_MAX) return back(c, url, `Oylar soni 1 dan ${MONTHS_MAX} gacha butun son bo'lsin`, "err");
    if (percent === null) return back(c, url, PERCENT_ERR, "err");
    if (x.plans.some((p) => p.months === months)) return back(c, url, `${months} oylik muddat allaqachon bor — foizini jadvalda o'zgartiring`, "err");
    await prisma.nasiyaPlan.create({ data: { companyId: x.id, months, percent } });
    return back(c, url, `${months} oy — ${fmtPercent(percent)}% qo'shildi`);
  });

  /** Shu kompaniyaga tegishli muddat (boshqa kompaniyanikini o'zgartirib bo'lmaydi). */
  const loadPlan = (c: Context) =>
    prisma.nasiyaPlan.findFirst({ where: { id: Number(c.req.param("pid")), companyId: Number(c.req.param("id")) } });

  app.post("/nasiya/companies/:id{[0-9]+}/plans/:pid{[0-9]+}", async (c) => {
    const url = companyUrl(Number(c.req.param("id")));
    const p = await loadPlan(c);
    if (!p) return back(c, url, "Topilmadi", "err");
    const body = await c.req.parseBody();
    const percent = str(body.percent) ? percentField(body.percent) : null;
    if (percent === null) return back(c, url, PERCENT_ERR, "err");
    await prisma.nasiyaPlan.update({ where: { id: p.id }, data: { percent } });
    return back(c, url, `${p.months} oy — foiz ${fmtPercent(percent)}% ga o'zgardi`);
  });

  app.post("/nasiya/companies/:id{[0-9]+}/plans/:pid{[0-9]+}/toggle", async (c) => {
    const url = companyUrl(Number(c.req.param("id")));
    const p = await loadPlan(c);
    if (!p) return back(c, url, "Topilmadi", "err");
    await prisma.nasiyaPlan.update({ where: { id: p.id }, data: { isActive: !p.isActive } });
    return back(c, url, `${p.months} oylik muddat ${p.isActive ? "o'chirildi" : "yoqildi"}`);
  });

  app.post("/nasiya/companies/:id{[0-9]+}/plans/:pid{[0-9]+}/delete", async (c) => {
    const url = companyUrl(Number(c.req.param("id")));
    const p = await loadPlan(c);
    if (!p) return back(c, url, "Topilmadi", "err");
    await prisma.nasiyaPlan.delete({ where: { id: p.id } });
    return back(c, url, `${p.months} oylik muddat o'chirib tashlandi`);
  });

  // Shartlar
  const loadCondition = (c: Context) =>
    prisma.nasiyaCondition.findFirst({ where: { id: Number(c.req.param("cid")), companyId: Number(c.req.param("id")) } });

  app.post("/nasiya/companies/:id{[0-9]+}/conditions", async (c) => {
    const x = await loadCompany(c);
    if (!x) return notFound(c);
    const url = companyUrl(x.id);
    const text = conditionText((await c.req.parseBody()).text);
    if (!text || text.length > CONDITION_MAX) return back(c, url, CONDITION_ERR, "err");
    const max = x.conditions.reduce((m, y) => Math.max(m, y.sortOrder), 0);
    await prisma.nasiyaCondition.create({ data: { companyId: x.id, text, sortOrder: max + 10 } });
    return back(c, url, "Shart qo'shildi");
  });

  app.post("/nasiya/companies/:id{[0-9]+}/conditions/:cid{[0-9]+}", async (c) => {
    const url = companyUrl(Number(c.req.param("id")));
    const y = await loadCondition(c);
    if (!y) return back(c, url, "Topilmadi", "err");
    const text = conditionText((await c.req.parseBody()).text);
    if (!text || text.length > CONDITION_MAX) return back(c, url, CONDITION_ERR, "err");
    await prisma.nasiyaCondition.update({ where: { id: y.id }, data: { text } });
    return back(c, url, "Shart saqlandi");
  });

  app.post("/nasiya/companies/:id{[0-9]+}/conditions/:cid{[0-9]+}/move", async (c) => {
    const companyId = Number(c.req.param("id"));
    const url = companyUrl(companyId);
    const id = Number(c.req.param("cid"));
    const dir = str((await c.req.parseBody()).dir) === "up" ? -1 : 1;
    const list = await prisma.nasiyaCondition.findMany({ where: { companyId }, orderBy: [{ sortOrder: "asc" }, { id: "asc" }], select: { id: true } });
    const i = list.findIndex((y) => y.id === id);
    const j = i + dir;
    if (i < 0 || j < 0 || j >= list.length) return c.redirect(url, 303);
    [list[i], list[j]] = [list[j]!, list[i]!];
    await prisma.$transaction(list.map((y, k) => prisma.nasiyaCondition.update({ where: { id: y.id }, data: { sortOrder: (k + 1) * 10 } })));
    return c.redirect(url, 303);
  });

  app.post("/nasiya/companies/:id{[0-9]+}/conditions/:cid{[0-9]+}/delete", async (c) => {
    const companyId = Number(c.req.param("id"));
    const res = await prisma.nasiyaCondition.deleteMany({ where: { id: Number(c.req.param("cid")), companyId } });
    return back(c, companyUrl(companyId), res.count ? "Shart o'chirildi" : "Topilmadi", res.count ? "ok" : "err");
  });

  // Arizalar
  app.get("/nasiya/orders", async (c) => {
    const status = c.req.query("status") ?? "";
    const company = Number(c.req.query("company")) || 0;
    const pageNo = Math.max(1, Number(c.req.query("page")) || 1);
    const where: Prisma.NasiyaOrderWhereInput = {
      ...(status in NASIYA_STATUS ? { status } : {}),
      ...(company ? { companyId: company } : {}),
    };
    const [total, all, orders, companies] = await Promise.all([
      prisma.nasiyaOrder.count({ where }),
      prisma.nasiyaOrder.count(),
      prisma.nasiyaOrder.findMany({ where, orderBy: { createdAt: "desc" }, skip: (pageNo - 1) * PAGE_SIZE, take: PAGE_SIZE, include: { user: true } }),
      prisma.nasiyaCompany.findMany({ orderBy: [{ sortOrder: "asc" }, { id: "asc" }], select: { id: true, name: true } }),
    ]);
    return c.html(
      page(
        "Nasiya arizalari",
        "/nasiya",
        html`${heading("card", "Nasiya", `Jami ${total} ta ariza`)}
        ${nasiyaTabs("orders", all)}
        <form class="toolbar" method="get" action="/nasiya/orders" style="margin-top:14px">
          <select name="company"><option value="">Barcha kompaniyalar</option>
            ${companies.map((x) => html`<option value="${x.id}" ${x.id === company ? "selected" : ""}>${x.name}</option>`)}
          </select>
          <select name="status"><option value="">Barcha holatlar</option>
            ${Object.entries(NASIYA_STATUS).map(([k, [l]]) => html`<option value="${k}" ${k === status ? "selected" : ""}>${l}</option>`)}
          </select>
          <button>${icon("search")}Ko'rsatish</button>
        </form>
        <div class="scroll"><table>
          <tr><th>#</th><th>Mijoz</th><th>Kompaniya</th><th>Tovar</th><th class="num">Narxi</th><th class="num">Boshlang'ich</th><th>Muddat</th><th class="num">Oylik</th><th class="num">Jami</th><th>Holat</th><th>Sana</th></tr>
          ${orders.map(
            (o) => html`<tr><td class="muted">${o.id}</td>
              <td>${person(o.user.fullName, o.userId, o.phone, `/clients/${String(o.userId)}`)}</td>
              <td>${o.companyId ? html`<a href="${companyUrl(o.companyId)}">${o.companyName}</a>` : o.companyName || html`<span class="muted">—</span>`}</td>
              <td>${o.product || html`<span class="muted">—</span>`}</td>
              <td class="num">${fmtSum(o.amount)}</td>
              <td class="num">${o.downPayment > 0n ? fmtSum(o.downPayment) : html`<span class="muted">—</span>`}</td>
              ${o.months > 0
                ? html`<td>${o.months} oy · ${fmtPercent(o.percent)}%</td>
                    <td class="num"><b>${fmtSum(o.monthly)}</b></td>
                    <td class="num">${fmtSum(o.total)}</td>`
                : html`<td colspan="3" class="small">${orderTerms(o).map(
                    (x) => html`<div>${x.months} oy · ${fmtPercent(x.percent)}% — oyiga <b>${fmtSum(x.monthly)}</b>, jami ${fmtSum(x.total)}</div>`,
                  )}</td>`}
              <td>${nasiyaStatus(o.status)}</td>
              <td class="small muted" title="${ago(o.createdAt)}">${fmtDate(o.createdAt)}</td></tr>`,
          )}
          ${orders.length ? "" : html`<tr><td colspan="11" class="empty">Ariza yo'q</td></tr>`}
        </table></div>
        ${pager(c, pageNo, total)}`,
      ),
    );
  });

  // ── Trade In ──
  const tradeinTabs = (on: "set" | "list", count: number) =>
    tabs([
      ["/tradein", "Sozlamalar", on === "set"],
      ["/tradein/requests", "Arizalar", on === "list", count],
    ]);

  app.get("/tradein", async (c) => {
    const today = startOfTashkentDay();
    const [enabled, ch, total, todayCount, newCount] = await Promise.all([
      tradeinEnabled(),
      tradeinChannel(),
      prisma.tradeInRequest.count(),
      prisma.tradeInRequest.count({ where: { createdAt: { gte: today } } }),
      prisma.tradeInRequest.count({ where: { status: "new" } }),
    ]);
    const visible = enabled && !!ch?.botIsAdmin;
    return c.html(
      page(
        "Trade In",
        "/tradein",
        html`${heading("refresh", "Trade In", "Mijoz eski tovarining nomi, holati va rasmlarini yuboradi — ariza Trade In kanaliga tushadi")}
        ${tradeinTabs("set", total)}
        <div style="height:14px"></div>
        ${flashFrom(c)}
        <div class="grid k3">
          ${kpi("refresh", total, "Jami arizalar", "blue", "", "/tradein/requests")}
          ${kpi("calendar", todayCount, "Bugun", "green")}
          ${kpi("clock", newCount, "Kanalga yuborilgan", "amber", "", "/tradein/requests?status=new")}
        </div>
        <div style="height:14px"></div>
        <div class="grid">
          ${panel(
            "activity",
            "Holat",
            html`<div class="row" style="justify-content:space-between">
                ${enabled ? html`<span class="tag green">${icon("checkCircle", 13)}Yoqilgan</span>` : html`<span class="tag">${icon("xCircle", 13)}O'chirilgan</span>`}
                <form method="post" action="/tradein/toggle" class="inline">
                  ${enabled
                    ? html`<button class="danger" onclick="return confirm('Trade In o\\'chirilsinmi? Mijozlar botda «🔄 Trade In» tugmasini ko\\'rmaydi.')">${icon("eyeOff")}O'chirish</button>`
                    : html`<button class="primary">${icon("eye")}Yoqish</button>`}
                </form>
              </div>
              <p class="small ${visible ? "" : "muted"}">${visible
                ? "✅ Mijozlar botda «🔄 Trade In (narxlash)» tugmasini ko'radi."
                : enabled
                  ? "⚠️ Yoqilgan, lekin kanal ulanmagan yoki bot kanalda admin emas — mijozlarga ko'rinmaydi."
                  : "Mijozlarga ko'rinmaydi."}</p>`,
          )}
          ${panel(
            "megaphone",
            "Arizalar kanali",
            ch
              ? html`<dl class="kv">
                  <dt>Kanal</dt><dd>${ch.title || String(ch.chatId)}</dd>
                  <dt>Holat</dt><dd>${ch.botIsAdmin ? html`<span class="tag green">bot admin</span>` : html`<span class="tag red">bot admin emas</span>`}</dd>
                  <dt>Xodimlar havolasi</dt><dd>${ch.link ? html`<a href="${ch.link}" target="_blank" rel="noopener">${ch.link}</a>` : "—"}</dd>
                </dl>
                <form method="post" action="/tradein/channel/unlink" class="inline" style="margin-top:10px">
                  <button class="danger" onclick="return confirm('Kanal uzilsinmi? Trade In arizalari qabul qilinmay qoladi.')">${icon("xCircle")}Kanalni uzish</button>
                </form>`
              : html`<p class="small"><span class="tag red">ulanmagan</span></p>
                <ol class="small" style="margin:0;padding-left:18px;line-height:1.7">
                  <li>Telegramda kanal oching va botni (@${botUsername}) <b>administrator</b> qiling: post joylash, tahrirlash, taklif havolasi.</li>
                  <li>Bot sizga shaxsiy xabar yuboradi — «🔄 Trade In arizalari» ni tanlang.</li>
                  <li>Yoki kanalda <code>/link</code> yuboring va o'sha tugmani bosing.</li>
                </ol>`,
          )}
          ${panel(
            "info",
            "Qanday ishlaydi",
            html`<ol class="small" style="margin:0;padding-left:18px;line-height:1.7">
              <li>Mijoz «🔄 Trade In» ni bosadi, tovar nomini va holatini yozadi.</li>
              <li>Xohlasa ${PHOTOS_MAX} tagacha rasm yuklaydi (ixtiyoriy).</li>
              <li>Tekshirib «✅ Yuborish» ni bosadi — ariza rasmlari bilan kanalga tushadi.</li>
              <li>Kanal xodimi «📞 Mijoz bilan bog'lanish» orqali mijozga narxni aytadi.</li>
            </ol>`,
          )}
        </div>`,
      ),
    );
  });

  app.post("/tradein/toggle", async (c) => {
    const enabled = await tradeinEnabled();
    await setTradeinEnabled(!enabled);
    if (enabled) return back(c, "/tradein", "Trade In o'chirildi — mijozlarga ko'rinmaydi");
    if ((await tradeinAvailability()) === "ok") return back(c, "/tradein", "Trade In yoqildi — mijozlar botda «🔄 Trade In» tugmasini ko'radi");
    return back(c, "/tradein", "Yoqildi, lekin kanal ulanmaganligi sababli mijozlarga hali ko'rinmaydi", "err");
  });

  app.post("/tradein/channel/unlink", async (c) => {
    await clearTradeinChannel();
    return back(c, "/tradein", "Kanal uzildi");
  });

  app.get("/tradein/requests", async (c) => {
    const status = c.req.query("status") ?? "";
    const q = (c.req.query("q") ?? "").trim().slice(0, 100);
    const pageNo = Math.max(1, Number(c.req.query("page")) || 1);
    const where: Prisma.TradeInRequestWhereInput = {
      ...(status in TRADEIN_STATUS ? { status } : {}),
      ...(q ? { OR: [{ product: { contains: q, mode: "insensitive" } }, { condition: { contains: q, mode: "insensitive" } }, { phone: { contains: q } }] } : {}),
    };
    const [total, all, list] = await Promise.all([
      prisma.tradeInRequest.count({ where }),
      prisma.tradeInRequest.count(),
      prisma.tradeInRequest.findMany({ where, orderBy: { createdAt: "desc" }, skip: (pageNo - 1) * PAGE_SIZE, take: PAGE_SIZE, include: { user: true } }),
    ]);
    return c.html(
      page(
        "Trade In arizalari",
        "/tradein",
        html`${heading("refresh", "Trade In", `Jami ${total} ta ariza`)}
        ${tradeinTabs("list", all)}
        <form class="toolbar" method="get" action="/tradein/requests" style="margin-top:14px">
          <input name="q" value="${q}" placeholder="Tovar, holati yoki telefon">
          <select name="status"><option value="">Barcha holatlar</option>
            ${Object.entries(TRADEIN_STATUS).map(([k, [l]]) => html`<option value="${k}" ${k === status ? "selected" : ""}>${l}</option>`)}
          </select>
          <button>${icon("search")}Ko'rsatish</button>
        </form>
        <div class="scroll"><table>
          <tr><th>#</th><th>Mijoz</th><th>Tovar</th><th>Holati</th><th class="num">Rasm</th><th>Holat</th><th>Sana</th></tr>
          ${list.map(
            (r) => html`<tr><td class="muted"><a href="/tradein/${r.id}">${r.id}</a></td>
              <td>${person(r.user.fullName, r.userId, r.phone, `/clients/${String(r.userId)}`)}</td>
              <td><a href="/tradein/${r.id}">${r.product}</a></td>
              <td class="small" style="max-width:360px;white-space:pre-line">${r.condition.length > 160 ? `${r.condition.slice(0, 159)}…` : r.condition}</td>
              <td class="num">${r.photos.length || html`<span class="muted">—</span>`}</td>
              <td>${tradeinStatus(r.status)}</td>
              <td class="small muted" title="${ago(r.createdAt)}">${fmtDate(r.createdAt)}</td></tr>`,
          )}
          ${list.length ? "" : html`<tr><td colspan="7" class="empty">Ariza yo'q</td></tr>`}
        </table></div>
        ${pager(c, pageNo, total)}`,
      ),
    );
  });

  app.get("/tradein/:id{[0-9]+}", async (c) => {
    const r = await prisma.tradeInRequest.findUnique({ where: { id: Number(c.req.param("id")) }, include: { user: true } });
    if (!r) return c.html(page("Topilmadi", "/tradein", html`<h1>Ariza topilmadi</h1><a class="btn" href="/tradein/requests">${icon("arrowLeft")}Arizalar</a>`), 404);
    const post = postUrl(r.channelChatId, r.channelMessageId);
    return c.html(
      page(
        `Trade In #${r.id}`,
        "/tradein",
        html`<p><a class="btn" href="/tradein/requests">${icon("arrowLeft")}Arizalar</a></p>
        ${heading("refresh", `Trade In #${r.id} · ${r.product}`, html`${tradeinStatus(r.status)} · ${fmtDate(r.createdAt)}`, post ? html`<a class="btn" href="${post}" target="_blank" rel="noopener">${icon("send")}Kanaldagi post</a>` : "")}
        <div class="cols">
          ${panel(
            "image",
            `Rasmlar (${r.photos.length})`,
            r.photos.length
              ? html`<div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(160px,1fr));gap:10px">${r.photos.map(
                  (_, i) => html`<a href="/tradein/${r.id}/photo/${i}" target="_blank" rel="noopener"><img src="/tradein/${r.id}/photo/${i}" alt="Rasm ${i + 1}" loading="lazy" style="width:100%;aspect-ratio:1;object-fit:cover;border-radius:10px;border:1px solid var(--line, #e5e7eb)"></a>`,
                )}</div>`
              : html`<div class="muted">Mijoz rasm yuklamagan</div>`,
          )}
          <div class="stack">
            ${panel(
              "package",
              "Ariza",
              html`<dl class="kv">
                <dt>Tovar</dt><dd><b>${r.product}</b></dd>
                <dt>Holati</dt><dd style="white-space:pre-line">${r.condition}</dd>
                <dt>Telefon</dt><dd>${r.phone}</dd>
              </dl>`,
            )}
            ${panel("users", "Mijoz", person(r.user.fullName, r.userId, r.user.username ? `@${r.user.username}` : r.phone, `/clients/${String(r.userId)}`))}
          </div>
        </div>`,
      ),
    );
  });

  /** Ariza rasmi — Telegram serveridan olib beriladi (bot tokeni brauzerga chiqmaydi). */
  app.get("/tradein/:id{[0-9]+}/photo/:n{[0-9]+}", async (c) => {
    const r = await prisma.tradeInRequest.findUnique({ where: { id: Number(c.req.param("id")) }, select: { photos: true } });
    const fileId = r?.photos[Number(c.req.param("n"))];
    if (!fileId) return c.text("Not found", 404);
    try {
      const file = await api.getFile(fileId);
      if (!file.file_path) return c.text("Not found", 404);
      const res = await fetch(`https://api.telegram.org/file/bot${config.BOT_TOKEN}/${file.file_path}`);
      if (!res.ok || !res.body) return c.text("Telegram error", 502);
      return new Response(res.body, {
        headers: { "Content-Type": res.headers.get("content-type")?.startsWith("image/") ? res.headers.get("content-type")! : "image/jpeg", "Cache-Control": "private, max-age=3600" },
      });
    } catch (err) {
      logger.warn({ err }, "tradein photo fetch failed");
      return c.text("Telegram error", 502);
    }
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
