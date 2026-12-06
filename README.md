# Sotuvchi Oga Bot

Mijoz botga kerakli texnikani yozadi — bot zakazni shu bo'lim sotuvchilari guruhiga yuboradi,
birinchi qabul qilgan sotuvchi mijozga shaxsiy chatda yozadi va savdolashadi.

## Oqim

1. Mijoz Instagram dagi havola orqali botga kiradi: `https://t.me/amaelectronics_bot?start=ig`
2. Tilni tanlaydi (O'zbek lotin / Ўзбек кирилл / Русский)
3. Telegram raqamini tugma orqali ulashadi (faqat o'z raqami qabul qilinadi; bir marta so'raladi)
4. Bo'limni tanlaydi: 📱 Smartfonlar · 💻 Noutbuklar · 🎧 Aksessuarlar · ⌚ Gadjetlar
5. Mahsulot nomini yozadi
6. Tasdiqlaydi → zakaz bo'limga ulangan sotuvchilar guruhiga tushadi: **#ID, mahsulot nomi, telefon**, mijoz profili
7. Sotuvchi guruhda **✅ Qabul qilish** ni bosadi → zakaz uniki bo'ladi (boshqalar endi ololmaydi),
   xabarda «💬 Mijozga yozish» tugmasi paydo bo'ladi, mijozga «sotuvchi qabul qildi» xabari boradi

Mijoz «📋 Mening zakazlarim» da zakazlarini ko'radi va hali qabul qilinmaganini bekor qila oladi.

## Instagram uchun havolalar

| Havola | Nima qiladi |
| --- | --- |
| `t.me/amaelectronics_bot?start=ig` | Bosh oqim, mijoz manbasi «ig» deb yoziladi |
| `t.me/amaelectronics_bot?start=ig_cat_smartfon` | Til va telefondan keyin darhol Smartfonlar bo'limi |
| `?start=tiktok`, `?start=reklama1` … | Istalgan nom — statistikada qayerdan kelgani ko'rinadi |

## Ishga tushirish (serverda)

```bash
cp .env.example .env   # BOT_TOKEN, ADMIN_IDS, POSTGRES_PASSWORD
docker compose up -d
```
Bot bazani o'zi yaratadi va 4 ta bo'limni qo'shadi. Loglar: `docker compose logs -f bot`.
Zaxira nusxalar har kuni `./backups/` ga tushadi (14 kun saqlanadi).

Docker'siz, **PM2** bilan o'rnatish (VPS uchun bosqichma-bosqich): [DEPLOY.md](DEPLOY.md).

## Sotuvchilar guruhini ulash (har bir bo'lim uchun)

1. Guruh oching, @amaelectronics_bot ni qo'shing.
2. Supergroup qiling: guruh sozlamalari → «Yangi a'zolar uchun chat tarixi» → Ko'rinadigan.
3. Botni administrator qiling: xabar o'chirish, bloklash, taklif havolasi huquqlari bilan.
4. Guruhda `/link` → bo'limni tanlang.

Bot sotuvchilar uchun qo'shilish havolasini beradi (`/admin` → 👥 Guruhlar da ham bor). Shu havola bilan kirganlar
avtomatik qabul qilinadi, ban qilinganlar rad etiladi. Guruhdagi begona havolalar va taqiqlangan so'zlar o'chiriladi.

## Admin panel — `/admin`

| Bo'lim | Nima qiladi |
| --- | --- |
| 📦 Zakazlar | Oxirgi 15 ta zakaz: holati, kim qabul qilgani, manbasi |
| 🗂 Bo'limlar | Qo'shish, nom (3 tilda) va emoji, tartib, yashirish; har bo'lim uchun Instagram havolasi |
| 👥 Guruhlar | Bot huquqlarini tekshirish, a'zolar soni, havolani yangilash, uzish |
| 🔎 Foydalanuvchilar | ID / @username / telefon bo'yicha qidirish, ban (barcha guruhlardan) |
| ⚙️ Sozlamalar | Kunlik zakaz limiti (5), taqiqlangan so'zlar, guruh qoidalari |
| 📊 Statistika | Bugun / 7 / 30 kun: yangi mijozlar, zakazlar, qabul qilinganlar %, bo'limlar, manbalar, eng faol sotuvchilar |

Yana admin qo'shish: `/addadmin <telegram_id>`, olib tashlash: `/deladmin <telegram_id>`.

## Web panel

Brauzerda mijozlar, kategoriyalar va zakazlarni boshqarish uchun. `.env` da `PANEL_PASSWORD` berilsa, bot bilan birga ishga tushadi: <http://127.0.0.1:3000>.

- **📊 Bosh sahifa** — mijozlar va zakazlar soni, kategoriyalar va manbalar bo'yicha.
- **👥 Mijozlar** — qidiruv (ism, @username, telefon, ID), mijoz sahifasi va zakazlari, «Telegramda ochish», bloklash/blokdan chiqarish.
- **🗂 Kategoriyalar** — qo'shish, 3 tilda nomini tahrirlash, tartibini o'zgartirish, yashirish, o'chirish (zakazi yo'q bo'lsa), Instagram havolasi.
- **📦 Zakazlar** — holat va kategoriya bo'yicha filtr.

Panel faqat shu kompyuter/serverning o'zidan ochiladi (`127.0.0.1`). Serverda internetdan ochish uchun uni nginx + HTTPS orqasiga qo'ying; parolni kuchli qiling.

## Dasturchilar uchun

```bash
npm install
npm run db:migrate && npm run db:seed
npm run dev                                         # long polling
npm test                                            # unit testlar
TEST_DATABASE_URL=postgres://... npm run test:e2e   # to'liq oqim (bazani tozalaydi!)
```

Stek: Node.js 24, TypeScript, grammY, PostgreSQL + Prisma 7, Redis (rate-limit), pino, Sentry, vitest.

```
src/
  bot.ts              ishga tushirish (webhook yoki polling)
  app.ts              middleware va handlerlar tartibi
  handlers/client.ts  mijoz oqimi: /start, til, telefon, bo'lim, mahsulot, tasdiqlash, zakazlarim, sozlamalar
  handlers/group.ts   /link, «✅ Qabul qilish», qo'shilish so'rovlari, spam filtri
  handlers/admin/     admin panel
  services/           orders, catalog, users, settings, state
locales/              uz.ftl, uz-Cyrl.ftl, ru.ftl
prisma/               schema.prisma, migratsiya, seed.ts
```

Avvalgi «e'lon joylash» versiyasi: `../oga-market-v1-elonlar.tar.gz`.
