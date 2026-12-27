# DayNews v2

Uch tilli (uz / ru / en) yangiliklar agregatori. Tashqi kutubxonalarsiz: faqat Node.js 22.5+ (ichki `node:sqlite`).

## Nima ishlaydi (hammasi avtomatik testdan o'tgan: `npm test`, 171 tekshiruv)
- Bosh sahifa, bo'limlar (12), hududlar (13 viloyat + qit'alar), qidiruv (bo'lim/hudud/sana filtri, saralash), maqola sahifasi (yagona URL, asl manba havolasi, ulashish, o'xshash maqolalar)
- RSS/Atom yig'ish, dublikat aniqlash, har bir manba holati va xatosi adminda ko'rinadi
- Gemini (faqat server tomonida): qisqartirish, 3 tilga tarjima, bo'lim aniqlash, muqobil sarlavha, faktlar, imlo tuzatish
- Maxfiy admin panel (`ADMIN_PATH`), `ADMIN_EMAILS` ruxsat ro'yxati, har bir so'rov serverda tekshiriladi
- Akkaunt (Google orqali): saqlanganlar, o'qish tarixi, bildirishnoma sozlamalari (sukut bo'yicha o'chiq)
- SEO: sitemap.xml, robots.txt, canonical, Open Graph, NewsArticle JSON-LD

## Hali qilinmagan / cheklovlar (halol ro'yxat)
- **Xarita orqali ko'rish** yo'q (talabda "ixtiyoriy" edi).
- **Bildirishnomalar faqat sayt ichida** (push/email yo'q).
- Reuters va AP ochiq RSS bermaydi, shuning uchun ro'yxatda yo'q.
- Kun.uz, Gazeta.uz, Daryo.uz va BBC manzillari **haqiqiy tarmoqda hali tekshirilmagan**: sinov muhitida bu saytlarga ruxsat yo'q edi. Birinchi ishga tushirishda Admin → Manbalar sahifasida holatlarini ko'ring; ishlamaganini o'chiring yoki manzilini to'g'rilang.
- Gemini haqiqiy kalit bilan sinalmagan (testlar soxta server bilan). Birinchi marta admin ichida bitta maqolada sinab ko'ring.
- Rasmlar sukut bo'yicha ko'rsatilmaydi (huquq aniq emas); har bir manba uchun adminda yoqiladi.
- Bir jarayonli (single-process) joylashtirish uchun mo'ljallangan; limitlar xotirada saqlanadi.

## Kirish tizimi
- **O'quvchilar:** faqat Google orqali (parol yo'q). `GOOGLE_CLIENT_ID` va `GOOGLE_CLIENT_SECRET` kerak; Google Cloud Console'da "Web application" OAuth mijozini yarating va ruxsat etilgan yo'naltirish manzili sifatida `BASE_URL/auth/google/callback` ni qo'shing. Haqiqiy Google bilan hali sinalmagan (testlar soxta Google serveri bilan).
- **Admin:** faqat parol bilan, kirish sahifasi `ADMIN_PATH/login` ostida (ommaviy sayt unga havola bermaydi). Admin emaili Google orqali kira olmaydi. Parol `ADMIN_PASSWORD_HASH` (xesh) orqali o'rnatiladi; oddiy parol hech qayerda saqlanmaydi.

## Ishga tushirish
```bash
cp .env.example .env     # ADMIN_EMAILS, ADMIN_PASSWORD_HASH, GOOGLE_*, GEMINI_API_KEY ni to'ldiring
node --env-file=.env --disable-warning=ExperimentalWarning server.js
```
Admin: `BASE_URL/admin/login` (yoki o'zgartirgan `ADMIN_PATH`). Yangiliklar har `INGEST_INTERVAL_MIN` daqiqada yig'iladi va **tasdiqlashni kutadi**; AI matnlari ham tahrirchi tasdiqlamaguncha nashr qilinmaydi.

## Muhit o'zgaruvchilari
`PORT`, `BASE_URL`, `DATA_DIR`, `ADMIN_PATH`, `ADMIN_EMAILS`, `ADMIN_PASSWORD_HASH`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GEMINI_API_KEY`, `GEMINI_MODEL`, `COOKIE_SECURE` (HTTPS bo'lsa 1), `TRUST_PROXY`, `INGEST_INTERVAL_MIN`. Kalitni hech qachon GitHub'ga yoki frontendga qo'ymang.

## Joylashtirish
Doimiy ishlaydigan Node serveri va doimiy disk (SQLite fayli uchun) kerak. Render/Railway/Fly.io kabi xizmatlarning bepul rejalarida server uxlab qolishi yoki disk o'chib ketishi mumkin: hozirgi shartlarini o'zingiz tekshiring, 24/7 va'da qilmayman. Arzon VPS ishonchliroq. HTTPS uchun Caddy/Nginx orqasiga qo'ying va `COOKIE_SECURE=1`, `TRUST_PROXY=1` qo'ying.
