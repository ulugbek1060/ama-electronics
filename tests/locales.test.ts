import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { localeDir, LANGS, t } from "../src/i18n.ts";

function keys(lang: string): string[] {
  const src = readFileSync(join(localeDir, `${lang}.ftl`), "utf8");
  return [...src.matchAll(/^([a-z][a-z0-9-]*)\s*=/gm)].map((m) => m[1]).sort();
}

describe("tarjima fayllari", () => {
  it("3 ta tilda bir xil kalitlar", () => {
    const uz = keys("uz");
    expect(uz.length).toBeGreaterThan(50);
    for (const lang of LANGS) expect(keys(lang)).toEqual(uz);
  });

  it("har bir kalit tarjima qilinadi (fluent xatosiz)", () => {
    for (const lang of LANGS) {
      for (const key of keys("uz")) {
        const out = t(lang, key, { id: 1, category: "c", product: "p", phone: "p", client: "c", userId: "1", seller: "s", limit: 5, word: "w", title: "t", rules: "r", names: "n", amount: "1", months: "3", monthly: "1", total: "1", markup: "1", percent: "10", min: "1", max: "1", table: "x", n: "1", sum: "1", head: "h", down: "d", rest: "1", company: "c", schedule: "s", terms: "t", condition: "c", photos: "p", value: "v" });
        expect(out, `${lang}:${key}`).not.toBe(key);
        expect(out, `${lang}:${key}`).not.toMatch(/\{\s*\$/);
      }
    }
  });

  it("o'zgaruvchi qo'yiladi", () => {
    expect(t("ru", "order-limit", { limit: 5 })).toBe("Сегодня вы уже оставили 5 заказов. Попробуйте завтра.");
    expect(t("uz-Cyrl", "btn-order")).toBe("🏷 Price (нарх)");
    expect(t("uz", "btn-nasiya")).toBe("💳 Rasrochka (nasiya savdo)");
  });
});
