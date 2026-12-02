"use strict";
/**
 * Olmachi Lokator — backend (Node.js + Express + SQLite)
 *
 * Rollar:
 *   admin   — parol (ADMIN_PASSWORD) bilan kiradi; magazin va haydovchilarni boshqaradi.
 *   driver  — admin bergan kod bilan kiradi; faqat o'ziga ruxsat berilgan magazinlarni ko'radi.
 *
 * Ishga tushirish: `npm start` (sozlamalar .env faylidan yoki muhit o'zgaruvchilaridan olinadi).
 */
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

/* ---------- .env (qo'shimcha kutubxonasiz) ---------- */
(function loadEnv() {
  const file = path.join(__dirname, ".env");
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/i);
    if (!m || line.trim().startsWith("#")) continue;
    if (process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^(['"])(.*)\1$/, "$2");
  }
})();

const express = require("express");
const { DatabaseSync } = require("node:sqlite"); // Node ichiga o'rnatilgan SQLite — C++ kompilyatsiya kerak emas
const jwt = require("jsonwebtoken");

/* ---------- Sozlamalar ---------- */
const PORT = Number(process.env.PORT) || 3000;
const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(__dirname, "data"));
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || "";
const SEED_DEMO = process.env.SEED_DEMO !== "false";
const TOKEN_DAYS = Number(process.env.TOKEN_DAYS) || 30;
const MAPBOX_TOKEN = process.env.MAPBOX_TOKEN || "";
const MAPTILER_KEY = process.env.MAPTILER_KEY || "";
const MAX_IMAGE_CHARS = 1_500_000; // ~1.1 MB base64

if (!ADMIN_PASSWORD || ADMIN_PASSWORD.length < 6) {
  console.error("XATO: ADMIN_PASSWORD o'rnatilmagan yoki 6 belgidan qisqa. .env.example ga qarang.");
  process.exit(1);
}

/* ---------- Baza ---------- */
fs.mkdirSync(DATA_DIR, { recursive: true });
const raw = new DatabaseSync(path.join(DATA_DIR, "olmachi.db"));
const db = {
  exec: (sql) => raw.exec(sql),
  pragma: (s) => raw.exec("PRAGMA " + s),
  prepare: (sql) => {
    const st = raw.prepare(sql);
    st.setAllowUnknownNamedParameters(true);
    return st;
  },
  transaction: (fn) => (...a) => {
    raw.exec("BEGIN");
    try { const r = fn(...a); raw.exec("COMMIT"); return r; }
    catch (e) { raw.exec("ROLLBACK"); throw e; }
  },
};
db.pragma("journal_mode = WAL");
db.pragma("foreign_keys = ON");
db.exec(`
  CREATE TABLE IF NOT EXISTS stores (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    landmark TEXT NOT NULL DEFAULT '',
    phone TEXT NOT NULL DEFAULT '',
    lat REAL NOT NULL,
    lon REAL NOT NULL,
    image TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS drivers (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    phone TEXT NOT NULL DEFAULT '',
    car TEXT NOT NULL DEFAULT '',
    code TEXT NOT NULL UNIQUE,
    active INTEGER NOT NULL DEFAULT 1,
    all_stores INTEGER NOT NULL DEFAULT 1,
    store_ids TEXT NOT NULL DEFAULT '[]',
    last_login TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
`);

/** JWT sirini bir marta yaratib bazada saqlaymiz (yoki JWT_SECRET muhit o'zgaruvchisidan) */
function getJwtSecret() {
  if (process.env.JWT_SECRET) return process.env.JWT_SECRET;
  const row = db.prepare("SELECT value FROM settings WHERE key='jwt_secret'").get();
  if (row) return row.value;
  const v = crypto.randomBytes(48).toString("hex");
  db.prepare("INSERT INTO settings(key,value) VALUES('jwt_secret',?)").run(v);
  return v;
}
const JWT_SECRET = getJwtSecret();
// Admin paroli o'zgarsa, eski admin tokenlari avtomatik bekor bo'ladi
const PW_FINGERPRINT = crypto.createHash("sha256").update(JWT_SECRET + ADMIN_PASSWORD).digest("hex").slice(0, 12);

