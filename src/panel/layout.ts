import { html, raw } from "hono/html";
import type { HtmlEscapedString } from "hono/utils/html";
import { icon, type IconName } from "./icons.ts";

export type Html = HtmlEscapedString | Promise<HtmlEscapedString>;

const NAV: Array<[string, IconName, string]> = [
  ["/", "dashboard", "Bosh sahifa"],
  ["/clients", "users", "Mijozlar"],
  ["/orders", "package", "Zakazlar"],
  ["/nasiya", "card", "Nasiya"],
  ["/tradein", "refresh", "Trade In"],
  ["/members", "megaphone", "Kanal a'zolari"],
  ["/broadcasts", "send", "Xabar yuborish"],
  ["/categories", "folder", "Kategoriyalar"],
];

/** Toshkent vaqti: 2026-12-05 14:30 */
export function fmtDate(d: Date | null | undefined): string {
  if (!d) return "—";
  return new Date(d.getTime() + 5 * 3600_000).toISOString().slice(0, 16).replace("T", " ");
}

/** «5 daqiqa oldin» */
export function ago(d: Date | null | undefined): string {
  if (!d) return "—";
  const s = Math.max(0, Math.round((Date.now() - d.getTime()) / 1000));
  if (s < 60) return "hozirgina";
  if (s < 3600) return `${Math.floor(s / 60)} daqiqa oldin`;
  if (s < 86400) return `${Math.floor(s / 3600)} soat oldin`;
  if (s < 7 * 86400) return `${Math.floor(s / 86400)} kun oldin`;
  return fmtDate(d).slice(0, 10);
}

export const STATUS_LABEL: Record<string, string> = {
  new: "Yangi",
  taken: "Bog'lanildi",
  sold: "Sotildi",
  cancelled: "Bekor qilingan",
};

const STATUS_STYLE: Record<string, [IconName, string]> = {
  new: ["sparkle", "blue"],
  taken: ["handshake", "amber"],
  sold: ["checkCircle", "green"],
  cancelled: ["xCircle", "red"],
};

/** Zakaz holati: ikonka + rangli belgi. */
export function statusBadge(status: string) {
  const [ic, color] = STATUS_STYLE[status] ?? ["sparkle", ""];
  return html`<span class="tag ${color}">${icon(ic, 13)}${STATUS_LABEL[status] ?? status}</span>`;
}

const MEMBER_EVENT: Record<string, [IconName, string, string]> = {
  join: ["userPlus", "green", "Qo'shildi"],
  leave: ["userMinus", "red", "Chiqib ketdi"],
  kick: ["userX", "red", "Chiqarildi"],
};

export function memberEventBadge(kind: string) {
  const [ic, color, label] = MEMBER_EVENT[kind] ?? ["activity", "", kind];
  return html`<span class="tag ${color}">${icon(ic, 13)}${label}</span>`;
}

export function memberEventIcon(kind: string) {
  const [ic, color] = MEMBER_EVENT[kind] ?? ["activity", ""];
  return html`<span class="chip ${color}">${icon(ic, 16)}</span>`;
}

/** Ism bosh harflaridan avatar; rangi ID dan (har doim bir xil). */
export function avatar(name: string, id: bigint | number | string) {
  const letters =
    name
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((w) => [...w][0]?.toUpperCase() ?? "")
      .join("") || "?";
  const hue = Number(BigInt(String(id).replace(/\D/g, "") || "0") % 360n);
  return html`<span class="av" style="--h:${hue}">${letters}</span>`;
}

/** Avatar + ism + izoh qatori. */
export function person(name: string, id: bigint | number | string, sub: unknown = "", href?: string) {
  const n = name || String(id);
  return html`<div class="person">${avatar(n, id)}<div class="pi">${href ? html`<a href="${href}" class="pn">${n}</a>` : html`<span class="pn">${n}</span>`}${sub ? html`<div class="ps">${sub}</div>` : ""}</div></div>`;
}

/** Sahifa sarlavhasi: ikonka + matn (+ izoh va tugmalar). */
export function heading(ic: IconName, text: string, sub: unknown = "", actions: unknown = "") {
  return html`<div class="page-head">
    <div><h1>${icon(ic, 22)}<span>${text}</span></h1>${sub ? html`<p class="sub">${sub}</p>` : ""}</div>
    ${actions ? html`<div class="row">${actions}</div>` : ""}
  </div>`;
}

