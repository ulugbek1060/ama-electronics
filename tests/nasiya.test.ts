import { beforeAll, describe, expect, it } from "vitest";

let n: typeof import("../src/services/nasiya.ts");

beforeAll(async () => {
  process.env.BOT_TOKEN ??= "123456:TEST_TOKEN_TEST_TOKEN_TEST";
  process.env.DATABASE_URL ??= "postgres://u:p@localhost:5432/test";
  n = await import("../src/services/nasiya.ts");
});

describe("nasiya hisob-kitobi", () => {
  it("ustama, jami va oylik to'lov", () => {
    expect(n.calcNasiya(5_000_000, 20, 6)).toMatchObject({ markup: 1_000_000, total: 6_000_000, monthly: 1_000_000 });
    // oylik yuqoriga yaxlitlanadi — jami to'lov hech qachon kam chiqmaydi
    expect(n.calcNasiya(5_000_000, 10, 3)).toMatchObject({ markup: 500_000, total: 5_500_000, monthly: 1_833_334 });
    expect(n.calcNasiya(1_000_000, 12.5, 4)).toMatchObject({ markup: 125_000, total: 1_125_000, monthly: 281_250 });
    expect(n.calcNasiya(999_999, 0, 12)).toMatchObject({ markup: 0, total: 999_999, monthly: 83_334 });
  });

  it("boshlang'ich to'lov: ustama faqat qoldiqqa, jami = boshlang'ich + oylab", () => {
    expect(n.calcNasiya(10_000_000, 10, 3, 2_000_000)).toEqual({
      financed: 8_000_000,
      markup: 800_000,
      credit: 8_800_000,
      total: 10_800_000,
      monthly: 2_933_334,
    });
    expect(n.calcNasiya(5_000_000, 20, 6, 0)).toEqual({ financed: 5_000_000, markup: 1_000_000, credit: 6_000_000, total: 6_000_000, monthly: 1_000_000 });
    expect(n.nasiyaSchedule(1_000_000, 10, 3, 300_000)).toEqual([256_667, 256_667, 256_666]);
    expect(n.minDownFor(1_000_000, 0)).toBe(0);
    expect(n.minDownFor(1_000_001, 30)).toBe(300_001); // yuqoriga yaxlitlanadi
    expect(n.minDownFor(2_000_000, 12.5)).toBe(250_000);
  });

  it("oyma-oy jadval: yig'indisi jamiga teng, birinchi oylar = oylik to'lov", () => {
    expect(n.nasiyaSchedule(1_000_000, 10, 3)).toEqual([366_667, 366_667, 366_666]);
    expect(n.nasiyaSchedule(5_000_000, 20, 6)).toEqual(Array(6).fill(1_000_000));
    for (const [a, p, m] of [[999_999, 7.5, 7], [12_345_678, 33.33, 60], [10, 0, 4]] as const) {
      const s = n.nasiyaSchedule(a, p, m);
      expect(s).toHaveLength(m);
      expect(s.reduce((x, y) => x + y, 0)).toBe(n.calcNasiya(a, p, m).credit);
      expect(s[0]).toBe(n.calcNasiya(a, p, m).monthly);
    }
  });

  it("mijoz yozgan narxni tushunadi", () => {
    for (const [input, out] of [
      ["5000000", 5_000_000],
      ["5 000 000", 5_000_000],
      ["5,000,000", 5_000_000],
      ["5.000.000", 5_000_000],
      ["5 000 000 so'm", 5_000_000],
      ["5000000 сум", 5_000_000],
      ["5 mln", 5_000_000],
      ["2,5 млн", 2_500_000],
      ["12.5 mln so'm", 12_500_000],
    ] as const) {
      expect(n.parseAmount(input), input).toBe(out);
    }
    for (const bad of ["", "0", "-5000", "besh million", "5.5", "1,23,456", "12abc", "99999999999999"]) {
      expect(n.parseAmount(bad), bad).toBeNull();
    }
  });

  it("formatlash", () => {
    expect(n.fmtSum(1_041_667)).toBe("1 041 667");
    expect(n.fmtSum(500n)).toBe("500");
    expect(n.fmtPercent(12)).toBe("12");
    expect(n.fmtPercent(12.5)).toBe("12.5");
  });

  it("kompaniya shartlari: narx chegarasi va eng kam boshlang'ich to'lov", () => {
    const c = { minAmount: 1_000_000n, maxAmount: 20_000_000n, minDownPercent: 30 };
    expect(n.eligibility(c, 500_000, 0)).toEqual({ ok: false, reason: "amount_min", min: 1_000_000 });
    expect(n.eligibility(c, 25_000_000, 10_000_000)).toEqual({ ok: false, reason: "amount_max", max: 20_000_000 });
    expect(n.eligibility(c, 10_000_000, 2_000_000)).toEqual({ ok: false, reason: "down_min", min: 3_000_000 });
    expect(n.eligibility(c, 10_000_000, 3_000_000)).toEqual({ ok: true });
    expect(n.eligibility({ minAmount: 0n, maxAmount: 0n, minDownPercent: 0 }, 99, 0)).toEqual({ ok: true });
  });

  it("kanal posti: HTML xavfsiz, kompaniya, mijoz, hisob-kitob va grafik", () => {
    const text = n.nasiyaChannelText(
      {
        id: 7,
        companyName: "Alif <Nasiya>",
        product: "iPhone <15>",
        phone: "+998901234567",
        amount: 5000000n,
        downPayment: 0n,
        months: 3,
        percent: 20,
        total: 6000000n,
        monthly: 2000000n,
      } as any,
      { id: 111n, fullName: "Ali", username: "ali_uz" },
    );
    expect(text).toContain("Nasiya zakaz #7</b> · Alif &lt;Nasiya&gt;");
    expect(text).toContain("iPhone &lt;15&gt;");
    expect(text).toContain("3 oy (ustama 20%)");
    expect(text).toContain("Oylik to'lov: 2 000 000 so'm");
    expect(text).toContain("3-oy — 2 000 000 so'm");
    expect(text).toContain('<a href="tg://user?id=111">Ali</a> @ali_uz');
  });

  it("kanal posti (yangi): muddat tanlanmagan — barcha muddatlar hisobi, tovar nomisiz", () => {
    const terms = n.companyTerms([{ months: 3, percent: 10 }, { months: 6, percent: 20 }], 10_000_000, 2_000_000);
    expect(terms).toEqual([
      { months: 3, percent: 10, monthly: 2_933_334, total: 10_800_000 },
      { months: 6, percent: 20, monthly: 1_600_000, total: 11_600_000 },
    ]);
    const o = { id: 8, companyName: "Uzum", product: "", phone: "+998901234567", amount: 10_000_000n, downPayment: 2_000_000n, terms, months: 0, percent: 0, total: 0n, monthly: 0n } as any;
    expect(n.orderTerms(o)).toEqual(terms);
    expect(n.termMonths(terms)).toBe("3, 6");
    const text = n.nasiyaChannelText(o, { id: 111n, fullName: "Ali", username: null });
    expect(text).toContain("Nasiya zakaz #8</b> · Uzum\n\n💰 Narxi: 10 000 000 so'm");
    expect(text).not.toContain("📦");
    expect(text).toContain("Boshlang'ich to'lov: 2 000 000 so'm");
    expect(text).toContain("Muddatlar (mijoz bilan kelishiladi):\n▫️ 3 oy (ustama 10%) — oyiga 2 933 334 so'm, jami 10 800 000 so'm\n▫️ 6 oy (ustama 20%)");
    expect(text).not.toContain("grafigi");
    // avvalgi ariza (bitta muddat) — o'z formatida
    expect(n.orderTerms({ terms: [], months: 3, percent: 20, monthly: 2_000_000n, total: 6_000_000n } as any)).toEqual([
      { months: 3, percent: 20, monthly: 2_000_000, total: 6_000_000 },
    ]);
  });
});
