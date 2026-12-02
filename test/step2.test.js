import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { start, KEY, cafeBody } from "./helpers.js";

let t;
before(async () => { t = await start(); });
after(async () => { await t.close(); });

test("platform API needs the platform key", async () => {
  assert.equal((await t.api("POST", "/api/platform/cafes", { body: cafeBody() })).status, 401);
  assert.equal((await t.api("POST", "/api/platform/cafes", { body: cafeBody(), key: "wrong" })).status, 401);
});

test("creates a cafe with owner, tables, QR tokens and menu in one call", async () => {
  const r = await t.api("POST", "/api/platform/cafes", { body: cafeBody(), key: KEY });
  assert.equal(r.status, 201);
  assert.equal(r.body.tables.length, 3);
  assert.equal(r.body.menu_items_created, 3);
  const tokens = r.body.tables.map((x) => x.qr_token);
  assert.equal(new Set(tokens).size, 3);
  assert.ok(tokens.every((x) => x.length >= 20));
  assert.match(r.body.tables[0].url, /\/m\/[A-Za-z0-9_-]{20,}$/);
  const db = await t.pool.query("select (select count(*) from dining_tables)::int tb, (select count(*) from menu_items)::int mi, (select count(*) from cafe_branding)::int br");
  assert.deepEqual(db.rows[0], { tb: 3, mi: 3, br: 1 });
});

test("rejects bad input", async () => {
  const bad = async (over, status = 400) =>
    assert.equal((await t.api("POST", "/api/platform/cafes", { body: cafeBody({ slug: "x-bad", owner_email: "x@bad.test", ...over }), key: KEY })).status, status, JSON.stringify(over));
  await bad({ owner_password: "short" });
  await bad({ slug: "Bad Slug!" });
  await bad({ gstin: "NOT-A-GSTIN" });
  await bad({ gst_rate_bp: 700 });
  await bad({ tables: 0 });
  await bad({ branding: { primary_color: "red" } });
  await bad({ menu: [{ category: "Tea", items: [{ name: "Chai", price_paise: 5 }] }] });
});

test("duplicates are refused and a failed create leaves nothing half-built", async () => {
  assert.equal((await t.api("POST", "/api/platform/cafes", { body: cafeBody(), key: KEY })).status, 409); // same slug
  const before = (await t.pool.query("select count(*)::int n from cafes")).rows[0].n;
  const r = await t.api("POST", "/api/platform/cafes", { body: cafeBody({ slug: "cafe-new" }), key: KEY }); // same owner email
  assert.equal(r.status, 409);
  assert.equal((await t.pool.query("select count(*)::int n from cafes")).rows[0].n, before);
});

test("owner logs in; each owner sees only their own cafe", async () => {
  await t.api("POST", "/api/platform/cafes", { body: cafeBody({ name: "Cafe Beta", slug: "cafe-beta", owner_email: "owner@beta.test", branding: { primary_color: "#112233" } }), key: KEY });
  const a = await t.api("POST", "/api/admin/login", { body: { email: "OWNER@alpha.test", password: "supersecret1" } });
  const b = await t.api("POST", "/api/admin/login", { body: { email: "owner@beta.test", password: "supersecret1" } });
  assert.equal(a.status, 200); assert.equal(b.status, 200);
  assert.equal((await t.api("GET", "/api/admin/me", { token: a.body.token })).body.cafe.name, "Cafe Alpha");
  const me = (await t.api("GET", "/api/admin/me", { token: b.body.token })).body.cafe;
  assert.equal(me.name, "Cafe Beta"); assert.equal(me.primary_color, "#112233");
});

test("wrong login looks the same for bad email and bad password; no token is refused", async () => {
  const x = await t.api("POST", "/api/admin/login", { body: { email: "owner@alpha.test", password: "wrongwrong" } });
  const y = await t.api("POST", "/api/admin/login", { body: { email: "nobody@x.test", password: "wrongwrong" } });
  assert.equal(x.status, 401); assert.deepEqual(x.body, y.body);
  assert.equal((await t.api("GET", "/api/admin/me")).status, 401);
  assert.equal((await t.api("GET", "/api/admin/me", { token: "garbage" })).status, 401);
});

test("deactivating a cafe locks out its owner immediately, even with a valid token", async () => {
  const login = await t.api("POST", "/api/admin/login", { body: { email: "owner@beta.test", password: "supersecret1" } });
  const list = (await t.api("GET", "/api/platform/cafes", { key: KEY })).body.cafes;
  const beta = list.find((c) => c.slug === "cafe-beta");
  assert.equal((await t.api("PATCH", `/api/platform/cafes/${beta.id}/active`, { body: { active: false }, key: KEY })).status, 200);
  assert.equal((await t.api("GET", "/api/admin/me", { token: login.body.token })).status, 403);
  assert.equal((await t.api("POST", "/api/admin/login", { body: { email: "owner@beta.test", password: "supersecret1" } })).status, 403);
});

test("login is rate limited after repeated failures", async () => {
  let last;
  for (let i = 0; i < 10; i++) last = await t.api("POST", "/api/admin/login", { body: { email: "brute@force.test", password: "nope-nope" } });
  assert.equal(last.status, 429);
});
