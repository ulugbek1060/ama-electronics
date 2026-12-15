FROM node:24-alpine
WORKDIR /app
ENV NODE_ENV=production

# Bog'liqliklar (prisma generate postinstall da ishlaydi — sxema oldin kerak)
COPY package.json package-lock.json prisma.config.ts ./
COPY prisma ./prisma
RUN npm ci --include=dev

COPY tsconfig.json ./
COPY src ./src
COPY locales ./locales
COPY assets ./assets
RUN npx tsc -p tsconfig.json

# Ishga tushishda: migratsiyalar → boshlang'ich ma'lumotlar → bot
CMD ["sh", "-c", "npx prisma migrate deploy && npx tsx prisma/seed.ts && node dist/bot.js"]