export type Tone = "blue" | "green" | "amber" | "red" | "violet" | "slate";

/** KPI karta: rangli ikonka, katta raqam, izoh. */
export function kpi(ic: IconName, value: number | string, label: string, tone: Tone = "blue", hint: unknown = "", href?: string) {
  const body = html`${icon(ic, 20)}<div><div class="n">${value}</div><div class="l">${label}</div>${hint ? html`<div class="h">${hint}</div>` : ""}</div>`;
  return href ? html`<a class="card kpi ${tone}" href="${href}">${body}</a>` : html`<div class="card kpi ${tone}">${body}</div>`;
}

/** Sarlavhali blok. */
export function panel(ic: IconName, title: string, body: unknown, action: unknown = "", cls = "") {
  return html`<section class="card panel ${cls}">
    <div class="panel-h"><h2 class="h2i">${icon(ic)}${title}</h2>${action}</div>
    <div class="panel-b">${body}</div>
  </section>`;
}

/** Tablar: [href, label, active, count?] */
export function tabs(items: Array<[string, string, boolean, (number | undefined)?]>) {
  return html`<div class="tabs">${items.map(
    ([href, label, on, n]) => html`<a href="${href}" class="${on ? "on" : ""}">${label}${n !== undefined ? html`<span class="cnt">${n}</span>` : ""}</a>`,
  )}</div>`;
}

export function flash(msg?: string, kind: "ok" | "err" = "ok"): Html | string {
  return msg ? html`<div class="flash ${kind}">${icon(kind === "ok" ? "checkCircle" : "info")}<span>${msg}</span></div>` : "";
}

