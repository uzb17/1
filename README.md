# 🍎 Olmachi Lokator (full-stack)

Taksi / yuk mashinasi haydovchisiga do'kon manzilini tez ko'rsatish: rasm, mo'ljal va bitta tugma bilan **Yandex Navigator** yoki **Google Maps**.

- **Backend:** Node.js + Express + SQLite (`node:sqlite`), JWT autentifikatsiya
- **Frontend:** `public/index.html` — mobile-first PWA (Leaflet, Tailwind CDN), service worker
- **Rollar:** `admin` (parol) va `driver` (admin bergan kod; faqat ruxsat berilgan magazinlarni ko'radi)

## Tez ishga tushirish

```bash
npm install
cp .env.example .env      # ADMIN_PASSWORD ni o'zgartiring!
npm start                 # http://localhost:3000
```

Birinchi kirish: **"Admin sifatida kirish"** → `.env` dagi parol. So'ng 🔒 tugmasi bilan admin rejimini yoqib, magazin va haydovchi (👥) qo'shing.
Haydovchiga kod va ilova havolasini «📤 Kodni yuborish» orqali Telegram'ga yuboring.

## Docker

```bash
cp .env.example .env
docker compose up -d --build
```
Baza `olmachi-data` volume'ida saqlanadi (`/data/olmachi.db`).

## Hosting (Render / Railway / VPS)

1. Repozitoriyni yuklang, build: `npm ci`, start: `npm start`.
2. Muhit o'zgaruvchilari: `ADMIN_PASSWORD`, `TRUST_PROXY=true`, `DATA_DIR=/data` (+ `MAPTILER_KEY`, `MAPBOX_TOKEN`).
3. **Doimiy disk (persistent disk / volume) ulang** va `DATA_DIR` ni shu diskka yo'naltiring — aks holda baza qayta ishga tushganda o'chadi.
4. GPS va kamera faqat **HTTPS** da ishlaydi (Render/Railway buni o'zi beradi).

## Sozlamalar (`.env`)

| O'zgaruvchi | Izoh |
|---|---|
| `ADMIN_PASSWORD` | **Majburiy**, kamida 6 belgi. O'zgartirsangiz, eski admin sessiyalari bekor bo'ladi |
| `PORT`, `DATA_DIR` | Port va baza papkasi |
| `JWT_SECRET` | Ixtiyoriy; bo'sh bo'lsa avtomatik yaratiladi va bazada saqlanadi |
| `TOKEN_DAYS` | Sessiya muddati (standart 30 kun) |
| `SEED_DEMO` | Bo'sh bazaga 3 ta namuna magazin qo'shish |
| `TRUST_PROXY` | Proksi orqasida `true` |
| `MAPTILER_KEY`, `MAPBOX_TOKEN` | Sun'iy yo'ldosh qatlami (MapTiler → Mapbox → Esri zanjiri). Faqat ochiq kalitlar! |

## API

| Metod | Yo'l | Kim |
|---|---|---|
| POST | `/api/auth/login` `{code}` yoki `{password}` | hamma |
| GET | `/api/me`, `/api/stores` | kirgan (haydovchiga faqat ruxsat berilganlari) |
| POST/PUT/DELETE | `/api/stores[/:id]`, `POST /api/stores/bulk` | admin |
| GET/POST/PUT/DELETE | `/api/drivers[/:id]` | admin |
| GET | `/api/config`, `/api/health` | hamma |

## Xavfsizlik

- Magazinlarni server rolga qarab filtrlaydi; haydovchi bloklansa, keyingi so'rovdayoq chiqib ketadi.
- Login urinishlari IP bo'yicha cheklangan (8 xato → 15 daqiqa blok); admin paroli vaqt-doimiy solishtiriladi.
- Kodlar 6 belgidan iborat tasodifiy qiymat — soddarog'ini (`123456`) qo'ymang.
- `.env` va `data/` ni git'ga qo'shmang (`.gitignore` da bor).

## Zaxira

- Admin rejimi → 💾 Zaxira → JSON eksport/import (rasmlar bilan).
- Yoki `data/olmachi.db` faylini nusxalang.

## Testlar

```bash
npm test
```
