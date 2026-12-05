import type { Context } from "grammy";
import type { User } from "./generated/prisma/client.ts";
import type { Lang, Vars } from "./i18n.ts";

export interface BotFlavor {
  /** Bazadagi foydalanuvchi (faqat shaxsiy chatlarda). */
  dbUser: User;
  lang: Lang;
  t: (key: string, vars?: Vars) => string;
  isAdmin: boolean;
}

export type Ctx = Context & BotFlavor;