const CSS = `
  :root {
    --bg:#f3f5f9; --card:#fff; --text:#0f172a; --muted:#64748b; --line:#e6e9f0; --soft:#f8fafc;
    --accent:#4f46e5; --accent-soft:#eef2ff; --danger:#dc2626; --ok:#059669; --warn:#d97706;
    --side:#0f172a; --side-text:#94a3b8; --side-hover:#1e293b;
    --shadow:0 1px 2px rgba(15,23,42,.04),0 2px 8px rgba(15,23,42,.04);
  }
  @media (prefers-color-scheme: dark) {
    :root {
      --bg:#0b0e14; --card:#141821; --text:#e6e9ef; --muted:#8b95a7; --line:#232836; --soft:#181c26;
      --accent:#818cf8; --accent-soft:#1e1b4b; --danger:#f87171; --ok:#34d399; --warn:#fbbf24;
      --side:#080a0f; --side-text:#8b95a7; --side-hover:#141821; --shadow:none;
    }
  }
  * { box-sizing:border-box; }
  body { margin:0; font:14px/1.5 Inter,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif; background:var(--bg); color:var(--text); }
  a { color:var(--accent); text-decoration:none; } a:hover { text-decoration:underline; }
  .ic { flex:none; vertical-align:-3px; }

  /* ── Karkas: yon menyu + yuqori panel ── */
  .shell { display:grid; grid-template-columns:240px 1fr; min-height:100vh; }
  aside { background:var(--side); color:var(--side-text); display:flex; flex-direction:column; position:sticky; top:0; height:100vh; padding:18px 12px; }
  .brand { display:flex; align-items:center; gap:10px; color:#fff; font-weight:700; font-size:16px; padding:4px 10px 22px; }
  .brand .logo { display:grid; place-items:center; width:34px; height:34px; border-radius:10px; background:linear-gradient(135deg,#6366f1,#8b5cf6); color:#fff; }
  .brand small { display:block; font-weight:500; font-size:11px; color:var(--side-text); letter-spacing:.04em; }
  .nav-t { font-size:11px; text-transform:uppercase; letter-spacing:.08em; padding:6px 10px; opacity:.7; }
  aside nav { display:grid; gap:2px; }
  aside nav a { display:flex; align-items:center; gap:10px; padding:9px 10px; border-radius:8px; color:var(--side-text); font-weight:500; }
  aside nav a:hover { background:var(--side-hover); color:#fff; text-decoration:none; }
  aside nav a.on { background:rgba(99,102,241,.18); color:#fff; box-shadow:inset 3px 0 0 #818cf8; }
  aside nav a.on .ic { color:#a5b4fc; }
  aside .foot { margin-top:auto; }
  aside .foot button { width:100%; justify-content:flex-start; background:transparent; border-color:transparent; color:var(--side-text); }
  aside .foot button:hover { background:var(--side-hover); color:#fff; border-color:transparent; }
  .topbar { position:sticky; top:0; z-index:5; display:flex; align-items:center; gap:16px; padding:12px 28px; background:color-mix(in srgb,var(--card) 88%,transparent); backdrop-filter:blur(8px); border-bottom:1px solid var(--line); }
  .crumbs { color:var(--muted); font-size:13px; } .crumbs b { color:var(--text); font-weight:600; }
  .topbar form { margin-left:auto; position:relative; }
  .topbar form .ic { position:absolute; left:10px; top:50%; transform:translateY(-50%); color:var(--muted); }
  .topbar input { width:300px; padding-left:32px; background:var(--soft); }
  .today { color:var(--muted); font-size:13px; white-space:nowrap; }
  main { padding:24px 28px 64px; max-width:1320px; }

  /* ── Sarlavha ── */
  .page-head { display:flex; align-items:flex-end; justify-content:space-between; gap:12px; flex-wrap:wrap; margin-bottom:18px; }
  h1 { font-size:22px; margin:0; display:flex; align-items:center; gap:10px; letter-spacing:-.01em; }
  h1 .ic { color:var(--accent); }
  .sub { margin:4px 0 0; color:var(--muted); }
  h2 { font-size:15px; margin:24px 0 10px; }
  h2.h2i { display:flex; align-items:center; gap:8px; margin:0; } h2.h2i .ic { color:var(--muted); }

  /* ── Kartalar ── */
  .card { background:var(--card); border:1px solid var(--line); border-radius:12px; padding:16px; box-shadow:var(--shadow); }
  .grid { display:grid; grid-template-columns:repeat(auto-fit,minmax(200px,1fr)); gap:14px; }
  .grid.k3 { grid-template-columns:repeat(3,minmax(0,1fr)); }
  @media (max-width: 1000px) { .grid.k3 { grid-template-columns:repeat(2,minmax(0,1fr)); } }
  .cols { display:grid; grid-template-columns:minmax(0,2fr) minmax(0,1fr); gap:14px; margin-top:14px; align-items:start; }
  .cols2 { display:grid; grid-template-columns:1fr 1fr; gap:14px; margin-top:14px; align-items:start; }
  .stack { display:grid; gap:14px; }
  .panel { padding:0; overflow:hidden; }
  .panel-h { display:flex; align-items:center; justify-content:space-between; gap:8px; padding:14px 16px; border-bottom:1px solid var(--line); }
  .panel-h a { font-size:13px; }
  .panel-b { padding:14px 16px; }
  .panel-b:has(> table), .panel-b:has(> .scroll), .panel-b:has(> .feed) { padding:0; }
  .panel table, .panel .scroll table { border:0; border-radius:0; box-shadow:none; }

  .kpi { display:flex; gap:14px; align-items:center; color:inherit; }
  a.kpi:hover { text-decoration:none; border-color:var(--accent); }
  .kpi > .ic { box-sizing:content-box; padding:10px; border-radius:10px; color:var(--c); background:color-mix(in srgb,var(--c) 12%,transparent); }
  .kpi .n { font-size:24px; font-weight:700; line-height:1.1; font-variant-numeric:tabular-nums; }
  .kpi .l { color:var(--muted); font-size:13px; }
  .kpi .h { font-size:12px; margin-top:2px; }
  .blue { --c:#4f46e5; } .green { --c:#059669; } .amber { --c:#d97706; } .red { --c:#dc2626; } .violet { --c:#7c3aed; } .slate { --c:#64748b; }
  @media (prefers-color-scheme: dark) { .blue { --c:#818cf8; } .green { --c:#34d399; } .amber { --c:#fbbf24; } .red { --c:#f87171; } .violet { --c:#a78bfa; } .slate { --c:#94a3b8; } }
  .up { color:var(--ok); } .down { color:var(--danger); }

  /* ── Jadval ── */
  table { width:100%; border-collapse:collapse; background:var(--card); border:1px solid var(--line); border-radius:12px; overflow:hidden; box-shadow:var(--shadow); }
  th, td { text-align:left; padding:10px 14px; border-bottom:1px solid var(--line); vertical-align:middle; }
  th { font-size:11.5px; text-transform:uppercase; letter-spacing:.05em; color:var(--muted); font-weight:600; background:var(--soft); white-space:nowrap; }
  tr:last-child td { border-bottom:0; }
  tbody tr:hover td, table tr:hover td { background:color-mix(in srgb,var(--accent) 4%,transparent); }
  td.num, th.num { text-align:right; font-variant-numeric:tabular-nums; }
  .scroll { overflow-x:auto; border-radius:12px; }
  .empty { text-align:center; padding:28px 14px; color:var(--muted); }

  /* ── Odam / avatar ── */
  .person { display:flex; align-items:center; gap:10px; min-width:0; }
  .av { flex:none; display:grid; place-items:center; width:34px; height:34px; border-radius:50%; font-size:12.5px; font-weight:700; color:hsl(var(--h) 55% 35%); background:hsl(var(--h) 70% 92%); }
  @media (prefers-color-scheme: dark) { .av { color:hsl(var(--h) 70% 80%); background:hsl(var(--h) 35% 22%); } }
  .av.lg { width:56px; height:56px; font-size:19px; }
  .pi { min-width:0; } .pn { font-weight:600; color:var(--text); } a.pn:hover { color:var(--accent); }
  .ps { font-size:12.5px; color:var(--muted); white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }

  /* ── Belgilar ── */
  .tag { display:inline-flex; align-items:center; gap:5px; padding:2px 9px; border-radius:99px; font-size:12px; font-weight:500; white-space:nowrap; color:var(--c,var(--muted)); background:color-mix(in srgb,var(--c,var(--muted)) 12%,transparent); }
  .chip { display:grid; place-items:center; width:32px; height:32px; border-radius:50%; flex:none; color:var(--c,var(--muted)); background:color-mix(in srgb,var(--c,var(--muted)) 12%,transparent); }

  /* ── Lenta (faollik) ── */
  .feed { list-style:none; margin:0; padding:0; }
  .feed li { display:flex; gap:12px; align-items:center; padding:11px 16px; border-bottom:1px solid var(--line); }
  .feed li:last-child { border-bottom:0; }
  .feed .ft { flex:1; min-width:0; } .feed .ft b { font-weight:600; }
  .feed .fm { font-size:12.5px; color:var(--muted); }

  /* ── Tablar ── */
  .tabs { display:inline-flex; gap:2px; padding:3px; background:var(--card); border:1px solid var(--line); border-radius:10px; }
  .tabs a { padding:6px 12px; border-radius:7px; color:var(--muted); font-weight:500; display:inline-flex; gap:6px; align-items:center; }
  .tabs a:hover { color:var(--text); text-decoration:none; }
  .tabs a.on { background:var(--accent-soft); color:var(--accent); }
  .tabs .cnt { font-size:11.5px; padding:0 7px; border-radius:99px; background:var(--soft); color:var(--muted); }
  .tabs a.on .cnt { background:var(--accent); color:#fff; }

  /* ── Forma va tugmalar ── */
  form.inline { display:inline; margin:0; }
  input, select, textarea { font:inherit; color:inherit; background:var(--card); border:1px solid var(--line); border-radius:8px; padding:7px 10px; }
  input:focus, select:focus { outline:2px solid color-mix(in srgb,var(--accent) 40%,transparent); outline-offset:0; border-color:var(--accent); }
  button, .btn { font:inherit; font-weight:500; cursor:pointer; border:1px solid var(--line); background:var(--card); color:var(--text); border-radius:8px; padding:7px 12px; display:inline-flex; align-items:center; gap:6px; white-space:nowrap; }
  button:hover, .btn:hover { border-color:var(--accent); text-decoration:none; }
  button.icon-only { padding:6px 8px; }
  button:disabled { opacity:.35; cursor:default; border-color:var(--line); }
  .primary { background:var(--accent); border-color:var(--accent); color:#fff; }
  .primary:hover { filter:brightness(1.08); }
  .danger { color:var(--danger); border-color:color-mix(in srgb,var(--danger) 45%,transparent); }
  .row { display:flex; gap:8px; align-items:center; flex-wrap:wrap; }
  .spacer { flex:1; }
  .toolbar { display:flex; gap:8px; align-items:center; flex-wrap:wrap; margin-bottom:14px; }
  .form { display:grid; gap:12px; max-width:560px; }
  .form label { display:grid; gap:4px; font-size:13px; color:var(--muted); font-weight:500; }
  .flash { display:flex; gap:8px; align-items:center; padding:10px 14px; border-radius:10px; margin-bottom:16px; color:var(--c); background:color-mix(in srgb,var(--c) 10%,transparent); border:1px solid color-mix(in srgb,var(--c) 30%,transparent); }
  .flash.ok { --c:var(--ok); } .flash.err { --c:var(--danger); }
  .note { display:flex; gap:10px; align-items:flex-start; padding:12px 14px; border-radius:10px; background:var(--accent-soft); color:var(--text); font-size:13px; margin-bottom:14px; }
  .note .ic { color:var(--accent); margin-top:2px; }
  .pager { display:flex; gap:8px; margin-top:14px; align-items:center; justify-content:flex-end; }
  code { font-size:12px; background:var(--soft); border:1px solid var(--line); padding:1px 6px; border-radius:5px; word-break:break-all; }
  .muted { color:var(--muted); } .small { font-size:12.5px; }

  /* ── Diagramma chiziqlari ── */
  .bars div { display:flex; align-items:center; gap:10px; margin:9px 0; }
  .bars .k { width:150px; flex:none; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
  .bars .t { flex:1; height:8px; border-radius:99px; background:var(--soft); overflow:hidden; }
  .bars .b { display:block; height:100%; border-radius:99px; background:linear-gradient(90deg,#6366f1,#8b5cf6); }
  .bars .num { width:36px; text-align:right; font-weight:600; font-variant-numeric:tabular-nums; }

  /* ── Profil ── */
  .profile { display:flex; gap:16px; align-items:center; }
  .profile h1 { font-size:20px; }
  dl.kv { display:grid; grid-template-columns:auto 1fr; gap:8px 16px; margin:0; }
  dl.kv dt { color:var(--muted); font-size:13px; } dl.kv dd { margin:0; font-weight:500; }

  /* ── Ommaviy xabar ── */
  textarea { width:100%; resize:vertical; min-height:150px; line-height:1.5; }
  textarea:focus { outline:2px solid color-mix(in srgb,var(--accent) 40%,transparent); border-color:var(--accent); }
  .bc-form { max-width:none; }
  .counter { font-size:12px; color:var(--muted); text-align:right; } .counter.over { color:var(--danger); font-weight:600; }
  .tg-preview { background:#8eb3d1; background-image:linear-gradient(160deg,#a7c4dc,#7fa6c6); border-radius:12px; padding:18px; min-height:220px; display:flex; align-items:flex-end; }
  @media (prefers-color-scheme: dark) { .tg-preview { background:#0e1621; background-image:none; } }
  .tg-msg { background:var(--card); border-radius:12px 12px 12px 4px; max-width:340px; overflow:hidden; box-shadow:0 1px 2px rgba(0,0,0,.15); }
  .tg-msg img { display:block; width:100%; max-height:360px; object-fit:cover; }
  .tg-msg .tx { padding:8px 12px; white-space:pre-wrap; word-break:break-word; font-size:14px; }
  .tg-msg .tx:empty { display:none; }
  .progress { height:8px; border-radius:99px; background:var(--soft); overflow:hidden; min-width:120px; }
  .progress span { display:block; height:100%; background:linear-gradient(90deg,#6366f1,#8b5cf6); }
  .bc-text { max-width:420px; white-space:pre-wrap; word-break:break-word; display:-webkit-box; -webkit-line-clamp:3; -webkit-box-orient:vertical; overflow:hidden; }

  /* ── O'ng tarafdan ochiladigan oyna (drawer) ── */
  dialog.drawer { position:fixed; inset:0 0 0 auto; margin:0; width:min(580px,100vw); max-width:100vw; height:100dvh; max-height:100dvh; padding:0; border:0; border-left:1px solid var(--line); background:var(--card); color:var(--text); box-shadow:-16px 0 48px rgba(15,23,42,.22); }
  dialog.drawer[open] { display:flex; animation:drawer-in .24s cubic-bezier(.2,.8,.2,1); }
  dialog.drawer::backdrop { background:rgba(15,23,42,.45); backdrop-filter:blur(2px); }
  @keyframes drawer-in { from { transform:translateX(100%); } to { transform:none; } }
  @media (prefers-reduced-motion: reduce) { dialog.drawer[open] { animation:none; } }
  .drawer > form { display:flex; flex-direction:column; width:100%; height:100%; margin:0; }
  .drawer-h { display:flex; align-items:flex-start; gap:12px; padding:18px 22px; border-bottom:1px solid var(--line); }
  .drawer-h h3 { margin:0; font-size:17px; letter-spacing:-.01em; }
  .drawer-h p { margin:2px 0 0; color:var(--muted); font-size:13px; }
  .drawer-h .x { margin-left:auto; }
  .drawer-b { flex:1; overflow-y:auto; padding:20px 22px 28px; display:grid; gap:26px; align-content:start; }
  .drawer-f { display:flex; justify-content:flex-end; gap:8px; padding:14px 22px; border-top:1px solid var(--line); background:var(--soft); }
  .drawer-f .primary { padding:8px 16px; }
  .fs { display:grid; gap:12px; }
  .fs-t { display:flex; align-items:center; gap:10px; font-weight:600; font-size:14px; }
  .fs-t .step { display:grid; place-items:center; width:24px; height:24px; border-radius:50%; font-size:12px; font-weight:700; color:var(--accent); background:var(--accent-soft); flex:none; }
  .fs-t .opt { margin-left:auto; font-size:11.5px; font-weight:500; color:var(--muted); background:var(--soft); border:1px solid var(--line); padding:1px 8px; border-radius:99px; }
  .fs > .hint, .field .hint { font-size:12px; color:var(--muted); font-weight:400; }
  .field { display:grid; gap:5px; font-size:13px; font-weight:500; }
  .field input:not([type=checkbox]), .field textarea { width:100%; }
  .req { color:var(--danger); }
  .f2 { display:grid; grid-template-columns:1fr 1fr; gap:12px; }
  .suffix { position:relative; display:block; }
  .suffix input { width:100%; padding-right:46px; }
  .suffix > span { position:absolute; right:10px; top:50%; transform:translateY(-50%); color:var(--muted); font-size:12.5px; pointer-events:none; }
  .plan-head, .plan-row { display:grid; grid-template-columns:104px 104px minmax(0,1fr) 34px; gap:8px; align-items:center; }
  .plan-head { font-size:11.5px; text-transform:uppercase; letter-spacing:.05em; color:var(--muted); font-weight:600; }
  .plans { display:grid; gap:8px; }
  .plan-row .ex { font-size:12.5px; color:var(--muted); white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
  .plan-row .ex b { color:var(--text); }
  .chips { display:inline-flex; gap:6px; flex-wrap:wrap; align-items:center; font-size:12.5px; color:var(--muted); }
  .chips button { padding:3px 10px; border-radius:99px; font-size:12.5px; }
  .conds { display:grid; gap:8px; counter-reset:cond; }
  .cond-row { display:grid; grid-template-columns:22px minmax(0,1fr) 34px; gap:8px; align-items:start; }
  .cond-row::before { counter-increment:cond; content:counter(cond) "."; font-weight:700; padding-top:8px; color:var(--muted); }
  .cond-row textarea { min-height:44px; }
  .switch { display:flex; gap:12px; align-items:flex-start; padding:12px; border:1px solid var(--line); border-radius:10px; cursor:pointer; background:var(--soft); }
  .switch b { display:block; font-weight:600; font-size:13px; }
  .switch .hint { display:block; margin-top:2px; font-size:12px; color:var(--muted); font-weight:400; }
  input.tgl { appearance:none; flex:none; width:38px; height:22px; margin:0; padding:0; border:0; border-radius:99px; background:var(--line); position:relative; cursor:pointer; transition:background .15s; }
  input.tgl::before { content:""; position:absolute; top:3px; left:3px; width:16px; height:16px; border-radius:50%; background:#fff; box-shadow:0 1px 2px rgba(0,0,0,.25); transition:transform .15s; }
  input.tgl:checked { background:var(--accent); } input.tgl:checked::before { transform:translateX(16px); }
  .form-err { display:none; } .form-err.on { display:flex; margin:0; }
  @media (max-width: 560px) { .f2 { grid-template-columns:1fr; } .plan-head, .plan-row { grid-template-columns:1fr 1fr 34px; } .plan-row .ex, .plan-head .exh { display:none; } }

  /* ── Nasiya kompaniyalari kartalari ── */
  .co-grid { display:grid; grid-template-columns:repeat(auto-fill,minmax(310px,1fr)); gap:14px; }
  .co { display:flex; flex-direction:column; gap:14px; }
  .co-h { display:flex; align-items:center; gap:12px; min-width:0; }
  .co-h .av { border-radius:11px; width:42px; height:42px; font-size:14px; }
  .co-h .nm { font-weight:700; font-size:15px; color:var(--text); display:block; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
  .co-h .ord { margin-left:auto; display:flex; gap:4px; }
  .co-h .ord button { padding:4px 6px; }
  .co-terms { display:flex; gap:6px; flex-wrap:wrap; }
  .co-terms span { font-size:12px; font-weight:600; padding:3px 9px; border-radius:7px; background:var(--soft); border:1px solid var(--line); }
  .co-meta { display:grid; gap:7px; font-size:13px; margin:0; }
  .co-meta div { display:flex; justify-content:space-between; gap:10px; }
  .co-meta dt { color:var(--muted); } .co-meta dd { margin:0; font-weight:500; text-align:right; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
  .co-warn { font-size:12.5px; color:var(--warn); display:grid; gap:2px; }
  .co-f { display:flex; gap:8px; margin-top:auto; padding-top:12px; border-top:1px solid var(--line); }
  .co-f .btn { flex:1; justify-content:center; }
  .co-new { display:grid; place-items:center; text-align:center; gap:8px; min-height:220px; border:1.5px dashed var(--line); background:transparent; box-shadow:none; color:var(--muted); cursor:pointer; font:inherit; border-radius:12px; padding:16px; }
  .co-new:hover { border-color:var(--accent); color:var(--accent); }
  .co-new .chip { width:44px; height:44px; --c:var(--accent); }

  /* ── Kirish ── */
  .login-wrap { min-height:100vh; display:grid; place-items:center; background:radial-gradient(1200px 600px at 10% -10%,#e0e7ff,transparent),var(--bg); }
  .login { width:360px; padding:28px; }
  .login h1 { margin-bottom:18px; }
  .login .logo { display:grid; place-items:center; width:40px; height:40px; border-radius:12px; background:linear-gradient(135deg,#6366f1,#8b5cf6); color:#fff; }
  .login .form button { justify-content:center; padding:9px; }

  @media (max-width: 1000px) { .cols, .cols2 { grid-template-columns:1fr; } }
  @media (max-width: 860px) {
    .shell { grid-template-columns:1fr; }
    aside { position:static; height:auto; flex-direction:row; flex-wrap:wrap; align-items:center; gap:6px; padding:10px; }
    .brand { padding:0 8px 0 0; } .brand small, .nav-t { display:none; }
    aside nav { display:flex; flex-wrap:wrap; }
    aside .foot { margin:0 0 0 auto; }
    .topbar { padding:10px 14px; } .topbar input { width:180px; } .today { display:none; }
    main { padding:16px 14px 48px; }
  }
`;

