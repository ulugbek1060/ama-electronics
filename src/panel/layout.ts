import { html } from "hono/html";
import type { HtmlEscapedString } from "hono/utils/html";
import { icon, type IconName } from "./icons.ts";

type Html = HtmlEscapedString | Promise<HtmlEscapedString>;

const NAV: Array<[string, IconName, string]> = [
  ["/", "dashboard", "Bosh sahifa"],
  ["/clients", "users", "Mijozlar"],
  ["/categories", "folder", "Kategoriyalar"],
  ["/orders", "package", "Zakazlar"],
];

/** Toshkent vaqti: 2026-12-05 14:30 */
export function fmtDate(d: Date | null | undefined): string {
  if (!d) return "—";
  return new Date(d.getTime() + 5 * 3600_000).toISOString().slice(0, 16).replace("T", " ");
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

/** Sarlavha: ikonka + matn. */
export function heading(ic: IconName, text: string) {
  return html`<h1>${icon(ic, 22)}<span>${text}</span></h1>`;
}

export function flash(msg?: string, kind: "ok" | "err" = "ok"): Html | string {
  return msg ? html`<div class="flash ${kind}">${msg}</div>` : "";
}

export function page(title: string, active: string, body: Html, opts: { bare?: boolean } = {}): Html {
  return html`<!doctype html>
<html lang="uz">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title} · Oga panel</title>
<style>
  :root { --bg:#f6f7f9; --card:#fff; --text:#1d2330; --muted:#6b7280; --line:#e5e7eb; --accent:#2563eb; --danger:#dc2626; --ok:#16a34a; }
  @media (prefers-color-scheme: dark) {
    :root { --bg:#0f1115; --card:#181b22; --text:#e7e9ee; --muted:#9aa1ad; --line:#2a2f3a; --accent:#60a5fa; --danger:#f87171; --ok:#4ade80; }
  }
  * { box-sizing:border-box; }
  body { margin:0; font:15px/1.45 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif; background:var(--bg); color:var(--text); }
  a { color:var(--accent); text-decoration:none; } a:hover { text-decoration:underline; }
  header { background:var(--card); border-bottom:1px solid var(--line); }
  .bar { max-width:1180px; margin:0 auto; display:flex; align-items:center; gap:4px; padding:0 16px; flex-wrap:wrap; }
  .brand { font-weight:700; margin-right:16px; padding:14px 0; }
  nav a { display:inline-flex; align-items:center; padding:14px 12px; color:var(--muted); border-bottom:2px solid transparent; }
  nav a.on { color:var(--text); border-color:var(--accent); }
  nav a:hover { text-decoration:none; color:var(--text); }
  .spacer { flex:1; }
  main { max-width:1180px; margin:0 auto; padding:24px 16px 64px; }
  h1 { font-size:22px; margin:0 0 16px; display:flex; align-items:center; gap:10px; }
  h1 .ic { color:var(--accent); }
  .ic { flex:none; vertical-align:-3px; }
  button .ic, .btn .ic, nav a .ic, .tag .ic { margin-right:6px; }
  button.icon-only { padding:6px 8px; } button.icon-only .ic { margin:0; }
  button:disabled { opacity:.35; cursor:default; border-color:var(--line); }
  .stat { display:flex; gap:12px; align-items:flex-start; }
  .stat > .ic { color:var(--accent); background:var(--bg); border-radius:8px; padding:8px; box-sizing:content-box; }
  h2 { font-size:17px; margin:24px 0 10px; }
  h2.h2i { display:flex; align-items:center; gap:8px; } h2.h2i .ic { color:var(--muted); }
  .card { background:var(--card); border:1px solid var(--line); border-radius:10px; padding:16px; }
  .grid { display:grid; grid-template-columns:repeat(auto-fit,minmax(170px,1fr)); gap:12px; }
  .stat .n { font-size:26px; font-weight:700; font-variant-numeric:tabular-nums; }
  .stat .l { color:var(--muted); font-size:13px; }
  table { width:100%; border-collapse:collapse; background:var(--card); border:1px solid var(--line); border-radius:10px; overflow:hidden; }
  th, td { text-align:left; padding:9px 12px; border-bottom:1px solid var(--line); vertical-align:middle; }
  th { font-size:12px; text-transform:uppercase; letter-spacing:.03em; color:var(--muted); font-weight:600; }
  tr:last-child td { border-bottom:0; }
  td.num, th.num { text-align:right; font-variant-numeric:tabular-nums; }
  .muted { color:var(--muted); } .small { font-size:13px; }
  .tag { display:inline-block; padding:1px 8px; border-radius:99px; font-size:12px; border:1px solid var(--line); white-space:nowrap; }
  .tag { display:inline-flex; align-items:center; }
  .tag.red { color:var(--danger); border-color:var(--danger); } .tag.green { color:var(--ok); border-color:var(--ok); }
  .tag.blue { color:var(--accent); border-color:var(--accent); } .tag.amber { color:#b45309; border-color:#d97706; }
  @media (prefers-color-scheme: dark) { .tag.amber { color:#fbbf24; border-color:#f59e0b; } }
  .brand { display:flex; align-items:center; gap:8px; } .brand .ic { color:var(--accent); }
  form.inline { display:inline; margin:0; }
  input, select, textarea { font:inherit; color:inherit; background:var(--bg); border:1px solid var(--line); border-radius:7px; padding:7px 10px; }
  input:focus, select:focus { outline:2px solid var(--accent); outline-offset:-1px; }
  button, .btn { font:inherit; cursor:pointer; border:1px solid var(--line); background:var(--card); color:var(--text); border-radius:7px; padding:6px 12px; display:inline-flex; align-items:center; }
  button:hover, .btn:hover { border-color:var(--accent); text-decoration:none; }
  .primary { background:var(--accent); border-color:var(--accent); color:#fff; }
  .danger { color:var(--danger); border-color:var(--danger); }
  .row { display:flex; gap:8px; align-items:center; flex-wrap:wrap; }
  .toolbar { display:flex; gap:8px; align-items:center; flex-wrap:wrap; margin-bottom:14px; }
  .form { display:grid; gap:12px; max-width:520px; }
  .form label { display:grid; gap:4px; font-size:13px; color:var(--muted); }
  .flash { padding:10px 14px; border-radius:8px; margin-bottom:16px; border:1px solid; }
  .flash.ok { border-color:var(--ok); color:var(--ok); } .flash.err { border-color:var(--danger); color:var(--danger); }
  .pager { display:flex; gap:8px; margin-top:14px; align-items:center; }
  code { font-size:12.5px; background:var(--bg); border:1px solid var(--line); padding:1px 6px; border-radius:5px; word-break:break-all; }
  .login { max-width:340px; margin:12vh auto; }
  .bars div { display:flex; align-items:center; gap:10px; margin:6px 0; }
  .bars span.b { height:10px; background:var(--accent); border-radius:5px; min-width:2px; }
  .bars .k { width:180px; flex:none; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
  .scroll { overflow-x:auto; }
</style>
</head>
<body>
${
  opts.bare
    ? ""
    : html`<header><div class="bar">
  <span class="brand">${icon("cart", 20)}Oga panel</span>
  <nav>${NAV.map(([href, ic, label]) => html`<a href="${href}" class="${active === href ? "on" : ""}">${icon(ic)}${label}</a>`)}</nav>
  <span class="spacer"></span>
  <form method="post" action="/logout" class="inline"><button>${icon("logout")}Chiqish</button></form>
</div></header>`
}
<main>${body}</main>
</body>
</html>`;
}
