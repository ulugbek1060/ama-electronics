import { autoRetry } from "@grammyjs/auto-retry";
import { limit } from "@grammyjs/ratelimiter";
import * as Sentry from "@sentry/node";
import { Bot, GrammyError, HttpError, type BotConfig, type NextFunction } from "grammy";
import type { Redis } from "ioredis";
import { config } from "./config.ts";
import type { Ctx } from "./context.ts";
import { adminHandlers } from "./handlers/admin/panel.ts";
import { clientHandlers, showMainMenu } from "./handlers/client.ts";
import { groupHandlers } from "./handlers/group.ts";
import { nasiyaHandlers } from "./handlers/nasiya.ts";
import { tradeinHandlers } from "./handlers/tradein.ts";
import { isLang, t, type Lang } from "./i18n.ts";
import { logger } from "./logger.ts";
import { isAdmin, touchUser } from "./services/users.ts";

export const ALLOWED_UPDATES = ["message", "edited_message", "callback_query", "chat_join_request", "my_chat_member", "chat_member", "channel_post"] as const;

/** Botni barcha middleware va handlerlar bilan yig'adi (ishga tushirmaydi). */
export function createBot(token: string, opts: { redis?: Redis | null; botConfig?: BotConfig<Ctx>; rateLimit?: boolean } = {}): Bot<Ctx> {
  const redis = opts.redis ?? null;
  const bot = new Bot<Ctx>(token, opts.botConfig);
  // Telegram limitiga (429) tushganda so'rov avtomatik qayta yuboriladi
  bot.api.config.use(autoRetry({ maxRetryAttempts: 3, maxDelaySeconds: 30 }));


  // ───────────── Middleware ─────────────

  bot.use((ctx, next) => {
    logger.debug({ update: ctx.update.update_id, from: ctx.from?.id, chat: ctx.chat?.type, kind: Object.keys(ctx.update)[1] }, "update");
    return next();
  });

  /** Bitta foydalanuvchining update lari ketma-ket ishlanadi (albom rasmlari bir-birini bosib ketmasin). */
  const chains = new Map<string, Promise<unknown>>();
  bot.use(async (ctx, next: NextFunction) => {
    if (ctx.chat?.type !== "private" || !ctx.from) return next();
    const key = String(ctx.from.id);
    const prev = chains.get(key) ?? Promise.resolve();
    const run = prev.then(() => next(), () => next());
    chains.set(key, run);
    try {
      await run;
    } finally {
      if (chains.get(key) === run) chains.delete(key);
    }
  });

  // Spamga qarshi: shaxsiy chatda sekundiga 3 tadan ko'p bosish cheklanadi (albomlar bundan mustasno)
  if (opts.rateLimit !== false) {
    bot.filter(
      (ctx) => ctx.chat?.type === "private" && !ctx.msg?.media_group_id,
      limit<Ctx, Redis>({
        timeFrame: 1500,
        limit: 4,
        storageClient: redis ?? "MEMORY_STORE",
        keyPrefix: "rl",
        onLimitExceeded: async (ctx) => {
          if (ctx.callbackQuery) await ctx.answerCallbackQuery({ text: t(ctx.lang ?? "uz", "rate-limited") }).catch(() => {});
        },
      }),
    );
  }


  /** Foydalanuvchini bazaga yozadi, tilini va rolini aniqlaydi. */
  bot.use(async (ctx, next) => {
    const isPrivate = ctx.chat?.type === "private";
    let lang: Lang = config.GROUP_LOCALE;
    if (isPrivate && ctx.from && !ctx.from.is_bot) {
      ctx.dbUser = await touchUser(ctx.from);
      if (isLang(ctx.dbUser.lang)) lang = ctx.dbUser.lang;
      else if (ctx.from.language_code === "ru") lang = "ru";
      else lang = "uz";
      ctx.isAdmin = await isAdmin(ctx.dbUser.id);
    } else {
      ctx.isAdmin = false;
    }
    ctx.lang = lang;
    ctx.t = (key, vars) => t(lang, key, vars);
    return next();
  });

  // ───────────── Handlerlar ─────────────

  bot.use(groupHandlers);
  bot.use(adminHandlers);
  bot.use(nasiyaHandlers);
  bot.use(tradeinHandlers);
  bot.use(clientHandlers);

  // Hech kim ushlamagan narsalar
  const fallback = bot.chatType("private");
  fallback.on("callback_query", (ctx) => ctx.answerCallbackQuery().catch(() => {}));
  fallback.on("message", async (ctx) => {
    await ctx.reply(ctx.t("not-understood"));
    if (ctx.dbUser.lang) await showMainMenu(ctx);
  });

  bot.catch(async (err) => {
    const ctx = err.ctx;
    const e = err.error;
    if (e instanceof GrammyError) logger.error({ desc: e.description, method: e.method }, "telegram error");
    else if (e instanceof HttpError) logger.error({ err: e.error }, "telegram unreachable");
    else logger.error({ err: e, update: ctx.update.update_id }, "handler error");
    Sentry.captureException(e);
    if (ctx.chat?.type === "private") {
      await ctx.reply(t(ctx.lang ?? "uz", "error-generic")).catch(() => {});
    }
  });

  return bot;
}
