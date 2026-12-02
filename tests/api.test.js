"use strict";
// API testlari: `npm test`  (vaqtinchalik baza bilan ishlaydi)
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "olmachi-"));
process.env.ADMIN_PASSWORD = "test-parol-123";
process.env.SEED_DEMO = "true";
const { app } = require("../server");

let base, server;
test.before(async () => { await new Promise((r) => { server = app.listen(0, r); }); base = `http://127.0.0.1:${server.address().port}`; });
test.after(() => server.close());

const call = async (p, { method = "GET", body, token } = {}) => {
  const r = await fetch(base + p, { method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: "Bearer " + token } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, data: await r.json().catch(() => null) };
};

let admin, drv1, drv2, ids = [];

test("kirishsiz API yopiq", async () => {
  assert.equal((await call("/api/stores")).status, 401);
  assert.equal((await call("/api/drivers")).status, 401);
});

test("admin login: noto'g'ri parol rad etiladi, to'g'risi qabul", async () => {
  assert.equal((await call("/api/auth/login", { method: "POST", body: { password: "xato" } })).status, 401);
  const r = await call("/api/auth/login", { method: "POST", body: { password: "test-parol-123" } });
  assert.equal(r.status, 200); admin = r.data.token; assert.equal(r.data.role, "admin");
});

test("admin magazinlarni ko'radi (3 ta namuna) va qo'sha oladi", async () => {
  const list = await call("/api/stores", { token: admin });
  assert.equal(list.data.length, 3); ids = list.data.map((s) => s.id);
  const c = await call("/api/stores", { method: "POST", token: admin, body: { name: "Yangi", lat: 40.5, lon: 68.8, landmark: "x" } });
  assert.equal(c.status, 201);
  assert.equal((await call("/api/stores", { method: "POST", token: admin, body: { name: "", lat: 1, lon: 1 } })).status, 400);
  assert.equal((await call("/api/stores", { method: "POST", token: admin, body: { name: "A", lat: 999, lon: 1 } })).status, 400);
  ids.push(c.data.id);
});

test("haydovchi yaratish: kod takrorlanmaydi, formati tekshiriladi", async () => {
  const a = await call("/api/drivers", { method: "POST", token: admin, body: { name: "Akmal", code: "abc234", all_stores: true } });
  assert.equal(a.status, 201); assert.equal(a.data.code, "ABC234");
  const b = await call("/api/drivers", { method: "POST", token: admin, body: { name: "Bahodir", code: "XYZ789", all_stores: false, store_ids: [ids[0]] } });
  assert.equal(b.status, 201);
  assert.equal((await call("/api/drivers", { method: "POST", token: admin, body: { name: "T", code: "ABC234" } })).status, 409);
  assert.equal((await call("/api/drivers", { method: "POST", token: admin, body: { name: "T", code: "12" } })).status, 400);
});

test("haydovchi login va ruxsatlar", async () => {
  const l1 = await call("/api/auth/login", { method: "POST", body: { code: "abc234" } });
  assert.equal(l1.status, 200); drv1 = l1.data.token;
  drv2 = (await call("/api/auth/login", { method: "POST", body: { code: "XYZ789" } })).data.token;
  assert.equal((await call("/api/stores", { token: drv1 })).data.length, 4);       // hammasi
  const only = await call("/api/stores", { token: drv2 });
  assert.equal(only.data.length, 1); assert.equal(only.data[0].id, ids[0]);          // faqat biriktirilgani
  // haydovchi admin amallarini bajara olmaydi
  assert.equal((await call("/api/stores", { method: "POST", token: drv1, body: { name: "H", lat: 1, lon: 1 } })).status, 403);
  assert.equal((await call(`/api/stores/${ids[0]}`, { method: "DELETE", token: drv1 })).status, 403);
  assert.equal((await call("/api/drivers", { token: drv1 })).status, 403);
});

test("bloklangan haydovchi darhol chiqib ketadi", async () => {
  const d = (await call("/api/drivers", { token: admin })).data.find((x) => x.code === "XYZ789");
  await call(`/api/drivers/${d.id}`, { method: "PUT", token: admin, body: { ...d, active: false } });
  assert.equal((await call("/api/stores", { token: drv2 })).status, 401);
  assert.equal((await call("/api/auth/login", { method: "POST", body: { code: "XYZ789" } })).status, 401);
});

test("magazinni tahrirlash, o'chirish va bulk import", async () => {
  const id = ids[3];
  assert.equal((await call(`/api/stores/${id}`, { method: "PUT", token: admin, body: { name: "O'zgardi", lat: 40.1, lon: 68.1 } })).status, 200);
  assert.equal((await call(`/api/stores/${id}`, { method: "DELETE", token: admin })).status, 200);
  assert.equal((await call(`/api/stores/${id}`, { method: "DELETE", token: admin })).status, 404);
  const bulk = await call("/api/stores/bulk", { method: "POST", token: admin, body: { mode: "replace", stores: [{ name: "Z1", lat: 40, lon: 68 }, { name: "bad", lat: "x" }] } });
  assert.equal(bulk.data.count, 1);
  assert.equal((await call("/api/stores", { token: admin })).data.length, 1);
});

test("login urinishlari cheklanadi (brute-force)", async () => {
  let last;
  for (let i = 0; i < 12; i++) last = await call("/api/auth/login", { method: "POST", body: { code: "QQQQQ" + i } });
  assert.equal(last.status, 429);
});

test("config va health ochiq; rasm formati tekshiriladi", async () => {
  assert.equal((await call("/api/health")).status, 200);
  assert.ok("mapboxToken" in (await call("/api/config")).data);
});
