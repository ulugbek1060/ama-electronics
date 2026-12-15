import { prisma } from "../db.ts";

/** Admin panel orqali o'zgartiriladigan sozlamalar. */
export const SETTING_DEFAULTS = {
  daily_limit: "10",
  banned_words: "",
  support_text: "",
  group_rules:
    "1. Zakazni qabul qilgan sotuvchi mijozga 15 daqiqa ichida yozadi.\n2. Havola va reklama taqiqlanadi.\n3. Firibgarlik — umrbod ban.",
} as const;

export type SettingKey = keyof typeof SETTING_DEFAULTS;
export const SETTING_KEYS = Object.keys(SETTING_DEFAULTS) as SettingKey[];

let cache: Map<string, string> | null = null;
let cachedAt = 0;

async function load(): Promise<Map<string, string>> {
  if (cache && Date.now() - cachedAt < 60_000) return cache;
  const rows = await prisma.setting.findMany();
  cache = new Map(rows.map((r) => [r.key, r.value]));
  cachedAt = Date.now();
  return cache;
}

export async function getSetting(key: SettingKey): Promise<string> {
  return (await load()).get(key) ?? SETTING_DEFAULTS[key];
}

/** Boshqa modullarning o'z kalitlari (masalan nasiya_*): /admin dagi sozlamalar ro'yxatida chiqmaydi. */
export async function getRawSetting(key: string, def = ""): Promise<string> {
  return (await load()).get(key) ?? def;
}

export async function setRawSettings(values: Record<string, string>): Promise<void> {
  await prisma.$transaction(
    Object.entries(values).map(([key, value]) => prisma.setting.upsert({ where: { key }, create: { key, value }, update: { value } })),
  );
  cache = null;
}

export async function deleteRawSettings(keys: string[]): Promise<void> {
  await prisma.setting.deleteMany({ where: { key: { in: keys } } });
  cache = null;
}

export async function getNumberSetting(key: SettingKey): Promise<number> {
  const n = Number.parseInt(await getSetting(key), 10);
  return Number.isFinite(n) ? n : Number.parseInt(SETTING_DEFAULTS[key], 10);
}

export async function setSetting(key: SettingKey, value: string): Promise<void> {
  await prisma.setting.upsert({ where: { key }, create: { key, value }, update: { value } });
  cache = null;
}
