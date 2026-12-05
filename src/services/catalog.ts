import { prisma } from "../db.ts";
import type { Category, Group } from "../generated/prisma/client.ts";
import type { Lang } from "../i18n.ts";

/** Bo'limlar kam o'zgaradi — xotirada 5 daqiqa saqlanadi. */
let cats: Category[] | null = null;
let loadedAt = 0;

async function ensure(): Promise<Category[]> {
  if (!cats || Date.now() - loadedAt > 5 * 60_000) {
    cats = await prisma.category.findMany({ orderBy: [{ sortOrder: "asc" }, { id: "asc" }] });
    loadedAt = Date.now();
  }
  return cats;
}

export function invalidateCatalog(): void {
  cats = null;
}

export async function categories(includeHidden = false): Promise<Category[]> {
  return (await ensure()).filter((c) => includeHidden || c.isActive);
}

export async function getCategory(id: number): Promise<Category | undefined> {
  return (await ensure()).find((c) => c.id === id);
}

export async function getCategoryBySlug(slug: string): Promise<Category | undefined> {
  return (await ensure()).find((c) => c.slug === slug);
}

export function categoryName(c: Pick<Category, "nameUz" | "nameUzCyrl" | "nameRu">, lang: Lang): string {
  return lang === "ru" ? c.nameRu : lang === "uz-Cyrl" ? c.nameUzCyrl : c.nameUz;
}

export function categoryLabel(c: Category, lang: Lang): string {
  return `${c.emoji ? c.emoji + " " : ""}${categoryName(c, lang)}`;
}

export async function groupForCategory(categoryId: number): Promise<Group | null> {
  return prisma.group.findUnique({ where: { categoryId } });
}