/* ---------- Yordamchilar ---------- */
const uid = () => crypto.randomUUID();
const now = () => new Date().toISOString();

function safeEqual(a, b) {
  const ha = crypto.createHash("sha256").update(String(a)).digest();
  const hb = crypto.createHash("sha256").update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

/** Magazin ma'lumotini tekshirish va tozalash */
function cleanStore(b, { partialId } = {}) {
  if (!b || typeof b !== "object") throw new HttpError(400, "Noto'g'ri so'rov");
  const name = String(b.name ?? "").trim().slice(0, 80);
  const lat = Number(b.lat), lon = Number(b.lon);
  if (!name) throw new HttpError(400, "Magazin nomi kerak");
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180)
    throw new HttpError(400, "Koordinata noto'g'ri");
  let image = typeof b.image === "string" ? b.image : "";
  if (image && !/^data:image\/(jpeg|png|webp|svg\+xml)[;,]/i.test(image)) image = "";
  if (image.length > MAX_IMAGE_CHARS) throw new HttpError(413, "Rasm juda katta");
  return {
    id: partialId || (typeof b.id === "string" && b.id && b.id.length <= 64 ? b.id : uid()),
    name,
    landmark: String(b.landmark ?? "").trim().slice(0, 500),
    phone: String(b.phone ?? "").trim().slice(0, 30),
    lat, lon, image,
  };
}

const CODE_RE = /^[A-Z0-9]{6,16}$/;
function cleanDriver(b, id) {
  if (!b || typeof b !== "object") throw new HttpError(400, "Noto'g'ri so'rov");
  const name = String(b.name ?? "").trim().slice(0, 60);
  const code = String(b.code ?? "").trim().toUpperCase();
  if (!name) throw new HttpError(400, "Ism kerak");
  if (!CODE_RE.test(code)) throw new HttpError(400, "Kod 6–16 ta lotin harf/raqamdan iborat bo'lsin");
  const all = b.all_stores !== false && b.all_stores !== 0;
  const ids = Array.isArray(b.store_ids) ? b.store_ids.filter((x) => typeof x === "string").slice(0, 500) : [];
  return {
    id: id || (typeof b.id === "string" && b.id && b.id.length <= 64 ? b.id : uid()),
    name, code,
    phone: String(b.phone ?? "").trim().slice(0, 30),
    car: String(b.car ?? "").trim().slice(0, 30),
    active: b.active === false || b.active === 0 ? 0 : 1,
    all_stores: all ? 1 : 0,
    store_ids: JSON.stringify(all ? [] : ids),
  };
}
const driverOut = (d) => ({ id: d.id, name: d.name, phone: d.phone, car: d.car, code: d.code, active: !!d.active,
  all_stores: !!d.all_stores, store_ids: JSON.parse(d.store_ids || "[]"), last_login: d.last_login });

/* ---------- Tayyor so'rovlar ---------- */
const q = {
  allStores: db.prepare("SELECT id,name,landmark,phone,lat,lon,image FROM stores ORDER BY name COLLATE NOCASE"),
  getStore: db.prepare("SELECT id FROM stores WHERE id=?"),
  upsertStore: db.prepare(`INSERT INTO stores(id,name,landmark,phone,lat,lon,image) VALUES(@id,@name,@landmark,@phone,@lat,@lon,@image)
    ON CONFLICT(id) DO UPDATE SET name=@name,landmark=@landmark,phone=@phone,lat=@lat,lon=@lon,image=@image,updated_at=datetime('now')`),
  delStore: db.prepare("DELETE FROM stores WHERE id=?"),
  delAllStores: db.prepare("DELETE FROM stores"),
  allDrivers: db.prepare("SELECT * FROM drivers ORDER BY name COLLATE NOCASE"),
  driverById: db.prepare("SELECT * FROM drivers WHERE id=?"),
  driverByCode: db.prepare("SELECT * FROM drivers WHERE code=?"),
  upsertDriver: db.prepare(`INSERT INTO drivers(id,name,phone,car,code,active,all_stores,store_ids) VALUES(@id,@name,@phone,@car,@code,@active,@all_stores,@store_ids)
    ON CONFLICT(id) DO UPDATE SET name=@name,phone=@phone,car=@car,code=@code,active=@active,all_stores=@all_stores,store_ids=@store_ids,updated_at=datetime('now')`),
  delDriver: db.prepare("DELETE FROM drivers WHERE id=?"),
  touchLogin: db.prepare("UPDATE drivers SET last_login=? WHERE id=?"),
};

