# Serverga o'rnatish (PM2 + domen)

Natija: bot serverda **24/7** ishlaydi, web panel esa **https://panel.sizningdomen.uz** manzilida ochiladi.

## Kerakli narsalar

- **VPS server**: Ubuntu, 1 GB RAM yetadi
- **Domen**, masalan `amaelectronics.uz`
- **Bot tokeni** (@BotFather dan)

> Quyidagi buyruqlarni **ketma-ket nusxalab** serverga qo'ying.
> `95.130.227.53` va `panel.amaelectronics.uz` ni o'zingiznikiga almashtiring.

---

## 1. Domenni serverga ulash

Domen sotib olingan saytga kiring (DNS sozlamalari) va bitta yozuv qo'shing:

| Turi | Nomi | Qiymati |
|---|---|---|
| `A` | `panel` | `95.130.227.53` |

Shundan so'ng `panel.amaelectronics.uz` serveringizga ulanadi. Odatda 5–30 daqiqada ishlay boshlaydi.

## 2. Serverga kirish

Kompyuteringizda Terminal'ni oching:

```bash
ssh root@95.130.227.53
```

Keyingi barcha buyruqlar **serverda** bajariladi.

## 3. Kerakli dasturlarni o'rnatish

Bitta blok: yangilash, xotira (swap), himoya devori, Node.js, PM2, PostgreSQL va Nginx.

```bash
apt update && apt -y upgrade
apt -y install git curl ufw nginx certbot python3-certbot-nginx postgresql
timedatectl set-timezone Asia/Tashkent

# 2 GB qo'shimcha xotira (1 GB RAM uchun muhim)
fallocate -l 2G /swapfile && chmod 600 /swapfile && mkswap /swapfile && swapon /swapfile
echo '/swapfile none swap sw 0 0' >> /etc/fstab

# Himoya devori: faqat SSH va sayt (80/443) ochiq
ufw allow OpenSSH && ufw allow 'Nginx Full' && ufw --force enable

# Node.js 24 va PM2
curl -fsSL https://deb.nodesource.com/setup_24.x | bash -
apt -y install nodejs
npm install -g pm2
```

## 4. Ma'lumotlar bazasini yaratish

```bash
DB_PAROL=$(openssl rand -hex 16)
sudo -u postgres psql -c "CREATE USER oga WITH PASSWORD '$DB_PAROL';"
sudo -u postgres psql -c "CREATE DATABASE oga OWNER oga;"
echo "Baza paroli: $DB_PAROL"
```

⚠️ Chiqqan **baza parolini yozib oling**, u 6-qadamda kerak bo'ladi.

## 5. Bot kodini yuklab olish

Bot alohida `oga` foydalanuvchisi nomidan ishlaydi (root emas, bu xavfsizroq):

```bash
adduser --disabled-password --gecos "" oga
sudo -iu oga
git clone https://github.com/ulugbek1060/ama-electronics.git app
cd app
```

## 6. Sozlamalar fayli (`.env`)

```bash
nano .env
```

Quyidagini qo'ying va **qiymatlarni o'zingiznikiga almashtiring**:

```ini
BOT_TOKEN=123456:ABC-sizning-tokeningiz
ADMIN_IDS=6395804165
DATABASE_URL=postgresql://oga:BAZA_PAROLI@localhost:5432/oga
GROUP_LOCALE=uz
LOG_LEVEL=info

PANEL_PASSWORD=kuchli-parol-oylab-toping
PANEL_PORT=3000
PANEL_HOST=127.0.0.1
```

- `BAZA_PAROLI`: 4-qadamda chiqqan parol
- `PANEL_PASSWORD`: web panelga kirish paroli (kamida 8 belgi)

Saqlash: `Ctrl+O`, `Enter`. Chiqish: `Ctrl+X`. Keyin faylni faqat o'zingiz o'qiy oladigan qiling:

```bash
chmod 600 .env
```

## 7. Botni ishga tushirish

```bash
npm ci
npm run build
npx prisma migrate deploy
npm run db:seed
pm2 start ecosystem.config.cjs
pm2 save
pm2 logs oga-bot --lines 20
```

Logda `long polling started` chiqsa, hammasi joyida. Logdan chiqish: `Ctrl+C`.

⚠️ Bot bir vaqtda **faqat bitta joyda** ishlashi mumkin. Kompyuteringizdagi botni o'chiring.

Telegram'da botga `/start` yozing: u javob berishi kerak.

## 8. Server qayta yonganda bot o'zi ishga tushsin

