import { fileURLToPath } from "node:url";
import { I18n } from "@grammyjs/i18n";

export const LANGS = ["uz", "uz-Cyrl", "ru"] as const;
export type Lang = (typeof LANGS)[number];
export type Vars = Record<string, string | number>;

export const LANG_LABELS: Record<Lang, string> = {
  uz: "🇺🇿 O'zbek (lotin)",
  "uz-Cyrl": "🇺🇿 Ўзбек (кирилл)",
  ru: "🇷🇺 Русский",
};

// locales/ papkasi src/ va dist/ dan bir xil masofada joylashgan
const dir = fileURLToPath(new URL("../locales", import.meta.url));

const i18n = new I18n({
  defaultLocale: "uz",
  fluentBundleOptions: { useIsolating: false },
});
i18n.loadLocalesDirSync(dir);

export function isLang(v: unknown): v is Lang {
  return typeof v === "string" && (LANGS as readonly string[]).includes(v);
}

/** Matnni tarjima fayldan oladi; kalit topilmasa o'zbek (lotin) ga qaytadi. */
export function t(lang: Lang, key: string, vars?: Vars): string {
  const out = i18n.t(lang, key, vars);
  if (out === key && lang !== "uz") return i18n.t("uz", key, vars);
  return out;
}

export const localeDir = dir;