/* ---------- Namuna ma'lumotlar (baza bo'sh bo'lsa) ---------- */
function placeholderImage(name, color) {
  const esc = (v) => String(v).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 600"><rect width="800" height="600" fill="#0f172a"/>
  <rect x="80" y="170" width="640" height="380" fill="#334155"/><rect x="60" y="120" width="680" height="80" rx="10" fill="${color}"/>
  <text x="400" y="176" font-family="Arial,sans-serif" font-size="44" font-weight="700" fill="#fff" text-anchor="middle">${esc(name)}</text>
  <rect x="120" y="300" width="240" height="170" rx="8" fill="#7dd3fc" opacity=".8"/><rect x="440" y="290" width="150" height="260" rx="8" fill="#0b1222"/>
  <text x="400" y="580" font-family="Arial,sans-serif" font-size="22" fill="#94a3b8" text-anchor="middle">Namuna rasm — haqiqiy rasm bilan almashtiring</text></svg>`;
  return "data:image/svg+xml;charset=UTF-8," + encodeURIComponent(svg);
}
if (SEED_DEMO && db.prepare("SELECT COUNT(*) c FROM stores").get().c === 0) {
  [
    ["Olmachi 1", "Markaziy bozor asosiy darvozasi yonida, ko'k peshlavhali do'kon.", 40.4915, 68.7811, "#047857"],
    ["Olmachi 2", "Vokzal ro'parasidagi bekat orqasida, 5-qavatli g'ishtli dom yonida.", 40.4872, 68.7895, "#0369a1"],
    ["Dom tagidagi market", "5-qavatli sariq domning tagida, dorixona yonida.", 40.4958, 68.7764, "#b45309"],
  ].forEach(([name, landmark, lat, lon, c]) => q.upsertStore.run({ id: uid(), name, landmark, phone: "", lat, lon, image: placeholderImage(name, c) }));
  console.log("Namuna magazinlar qo'shildi (SEED_DEMO=false bilan o'chirish mumkin).");
}

/* ---------- Express ---------- */
const app = express();
app.disable("x-powered-by");
{
  const tp = (process.env.TRUST_PROXY || "").trim().toLowerCase();
  if (tp === "true") app.set("trust proxy", 1);
  else if (tp && tp !== "false" && tp !== "0") app.set("trust proxy", /^\d+$/.test(tp) ? Number(tp) : process.env.TRUST_PROXY.trim());
}
app.use(express.json({ limit: "40mb" }));   // import (ko'p rasm) uchun
app.use((req, res, next) => {
  res.set({ "X-Content-Type-Options": "nosniff", "Referrer-Policy": "same-origin", "X-Frame-Options": "SAMEORIGIN" });
  next();
});

/* Login urinishlarini cheklash (kodni taxmin qilib topishdan himoya) */
const fails = new Map(); // ip -> { n, until }
const MAX_FAILS = 8, LOCK_MS = 15 * 60 * 1000;
function checkLock(ip) {
  const f = fails.get(ip);
  if (f && f.n >= MAX_FAILS && Date.now() < f.until) throw new HttpError(429, `Juda ko'p urinish. ${Math.ceil((f.until - Date.now()) / 60000)} daqiqadan keyin qayta urining.`);
  if (f && Date.now() >= f.until) fails.delete(ip);
}
function registerFail(ip) {
  const f = fails.get(ip) || { n: 0, until: 0 };
  f.n++; f.until = Date.now() + LOCK_MS; fails.set(ip, f);
}
setInterval(() => { for (const [ip, f] of fails) if (Date.now() >= f.until) fails.delete(ip); }, 10 * 60 * 1000).unref();

