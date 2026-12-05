import "dotenv/config";
import { z } from "zod";

const schema = z.object({
  BOT_TOKEN: z.string().min(20, "BOT_TOKEN BotFather dan olinadi"),
  DATABASE_URL: z.string().url(),
  REDIS_URL: z.string().optional().transform((v) => v || undefined),
  ADMIN_IDS: z
    .string()
    .default("")
    .transform((v) =>
      v
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean)
        .map((s) => BigInt(s)),
    ),
  WEBHOOK_URL: z.string().optional().transform((v) => v || undefined),
  WEBHOOK_SECRET: z.string().optional().transform((v) => v || undefined),
  PORT: z.coerce.number().default(8080),
  SENTRY_DSN: z.string().optional().transform((v) => v || undefined),
  GROUP_LOCALE: z.enum(["uz", "uz-Cyrl", "ru"]).default("uz"),
  LOG_LEVEL: z.string().default("info"),
  // Web panel: parol berilgandagina ishga tushadi
  PANEL_PASSWORD: z
    .string()
    .optional()
    .transform((v) => v || undefined)
    .refine((v) => !v || v.length >= 8, "PANEL_PASSWORD kamida 8 belgi bo'lsin"),
  PANEL_PORT: z.coerce.number().default(3000),
  PANEL_HOST: z.string().default("127.0.0.1"),
  PANEL_SECRET: z.string().optional().transform((v) => v || undefined),
});

export type Config = z.infer<typeof schema>;

function load(): Config {
  const parsed = schema.safeParse(process.env);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `  ${i.path.join(".")}: ${i.message}`).join("\n");
    throw new Error(`.env sozlamalari noto'g'ri:\n${issues}`);
  }
  if (parsed.data.WEBHOOK_URL && !parsed.data.WEBHOOK_SECRET) {
    throw new Error("WEBHOOK_URL berilgan bo'lsa WEBHOOK_SECRET ham kerak");
  }
  return parsed.data;
}

export const config = load();
