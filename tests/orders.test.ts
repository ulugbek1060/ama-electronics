import { beforeAll, describe, expect, it } from "vitest";
import { findBannedWord, hasLink } from "../src/lib/text.ts";

let orders: typeof import("../src/services/orders.ts");

beforeAll(async () => {
  // orders.ts config ni o'qiydi — test uchun soxta qiymatlar (bazaga ulanmaydi)
  process.env.BOT_TOKEN ??= "123456:TEST_TOKEN_TEST_TOKEN_TEST";
  process.env.DATABASE_URL ??= "postgres://u:p@localhost:5432/test";
  orders = await import("../src/services/orders.ts");
});

const category = { id: 1, slug: "smartfon", emoji: "📱", nameUz: "Smartfonlar", nameUzCyrl: "Смартфонлар", nameRu: "Смартфоны", sortOrder: 10, isActive: true };

describe("zakaz", () => {
  it("guruhdagi zakaz matni: ID, mahsulot, telefon, mijoz", () => {
    const text = orders.groupOrderText(
      { id: 12, product: "iPhone 13 Pro <256>", phone: "+998901234567" },
      category,
      { id: 111n, fullName: "Ali", username: "ali_uz" },
    );
    expect(text).toContain("Zakaz #12");
    expect(text).toContain("📱 Smartfonlar");
    expect(text).toContain("iPhone 13 Pro &lt;256&gt;");
    expect(text).toContain("+998901234567");
    expect(text).toContain('<a href="tg://user?id=111">Ali</a> @ali_uz');
    expect(text).toContain("<code>111</code>");
  });

  it("qabul qilingandan keyingi qator qo'shiladi", () => {
    const text = orders.groupOrderText({ id: 1, product: "x", phone: "+1" }, category, { id: 1n, fullName: "A", username: null }, "✅ Qabul qildi: B");
    expect(text.endsWith("✅ Qabul qildi: B")).toBe(true);
  });

  it("mijozga yozish havolasi", () => {
    expect(orders.chatUrl({ id: 5n, fullName: "A", username: "abc" })).toBe("https://t.me/abc");
    expect(orders.chatUrl({ id: 5n, fullName: "A", username: null })).toBe("tg://user?id=5");
  });

  it("takrorni aniqlash uchun normallashtirish", () => {
    expect(orders.normalizeProduct("iPhone 13 Pro")).toBe(orders.normalizeProduct("iphone-13  pro!"));
  });

  it("Toshkent kuni boshlanishi (UTC+5)", () => {
    expect(orders.startOfTashkentDay(new Date("2026-12-03T02:00:00Z")).toISOString()).toBe("2026-12-02T19:00:00.000Z");
    expect(orders.startOfTashkentDay(new Date("2026-12-03T20:00:00Z")).toISOString()).toBe("2026-12-03T19:00:00.000Z");
  });
});

describe("spam filtri", () => {
  it("havola va taqiqlangan so'z", () => {
    expect(hasLink("kanalimga o'ting t.me/spam", [])).toBe(true);
    expect(hasLink("salom", ["url"])).toBe(true);
    expect(hasLink("narxi qancha?", [])).toBe(false);
    expect(findBannedWord("Arzon KREDIT beraman", "kredit, qarz")).toBe("kredit");
    expect(findBannedWord("oddiy matn", "")).toBeNull();
  });
});