const sign = (payload) => jwt.sign(payload, JWT_SECRET, { expiresIn: `${TOKEN_DAYS}d` });

/** Tokenni tekshiradi; haydovchi holati (faol/bloklangan) har so'rovda bazadan olinadi */
function auth(req, _res, next) {
  const m = /^Bearer (.+)$/.exec(req.headers.authorization || "");
  if (!m) return next(new HttpError(401, "Kirish talab qilinadi"));
  let p;
  try { p = jwt.verify(m[1], JWT_SECRET); } catch { return next(new HttpError(401, "Sessiya tugagan, qayta kiring")); }
  if (p.role === "admin") {
    if (p.pwv !== PW_FINGERPRINT) return next(new HttpError(401, "Parol o'zgargan, qayta kiring"));
    req.user = { role: "admin" };
  } else if (p.role === "driver") {
    const d = q.driverById.get(p.sub);
    if (!d || !d.active || d.code !== p.code) return next(new HttpError(401, "Akkaunt o'chirilgan yoki bloklangan"));
    req.user = { role: "driver", driver: d };
  } else return next(new HttpError(401, "Noto'g'ri token"));
  next();
}
const adminOnly = (req, _res, next) => (req.user.role === "admin" ? next() : next(new HttpError(403, "Faqat admin uchun")));
const wrap = (fn) => (req, res, next) => { try { fn(req, res, next); } catch (e) { next(e); } };

/* ---------- Ochiq yo'llar ---------- */
app.get("/api/health", (_req, res) => res.json({ ok: true }));

// Xarita kalitlari (Mapbox pk.* / MapTiler) — ular brauzer uchun mo'ljallangan ochiq kalitlar
app.get("/api/config", (_req, res) => res.json({ mapboxToken: MAPBOX_TOKEN, maptilerKey: MAPTILER_KEY }));

app.post("/api/auth/login", wrap((req, res) => {
  const ip = req.ip || "?";
  checkLock(ip);
  const { code, password } = req.body || {};
  if (typeof password === "string" && password) {
    if (!safeEqual(password, ADMIN_PASSWORD)) { registerFail(ip); throw new HttpError(401, "Parol noto'g'ri"); }
    fails.delete(ip);
    return res.json({ token: sign({ role: "admin", pwv: PW_FINGERPRINT }), role: "admin" });
  }
  const c = String(code ?? "").trim().toUpperCase();
  const d = CODE_RE.test(c) ? q.driverByCode.get(c) : null;
  if (!d || !d.active) { registerFail(ip); throw new HttpError(401, "Kod noto'g'ri yoki akkaunt bloklangan"); }
  fails.delete(ip);
  q.touchLogin.run(now(), d.id);
  res.json({ token: sign({ role: "driver", sub: d.id, code: d.code }), role: "driver", driver: { id: d.id, name: d.name, car: d.car } });
}));

/* ---------- Himoyalangan yo'llar ---------- */
app.get("/api/me", auth, (req, res) => {
  const u = req.user;
  res.json(u.role === "admin" ? { role: "admin" } : { role: "driver", driver: { id: u.driver.id, name: u.driver.name, car: u.driver.car } });
});

app.get("/api/stores", auth, wrap((req, res) => {
  let rows = q.allStores.all();
  const u = req.user;
  if (u.role === "driver" && !u.driver.all_stores) {
    const allowed = new Set(JSON.parse(u.driver.store_ids || "[]"));
    rows = rows.filter((s) => allowed.has(s.id));
  }
  res.json(rows);
}));