const DAYS = ["Yakshanba", "Dushanba", "Seshanba", "Chorshanba", "Payshanba", "Juma", "Shanba"];
function today(): string {
  const d = new Date(Date.now() + 5 * 3600_000);
  return `${DAYS[d.getUTCDay()]}, ${d.toISOString().slice(0, 10)}`;
}

export function page(title: string, active: string, body: Html, opts: { bare?: boolean } = {}): Html {
  const section = NAV.find(([href]) => href === active)?.[2];
  return html`<!doctype html>
<html lang="uz">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title} · Ama Electronics</title>
<style>${raw(CSS)}</style>
</head>
<body>
${
  opts.bare
    ? html`<div class="login-wrap">${body}</div>`
    : html`<div class="shell">
  <aside>
    <div class="brand"><span class="logo">${icon("cart", 18)}</span><div>Ama Electronics<small>CRM panel</small></div></div>
    <div class="nav-t">Menyu</div>
    <nav>${NAV.map(([href, ic, label]) => html`<a href="${href}" class="${active === href ? "on" : ""}">${icon(ic, 18)}${label}</a>`)}</nav>
    <div class="foot"><form method="post" action="/logout" class="inline"><button>${icon("logout", 18)}Chiqish</button></form></div>
  </aside>
  <div>
    <div class="topbar">
      <div class="crumbs">Ama Electronics${section && section !== title ? html` / ${section}` : ""} / <b>${title}</b></div>
      <form method="get" action="/clients"><input type="hidden" name="f" value="all">${icon("search", 15)}<input name="q" placeholder="Mijoz qidirish: ism, telefon, @username"></form>
      <span class="today">${icon("calendar", 14)} ${today()}</span>
    </div>
    <main>${body}</main>
  </div>
</div>`
}
</body>
</html>`;
}