```bash
exit                                          # root ga qaytish
env PATH=$PATH:/usr/bin pm2 startup systemd -u oga --hp /home/oga
```

## 9. Panelni domenga ulash (HTTPS)

`root` sifatida. Faqat **birinchi qatordagi domenni** o'zgartiring:

```bash
DOMEN=panel.amaelectronics.uz

cat > /etc/nginx/sites-available/oga-panel <<EOF
server {
    listen 80;
    server_name $DOMEN;
    client_max_body_size 12m;   # «Xabar yuborish» sahifasida rasm yuklash uchun (10 MB gacha)
    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_set_header Host \$host;
        proxy_set_header X-Forwarded-For \$remote_addr;
        proxy_set_header X-Forwarded-Proto \$scheme;
    }
}
EOF
ln -sf /etc/nginx/sites-available/oga-panel /etc/nginx/sites-enabled/oga-panel
rm -f /etc/nginx/sites-enabled/default
nginx -t && systemctl reload nginx

# Bepul HTTPS sertifikat (o'zi yangilanib turadi)
certbot --nginx -d $DOMEN --redirect --agree-tos -m sizning@email.uz --non-interactive
```

✅ Tayyor! Panel: **https://panel.amaelectronics.uz** (parol: `.env` dagi `PANEL_PASSWORD`).

> Agar `certbot` xato bersa, demak domen hali serverga ulanmagan (1-qadam). 10–30 daqiqa kutib, oxirgi buyruqni qayta yuboring.

## 10. Kunlik zaxira nusxa

```bash
sudo -iu oga
mkdir -p ~/backups
(crontab -l 2>/dev/null; echo '0 3 * * * pg_dump "$(grep ^DATABASE_URL ~/app/.env | cut -d= -f2-)" | gzip > ~/backups/oga-$(date +\%F).sql.gz && find ~/backups -name "oga-*.gz" -mtime +14 -delete') | crontab -
exit
```

Har kuni soat 03:00 da baza nusxasi olinadi va 14 kun saqlanadi (`/home/oga/backups`).

---

## Botni yangilash

Kodga o'zgarish kiritilgandan keyin:

```bash
sudo -iu oga
cd app
git pull && npm ci && npm run build && npx prisma migrate deploy && pm2 restart oga-bot
```

## Foydali buyruqlar

`sudo -iu oga` dan keyin ishlatiladi.

| Nima qilish kerak | Buyruq |
|---|---|
| Bot ishlayaptimi? | `pm2 status` |
| Loglarni ko'rish | `pm2 logs oga-bot` |
| Qayta ishga tushirish | `pm2 restart oga-bot` |
| To'xtatish | `pm2 stop oga-bot` |
| Diskda joy | `df -h` |

## Muammo bo'lsa

| Belgi | Sabab va yechim |
|---|---|
| Logda `409: Conflict` | Bot boshqa joyda ham ishlayapti (masalan, kompyuterda). O'shani o'chiring |
| `.env sozlamalari noto'g'ri` | `.env` da biror qiymat xato. Xabarda qaysi biri ekani yozilgan |
| `Can't reach database` | `.env` dagi `DATABASE_URL` paroli xato |
| Panel ochilmaydi | `systemctl status nginx` va `pm2 status` ni tekshiring |
| Zakaz guruhga tushmayapti | Bot guruhda admin bo'lishi kerak. Guruhda `/link` ni qayta yozing |

## Xavfsizlik

- O'rnatib bo'lgach, root parolini almashtiring: `passwd`
- `PANEL_PASSWORD` kuchli bo'lsin
- `.env` faylini hech kimga bermang va GitHub'ga yuklamang

---

## Qo'shimcha: kompyuterdagi eski ma'lumotlarni ko'chirish

Bot avval kompyuterda ishlagan bo'lsa, mijozlar, zakazlar va guruhlarni yo'qotmaslik uchun ularni serverga ko'chiring. Buni **7-qadamda, `npm run db:seed` dan oldin** qiling.

**Kompyuterda.** Avval botni o'chiring, keyin:

```bash
cd ~/Projects/oga-market
npx tsx scripts/transfer-data.ts export oga-data.json
scp oga-data.json root@95.130.227.53:/home/oga/app/
rm oga-data.json
```

**Serverda:**

```bash
chown oga:oga /home/oga/app/oga-data.json     # root sifatida
sudo -iu oga
cd app
npx tsx scripts/transfer-data.ts import oga-data.json
rm oga-data.json
```

Keyin 7-qadamni davom ettiring (`npm run db:seed` → `pm2 start ...`).
