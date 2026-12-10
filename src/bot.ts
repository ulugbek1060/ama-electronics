import { createServer } from "node:http";
import * as Sentry from "@sentry/node";
import { webhookCallback } from "grammy";
import { Redis } from "ioredis";
import { ALLOWED_UPDATES, createBot } from "./app.ts";
import { config } from "./config.ts";
import { prisma } from "./db.ts";
import { t } from "./i18n.ts";
import { logger } from "./logger.ts";
import { startPanel } from "./panel/server.ts";
import { resumeBroadcasts } from "./services/broadcast.ts";
import { purgeOldStates } from "./services/state.ts";

if (config.SENTRY_DSN) Sentry.init({ dsn: config.SENTRY_DSN, tracesSampleRate: 0 });

const redis = config.REDIS_URL ? new Redis(config.REDIS_URL, { maxRetriesPerRequest: 2 }) : null;
const bot = createBot(config.BOT_TOKEN, { redis });

// ───────────── Rejalashtirilgan ishlar ─────────────

async function hourly(): Promise<void> {
  try {
    const states = await purgeOldStates();
    if (states) logger.info({ states }, "hourly cleanup");
  } catch (err) {
    logger.error({ err }, "hourly job failed");
    Sentry.captureException(err);
  }
}

// ───────────── Ishga tushirish ─────────────

async function main(): Promise<void> {
  await prisma.$connect();
  await bot.init();
  logger.info({ bot: bot.botInfo.username }, "bot starting");

  for (const lang of ["uz", "ru"] as const) {
    await bot.api
      .setMyCommands(
        [
          { command: "start", description: t(lang, "btn-home").replace(/^\S+\s/, "") },
          { command: "my", description: t(lang, "btn-my").replace(/^\S+\s/, "") },
          { command: "settings", description: t(lang, "btn-settings").replace(/^\S+\s/, "") },
        ],
        lang === "uz" ? {} : { language_code: lang },
      )
      .catch((err) => logger.warn({ err }, "setMyCommands failed"));
  }

  const panel = startPanel({ api: bot.api, botUsername: bot.botInfo.username ?? "" });
  await resumeBroadcasts(bot.api).catch((err) => logger.error({ err }, "resume broadcasts failed"));

  const timer = setInterval(hourly, 60 * 60 * 1000);
  void hourly();

  let stop: () => Promise<void>;
  if (config.WEBHOOK_URL) {
    const handle = webhookCallback(bot, "http", { secretToken: config.WEBHOOK_SECRET });
    const server = createServer((req, res) => {
      if (req.method === "POST" && req.url === "/webhook") return void handle(req, res);
      if (req.url === "/health") {
        res.writeHead(200).end("ok");
        return;
      }
      res.writeHead(404).end();
    });
    server.listen(config.PORT, () => logger.info({ port: config.PORT }, "webhook server listening"));
    await bot.api.setWebhook(`${config.WEBHOOK_URL.replace(/\/$/, "")}/webhook`, {
      secret_token: config.WEBHOOK_SECRET,
      allowed_updates: [...ALLOWED_UPDATES],
      drop_pending_updates: false,
    });
    stop = () => new Promise<void>((r) => server.close(() => r()));
  } else {
    await bot.api.deleteWebhook();
    void bot.start({ allowed_updates: [...ALLOWED_UPDATES], onStart: () => logger.info("long polling started") });
    stop = () => bot.stop();
  }

  const shutdown = async (signal: string) => {
    logger.info({ signal }, "shutting down");
    clearInterval(timer);
    panel?.close();
    await stop().catch(() => {});
    await prisma.$disconnect().catch(() => {});
    redis?.disconnect();
    process.exit(0);
  };
  process.once("SIGINT", () => void shutdown("SIGINT"));
  process.once("SIGTERM", () => void shutdown("SIGTERM"));
}

main().catch((err) => {
  logger.fatal({ err }, "startup failed");
  process.exit(1);
});