app.post("/api/stores", auth, adminOnly, wrap((req, res) => {
  const s = cleanStore(req.body);
  q.upsertStore.run(s);
  res.status(201).json(s);
}));

app.put("/api/stores/:id", auth, adminOnly, wrap((req, res) => {
  if (!q.getStore.get(req.params.id)) throw new HttpError(404, "Magazin topilmadi");
  const s = cleanStore(req.body, { partialId: req.params.id });
  q.upsertStore.run(s);
  res.json(s);
}));

app.delete("/api/stores/:id", auth, adminOnly, wrap((req, res) => {
  const r = q.delStore.run(req.params.id);
  if (!r.changes) throw new HttpError(404, "Magazin topilmadi");
  res.json({ ok: true });
}));

/** Ommaviy yuklash (import / zaxiradan tiklash): mode = "replace" | "merge" */
app.post("/api/stores/bulk", auth, adminOnly, wrap((req, res) => {
  const { mode, stores } = req.body || {};
  if (!Array.isArray(stores)) throw new HttpError(400, "stores massivi kerak");
  const list = [];
  for (const s of stores) { try { list.push(cleanStore(s)); } catch { /* yaroqsizlarni o'tkazib yuboramiz */ } }
  if (!list.length) throw new HttpError(400, "Yaroqli magazin topilmadi");
  db.transaction(() => {
    if (mode === "replace") q.delAllStores.run();
    list.forEach((s) => q.upsertStore.run(s));
  })();
  res.json({ ok: true, count: list.length });
}));

/* Haydovchilar (faqat admin) */
app.get("/api/drivers", auth, adminOnly, wrap((_req, res) => res.json(q.allDrivers.all().map(driverOut))));

app.post("/api/drivers", auth, adminOnly, wrap((req, res) => {
  const d = cleanDriver(req.body);
  const dup = q.driverByCode.get(d.code);
  if (dup && dup.id !== d.id) throw new HttpError(409, "Bu kod band");
  q.upsertDriver.run(d);
  res.status(201).json(driverOut(q.driverById.get(d.id)));
}));

app.put("/api/drivers/:id", auth, adminOnly, wrap((req, res) => {
  if (!q.driverById.get(req.params.id)) throw new HttpError(404, "Haydovchi topilmadi");
  const d = cleanDriver(req.body, req.params.id);
  const dup = q.driverByCode.get(d.code);
  if (dup && dup.id !== d.id) throw new HttpError(409, "Bu kod band");
  q.upsertDriver.run(d);
  res.json(driverOut(q.driverById.get(d.id)));
}));

app.delete("/api/drivers/:id", auth, adminOnly, wrap((req, res) => {
  const r = q.delDriver.run(req.params.id);
  if (!r.changes) throw new HttpError(404, "Haydovchi topilmadi");
  res.json({ ok: true });
}));

app.use("/api", (_req, _res, next) => next(new HttpError(404, "Topilmadi")));

/* ---------- Frontend (statik fayllar) ---------- */
app.use(express.static(path.join(__dirname, "public"), { extensions: ["html"], maxAge: "5m" }));

/* ---------- Xatolarni qayta ishlash ---------- */
// eslint-disable-next-line no-unused-vars
app.use((err, _req, res, _next) => {
  if (err.type === "entity.too.large") err = new HttpError(413, "Yuboriladigan ma'lumot juda katta");
  else if (err.type === "entity.parse.failed") err = new HttpError(400, "JSON noto'g'ri");
  const status = err.status || 500;
  if (status >= 500) console.error(err);
  res.status(status).json({ error: status >= 500 ? "Server xatosi" : err.message });
});

if (require.main === module) {
  app.listen(PORT, () => console.log(`Olmachi Lokator: http://localhost:${PORT}`));
}
module.exports = { app, db };
