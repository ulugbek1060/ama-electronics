# Ama Electronics Bot

Mijoz botga kerakli texnikani yozadi — bot zakazni shu bo'lim sotuvchilari kanaliga post qilib yuboradi,
birinchi qabul qilgan sotuvchi mijozga shaxsiy chatda yozadi va savdolashadi.

## Oqim

1. Mijoz Instagram dagi havola orqali botga kiradi: `https://t.me/amaelectronics_bot?start=ig`
2. Tilni tanlaydi (O'zbek lotin / Ўзбек кирилл / Русский)
3. Telegram raqamini tugma orqali ulashadi (faqat o'z raqami qabul qilinadi; bir marta so'raladi)
4. Bo'limni tanlaydi: 📱 Smartfonlar · 💻 Noutbuklar · 🎧 Aksessuarlar · ⌚ Gadjetlar
5. Mahsulot nomini yozadi
6. Tasdiqlaydi → zakaz bo'limga ulangan sotuvchilar kanaliga tushadi: **#ID, mahsulot nomi, telefon**, mijoz profili
7. Sotuvchi kanaldagi postda **📞 Mijoz bilan bog'lanish** ni bosadi → to'g'ridan-to'g'ri mijoz profili ochiladi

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

## Sotuvchilar kanalini ulash (har bir bo'lim uchun)

1. Kanal oching (yopiq yoki ochiq).
2. @amaelectronics_bot ni kanalga **administrator** qiling: post joylash, postlarni tahrirlash, taklif havolasi huquqlari bilan.
3. Bot sizga (bot admini bo'lsangiz) shaxsiy xabarda bo'limlar ro'yxatini yuboradi → bo'limni tanlang.
   Muqobil: kanalga `/link` deb post yozing → chiqqan tugmalardan bo'limni tanlang (bot xizmat xabarini o'chiradi).

Bot sotuvchilar uchun qo'shilish havolasini beradi (`/admin` → 📢 Kanallar da ham bor). Yopiq kanalda shu havola bilan
kirganlar avtomatik qabul qilinadi, ban qilinganlar rad etiladi.

## Nasiya (bo'lib to'lash)

Bosh menyu tugmalari: «🏷 Price (narx)» (oddiy zakaz) va «💳 Rasrochka (nasiya savdo)».

Mijoz «💳 Rasrochka (nasiya savdo)» ni bosadi → shartlar → «✅ Roziman» → tovar nomi → narxi (so'mda: `5 000 000`, `5 mln`)
→ **boshlang'ich to'lov** (summa yoki «➡️ Boshlang'ich to'lovsiz»; admin eng kam % belgilasa — kamida shuncha)
→ muddat (har bir muddat uchun oylik to'lov ko'rsatiladi) → hisob-kitob → «✅ Tasdiqlash» yoki «❌ Bekor qilish».
Tasdiqlangan ariza **nasiya kanaliga** «📞 Mijoz bilan bog'lanish» tugmasi bilan tushadi.

**🧮 Kalkulyator** (shartlar ekranida): mijoz narxni yozadi → barcha muddatlar bo'yicha oylik to'lov → muddatni tanlasa
oyma-oy to'lov jadvali (1-oy, 2-oy, ...; yig'indisi jamiga aniq teng). «📝 Shu hisob bilan ariza berish» — faqat tovar nomi so'raladi.

Hisob: **qoldiq = narx − boshlang'ich**, **ustama = qoldiq × foiz / 100**, **oylik = (qoldiq + ustama) / oylar** (yuqoriga yaxlitlanadi),
**jami = boshlang'ich + qoldiq + ustama**. Ariza o'sha paytdagi foiz va boshlang'ich to'lov bilan saqlanadi.

Sozlash — web panel → **💳 Nasiya**:
1. Nasiya kanalini ulash: botni kanalga admin qiling → bot yuborgan ro'yxatdan «💳 Nasiya zakazlari» (yoki kanalda `/link`).
2. Muddatlar: oylar soni va foiz (masalan 3 oy — 10%, 6 oy — 20%); foizni o'zgartirish, vaqtincha o'chirish.
3. Shartlar: matn, tartibi (↑/↓) — mijozga 1, 2, 3... raqamlari bilan ko'rinadi.
4. Ixtiyoriy: eng kam / eng ko'p narx; eng kam boshlang'ich to'lov, % (0 — boshlang'ich to'lovsiz ham mumkin).
5. «Yoqish». Tugma mijozlarga faqat yoqilgan, kanal ulangan va kamida bitta faol muddat bo'lsa ko'rinadi.

## Admin panel — `/admin`

| Bo'lim | Nima qiladi |
| --- | --- |
| 📦 Zakazlar | Oxirgi 15 ta zakaz: holati, kim qabul qilgani, manbasi |
| 🗂 Bo'limlar | Qo'shish, nom (3 tilda) va emoji, tartib, yashirish; har bo'lim uchun Instagram havolasi |
| 📢 Kanallar | Bot huquqlarini tekshirish, obunachilar soni, havolani yangilash, uzish |
| 🔎 Foydalanuvchilar | ID / @username / telefon bo'yicha qidirish, ban (barcha kanallardan) |
| ⚙️ Sozlamalar | Kunlik zakaz limiti (5), taqiqlangan so'zlar, kanal qoidalari |
| 📊 Statistika | Bugun / 7 / 30 kun: yangi mijozlar, zakazlar, qabul qilinganlar %, bo'limlar, manbalar, eng faol sotuvchilar |

Yana admin qo'shish: `/addadmin <telegram_id>`, olib tashlash: `/deladmin <telegram_id>`.

## Web panel

Brauzerda mijozlar, kategoriyalar va zakazlarni boshqarish uchun. `.env` da `PANEL_PASSWORD` berilsa, bot bilan birga ishga tushadi: <http://127.0.0.1:3000>.

- **📊 Bosh sahifa** — mijozlar va zakazlar soni, kategoriyalar va manbalar bo'yicha.
- **👥 Mijozlar** — qidiruv (ism, @username, telefon, ID), mijoz sahifasi va zakazlari, «Telegramda ochish», bloklash/blokdan chiqarish.
- **🗂 Kategoriyalar** — qo'shish, 3 tilda nomini tahrirlash, tartibini o'zgartirish, yashirish, o'chirish (zakazi yo'q bo'lsa), Instagram havolasi.
- **📦 Zakazlar** — holat va kategoriya bo'yicha filtr.
- **💳 Nasiya** — yoqish/o'chirish, shartlar, muddat va foizlar, summa chegarasi, nasiya kanali; «Arizalar» bo'limi.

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
  handlers/group.ts   kanal ulash (/link va bot admin qilinganda), qo'shilish so'rovlari
  handlers/admin/     admin panel
  services/           orders, catalog, users, settings, state
locales/              uz.ftl, uz-Cyrl.ftl, ru.ftl
prisma/               schema.prisma, migratsiya, seed.ts
```

Avvalgi «e'lon joylash» versiyasi: `../oga-market-v1-elonlar.tar.gz`.
