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

Bir nechta **nasiya kompaniyasi** bo'lishi mumkin: har birining o'z shartlari, muddat/foizlari, narx chegarasi,
eng kam boshlang'ich to'lovi va arizalar tushadigan **o'z Telegram kanali** bor.

Mijoz «💳 Rasrochka (nasiya savdo)» ni bosadi → faqat **tovar narxi** (so'mda: `5 000 000`, `5 mln`; tovar nomi so'ralmaydi)
→ **boshlang'ich to'lov**: «💵 Boshlang'ich to'lov bor» (summasi yoziladi) yoki «➡️ Boshlang'ich to'lovsiz»
→ **har bir mos kompaniya — alohida xabar**: shartlari, har bir muddatga oylik va jami to'lov (**foizlar ko'rsatilmaydi**)
va bitta «✅ Tasdiqlash» tugmasi; oxirida umumiy xabar (mos kelmagan kompaniyalar va sababi,
«💵 Boshlang'ich to'lovni o'zgartirish», «✏️ Narxni o'zgartirish»).
«✅ Tasdiqlash» bosilsa, ariza darhol **shu kompaniyaning kanaliga** barcha muddatlar hisobi (foizlari bilan) va
«📞 Mijoz bilan bog'lanish» tugmasi bilan tushadi — kompaniya mijoz bilan bog'lanib, muddatni kelishadi.
Tasdiqlangandan keyin shu kompaniya xabari (zakaz) qoladi, qolgan takliflar o'chiriladi.

Hisob: **qoldiq = narx − boshlang'ich**, **ustama = qoldiq × foiz / 100**, **oylik = (qoldiq + ustama) / oylar** (yuqoriga yaxlitlanadi),
**jami = boshlang'ich + qoldiq + ustama**. Grafik yig'indisi jamiga aniq teng. Ariza o'sha paytdagi foizlar bilan saqlanadi (`0009` migratsiya: `nasiya_orders.terms`).

Sozlash — web panel → **💳 Nasiya** → «Kompaniyalar»:
1. «Kompaniya qo'shish» (nomi mijozga ko'rinadi), ro'yxatda tartibi (↑/↓).
2. Kompaniya sahifasida: muddatlar (oy va foiz), shartlar (tartib bilan), ixtiyoriy eng kam / eng ko'p narx va eng kam boshlang'ich to'lov %.
3. Kanalni ulash: botni kompaniya kanaliga admin qiling → bot yuborgan ro'yxatdan «💳 Nasiya: <kompaniya>» (yoki kanalda `/link`).
4. Umumiy «Yoqish». Mijozga faqat tayyor kompaniyalar ko'rinadi: yoqilgan, kanali ulangan (bot admin) va kamida bitta faol muddati bor.
«Arizalar» bo'limida kompaniya bo'yicha filtr bor.

Yangilanishda (`0008` migratsiya) avvalgi yagona nasiya sozlamalari (shartlar, muddatlar, kanal, chegaralar) «Nasiya»
nomli birinchi kompaniyaga ko'chiriladi — panelda nomini o'zgartiring.

## Trade In (narxlash)

Mijoz eski tovarini baholatadi: «🔄 Trade In (narxlash)» → **tovar nomi** (2–200 belgi) → **holati** (3–1000 belgi,
bir necha qator bo'lishi mumkin) → **rasmlar — ixtiyoriy** (10 tagacha, albom ham bo'ladi; «⏭ Rasmsiz davom etish»)
→ tasdiqlash ekrani (nomi / holati / rasmlarni o'zgartirish) → «✅ Yuborish».
Ariza Trade In kanaliga tushadi: avval rasmlar (bitta rasm yoki albom), ularga javob tarzida ariza matni
«📞 Mijoz bilan bog'lanish» tugmasi bilan. Mijoz «📋 Mening zakazlarim» dan bekor qilsa — postga izoh qo'shilib, tugma olinadi.

Holatlar: telefonsiz mijozdan avval raqam so'raladi; holatni rasm izohi (caption) bilan ham yozsa bo'ladi;
holat so'ralganda izohsiz rasm yuborilsa — saqlanadi va holat qayta so'raladi; fayl/video yuborilsa — «rasm sifatida yuboring»;
taqiqlangan so'zlar, ban va kunlik limit (Trade In arizalari alohida sanaladi) tekshiriladi; ikki marta bosish — bitta ariza;
kanalga yuborilmasa — ariza «yetmadi» deb belgilanadi, adminlarga xabar boradi.

Sozlash — web panel → **🔄 Trade In**:
1. Kanalni ulash: botni kanalga admin qiling (post joylash, tahrirlash, taklif havolasi) → bot yuborgan ro'yxatdan
   «🔄 Trade In arizalari» (yoki kanalda `/link`). Bitta Trade In kanali bo'ladi — yangisi ulansa avvalgisi uziladi.
2. «Yoqish». Tugma mijozga faqat yoqilgan va kanal ulangan (bot admin) bo'lsa ko'rinadi; bot huquqi olinsa — yashirinadi, adminlarga xabar boradi.
«Arizalar» bo'limida qidiruv va holat bo'yicha filtr, ariza sahifasida rasmlar (Telegramdan panel orqali olinadi) va kanaldagi postga havola.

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
- **💳 Nasiya** — yoqish/o'chirish, nasiya kompaniyalari (har birining shartlari, muddat va foizlari, chegaralari, kanali); «Arizalar» bo'limi.
- **🔄 Trade In** — yoqish/o'chirish, arizalar kanali (holati, uzish), arizalar ro'yxati va rasmlari.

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
