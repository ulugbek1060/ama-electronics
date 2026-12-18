export function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/** Taqiqlangan so'zlardan birinchisini topadi (katta-kichik harf farqsiz). */
export function findBannedWord(text: string, bannedCsv: string): string | null {
  const lower = text.toLowerCase();
  for (const raw of bannedCsv.split(",")) {
    const w = raw.trim().toLowerCase();
    if (w && lower.includes(w)) return raw.trim();
  }
  return null;
}

/** Guruh xabarida havola bormi (entity yoki oddiy matn). */
export function hasLink(text: string, entityTypes: string[]): boolean {
  if (entityTypes.some((t) => t === "url" || t === "text_link")) {
    return true;
  }
  return /(https?:\/\/|t\.me\/|telegram\.me\/|www\.)/i.test(text);
}
