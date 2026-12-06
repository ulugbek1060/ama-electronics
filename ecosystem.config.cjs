// PM2 sozlamasi (Docker'siz serverda): npm ci && npm run build && npx prisma migrate deploy && npm run db:seed
// So'ng: pm2 start ecosystem.config.cjs && pm2 save && pm2 startup
module.exports = {
  apps: [
    {
      name: "oga-bot",
      script: "dist/bot.js",
      cwd: __dirname,
      node_args: "--max-old-space-size=256",
      env: { NODE_ENV: "production" },
      instances: 1, // bitta token — faqat bitta nusxa (long polling)
      exec_mode: "fork",
      autorestart: true,
      max_memory_restart: "350M",
      restart_delay: 3000,
      kill_timeout: 10000, // to'xtashda polling va bazani to'g'ri yopish uchun
      time: true,
    },
  ],
};
