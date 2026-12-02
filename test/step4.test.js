import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { io as connect } from "socket.io-client";
import { start, KEY, cafeBody } from "./helpers.js";

let t, A, B, ownerA, ownerB;
const ids = { A: {}, B: {} };
const bearer = (x) => ({ token: x.token });
const login = async (email, password = "supersecret1") => (await t.api("POST", "/api/admin/login", { body: { email, password } })).body;
async function paidOrder(cafe, tableIdx, lines) {
  const tok = cafe.tables[tableIdx].qr_token;
  const o = (await t.api("POST", `/api/m/${tok}/orders`, { body: { items: lines } })).body.order;
  await t.api("POST", `/api/m/${tok}/orders/${o.public_id}/mock-pay`);
  return o;
}
const dashOrders = async (who, scope = "active") => (await t.api("GET", `/api/admin/orders?scope=${scope}`, bearer(who))).body.orders;
const waitFor = (sock, ev, ms = 2000) => new Promise((res, rej) => { const timer = setTimeout(() => rej(new Error(`timeout waiting for ${ev}`)), ms); sock.once(ev, (d) => { clearTimeout(timer); res(d); }); });

before(async () => {
  t = await start();
  A = (await t.api("POST", "/api/platform/cafes", { body: cafeBody(), key: KEY })).body;
  B = (await t.api("POST", "/api/platform/cafes", { body: cafeBody({ name: "Cafe Beta", slug: "cafe-beta", invoice_prefix: "BT", owner_email: "owner@beta.test" }), key: KEY })).body;
  for (const [k, slug] of [["A", "cafe-alpha"], ["B", "cafe-beta"]]) {
    const r = await t.pool.query("select i.id, i.name from menu_items i join cafes c on c.id = i.cafe_id where c.slug = $1", [slug]);
    ids[k] = Object.fromEntries(r.rows.map((x) => [x.name, x.id]));
  }
  ownerA = await login("owner@alpha.test");
  ownerB = await login("owner@beta.test");
});
after(async () => { await t.close(); });

test("the kitchen sees only PAID orders, and only its own cafe's", async () => {
  const tok = A.tables[0].qr_token;
  await t.api("POST", `/api/m/${tok}/orders`, { body: { items: [{ menu_item_id: ids.A.Cappuccino, qty: 1 }] } }); // never paid
  await paidOrder(A, 0, [{ menu_item_id: ids.A.Cappuccino, qty: 2 }, { menu_item_id: ids.A["Cold Coffee"], qty: 1 }]);
  await paidOrder(B, 0, [{ menu_item_id: ids.B.Cappuccino, qty: 1 }]);
  const a = await dashOrders(ownerA), b = await dashOrders(ownerB);
  assert.equal(a.length, 1); assert.equal(b.length, 1);
  assert.equal(a[0].table_label, "T1"); assert.equal(a[0].status, "new");
  assert.equal(a[0].items.length, 2); assert.equal(a[0].total_paise, 58800);
  assert.match(a[0].invoice_no, /^CA\//); assert.match(b[0].invoice_no, /^BT\//);
});

test("login and dashboard calls are refused without a valid session", async () => {
  assert.equal((await t.api("GET", "/api/admin/orders")).status, 401);
  assert.equal((await t.api("GET", "/api/admin/orders", { token: "nonsense" })).status, 401);
});

test("an order moves one stage at a time and stages cannot be skipped or reversed", async () => {
  const [o] = await dashOrders(ownerA);
  const move = (to, who = ownerA) => t.api("PATCH", `/api/admin/orders/${o.id}/status`, { ...bearer(who), body: { status: to } });
  assert.equal((await move("ready")).status, 409);      // new -> ready skips a stage
  assert.equal((await move("served")).status, 409);
  assert.equal((await move("new")).status, 400);        // cannot go back
  assert.equal((await move("bogus")).status, 400);
  assert.equal((await move("preparing", ownerB)).status, 404); // another cafe's order
  assert.equal((await move("preparing")).status, 200);
  assert.equal((await move("preparing")).status, 409);  // already there
  assert.equal((await move("ready")).status, 200);
  assert.equal((await move("served")).status, 200);
  assert.equal((await move("cancelled")).status, 409);  // served orders are final
  assert.equal((await dashOrders(ownerA)).length, 0);
  assert.equal((await dashOrders(ownerA, "served")).length, 1);
});

test("an unpaid order cannot be moved by the kitchen", async () => {
  const tok = A.tables[1].qr_token;
  const o = (await t.api("POST", `/api/m/${tok}/orders`, { body: { items: [{ menu_item_id: ids.A.Cappuccino, qty: 1 }] } })).body.order;
  const row = (await t.pool.query("select id from orders where public_id = $1", [o.public_id])).rows[0];
  assert.equal((await t.api("PATCH", `/api/admin/orders/${row.id}/status`, { ...bearer(ownerA), body: { status: "preparing" } })).status, 404);
});

test("stats and the bill register add up", async () => {
  const s = (await t.api("GET", "/api/admin/stats", bearer(ownerA))).body;
  assert.equal(s.served_today, 1); assert.equal(s.active, 0); assert.equal(s.paid_today_paise, 58800);
  const inv = (await t.api("GET", "/api/admin/invoices", bearer(ownerA))).body;
  assert.equal(inv.invoices.length, 1);
  assert.deepEqual(inv.totals_excluding_cancelled, { count: 1, taxable_paise: 56000, gst_paise: 2800, total_paise: 58800 });
  assert.equal((await t.api("GET", "/api/admin/invoices?from=bad", bearer(ownerA))).status, 400);
  const csv = await t.api("GET", "/api/admin/invoices.csv", { ...bearer(ownerA), raw: true });
  assert.equal(csv.status, 200); assert.match(csv.headers.get("content-type"), /text\/csv/);
  const lines = csv.text.trim().split("\n");
  assert.equal(lines.length, 2); assert.match(lines[1], /"588\.00"/); assert.match(lines[1], /"14\.00"/);
});

test("menu: owner edits, staff may only mark sold out, other cafes are untouchable", async () => {
  const staff = (await t.api("POST", "/api/admin/staff", { ...bearer(ownerA), body: { email: "staff@alpha.test", password: "staffpass1" } }));
  assert.equal(staff.status, 201);
  const staffA = await login("staff@alpha.test", "staffpass1");
  const id = ids.A.Cappuccino;
  assert.equal((await t.api("PATCH", `/api/admin/menu-items/${id}`, { ...bearer(staffA), body: { available: false } })).status, 200);
  assert.equal((await t.api("PATCH", `/api/admin/menu-items/${id}`, { ...bearer(staffA), body: { price_paise: 100 } })).status, 403);
  assert.equal((await t.api("PATCH", `/api/admin/menu-items/${id}`, { ...bearer(ownerB), body: { available: true } })).status, 404);
  assert.equal((await t.api("PATCH", `/api/admin/menu-items/${id}`, { ...bearer(ownerA), body: { price_paise: 5 } })).status, 400);
  assert.equal((await t.api("PATCH", `/api/admin/menu-items/${id}`, { ...bearer(ownerA), body: {} })).status, 400);
  const guest = await t.api("GET", `/api/m/${A.tables[0].qr_token}/menu`);
  assert.equal(guest.body.categories[0].items[0].available, false);
  await t.api("PATCH", `/api/admin/menu-items/${id}`, { ...bearer(ownerA), body: { available: true, price_paise: 19000 } });
  const [old] = await dashOrders(ownerA, "served");
  assert.equal(old.items[0].price_paise, 18000); // an old order keeps the price it was placed at
  const cat = await t.api("POST", "/api/admin/categories", { ...bearer(ownerA), body: { name: "Desserts" } });
  assert.equal(cat.status, 201);
  const item = await t.api("POST", "/api/admin/menu-items", { ...bearer(ownerA), body: { category_id: cat.body.category.id, name: "Brownie", price_paise: 16000 } });
  assert.equal(item.status, 201);
  const bCat = (await t.api("GET", "/api/admin/menu", bearer(ownerB))).body.categories[0].id;
  assert.equal((await t.api("POST", "/api/admin/menu-items", { ...bearer(ownerA), body: { category_id: bCat, name: "Sneaky", price_paise: 1000 } })).status, 404);
  assert.equal((await t.api("PATCH", `/api/admin/menu-items/${item.body.item.id}`, { ...bearer(ownerA), body: { category_id: bCat } })).status, 400); // cannot move into another cafe
  assert.equal((await t.api("POST", "/api/admin/categories", { ...bearer(staffA), body: { name: "X" } })).status, 403);
});

test("branding and cafe settings validate input and show up for guests", async () => {
  const put = (body) => t.api("PUT", "/api/admin/branding", { ...bearer(ownerA), body });
  assert.equal((await put({ primary_color: "red" })).status, 400);
  assert.equal((await put({ logo_url: "http://insecure.example/logo.png" })).status, 400);
  assert.equal((await put({ logo_url: "javascript:alert(1)" })).status, 400);
  assert.equal((await put({ layout: "mosaic" })).status, 400);
  assert.equal((await put({ tagline: "x".repeat(81) })).status, 400);
  assert.equal((await put({ tagline: "Best chai in town", primary_color: "#112233", layout: "compact", logo_url: "https://cdn.example.com/logo.png" })).status, 200);
  const m = (await t.api("GET", `/api/m/${A.tables[0].qr_token}/menu`)).body.cafe;
  assert.equal(m.tagline, "Best chai in town"); assert.equal(m.primary_color, "#112233"); assert.equal(m.layout, "compact");
  assert.equal((await t.api("PATCH", "/api/admin/cafe", { ...bearer(ownerA), body: { gst_rate_bp: 999 } })).status, 400);
  assert.equal((await t.api("PATCH", "/api/admin/cafe", { ...bearer(ownerA), body: { gstin: "BAD" } })).status, 400);
  assert.equal((await t.api("PATCH", "/api/admin/cafe", { ...bearer(ownerA), body: { name: "Cafe Alpha Deluxe", gst_rate_bp: 1200 } })).status, 200);
  assert.equal((await t.api("GET", `/api/m/${A.tables[0].qr_token}/menu`)).body.cafe.name, "Cafe Alpha Deluxe");
});

test("rotating a table's QR token kills the old QR at once", async () => {
  const tables = (await t.api("GET", "/api/admin/tables", bearer(ownerA))).body.tables;
  const t3 = tables.find((x) => x.label === "T3");
  const r = await t.api("POST", `/api/admin/tables/${t3.id}/rotate-token`, bearer(ownerA));
  assert.notEqual(r.body.table.qr_token, t3.qr_token);
  assert.equal((await t.api("GET", `/api/m/${t3.qr_token}/menu`)).status, 404);
  assert.equal((await t.api("GET", `/api/m/${r.body.table.qr_token}/menu`)).status, 200);
  const bTable = (await t.api("GET", "/api/admin/tables", bearer(ownerB))).body.tables[0];
  assert.equal((await t.api("POST", `/api/admin/tables/${bTable.id}/rotate-token`, bearer(ownerA))).status, 404);
  assert.equal((await t.api("POST", "/api/admin/tables", { ...bearer(ownerA), body: { label: "T1" } })).status, 409);
  assert.equal((await t.api("POST", "/api/admin/tables", { ...bearer(ownerA), body: { label: "Garden 1" } })).status, 201);
});

test("staff accounts: owner-only management, instant lock-out when deleted", async () => {
  const staffA = await login("staff@alpha.test", "staffpass1");
  assert.equal((await t.api("GET", "/api/admin/staff", bearer(staffA))).status, 403);
  assert.equal((await t.api("GET", "/api/admin/tables", bearer(staffA))).status, 403);
  assert.equal((await t.api("GET", "/api/admin/orders", bearer(staffA))).status, 200);
  assert.equal((await t.api("POST", "/api/admin/staff", { ...bearer(ownerA), body: { email: "staff@alpha.test", password: "staffpass1" } })).status, 409);
  const list = (await t.api("GET", "/api/admin/staff", bearer(ownerA))).body.users;
  const me = list.find((u) => u.role === "owner");
  assert.equal((await t.api("DELETE", `/api/admin/staff/${me.id}`, bearer(ownerA))).status, 400); // cannot delete yourself
  const st = list.find((u) => u.email === "staff@alpha.test");
  assert.equal((await t.api("DELETE", `/api/admin/staff/${st.id}`, bearer(ownerB))).status, 404);
  assert.equal((await t.api("DELETE", `/api/admin/staff/${st.id}`, bearer(ownerA))).status, 200);
  assert.equal((await t.api("GET", "/api/admin/orders", bearer(staffA))).status, 401); // old token dies immediately
});

test("changing the password invalidates old sessions", async () => {
  const old = await login("owner@beta.test");
  assert.equal((await t.api("POST", "/api/admin/password", { ...bearer(old), body: { current_password: "wrong", new_password: "newpassword1" } })).status, 401);
  assert.equal((await t.api("POST", "/api/admin/password", { ...bearer(old), body: { current_password: "supersecret1", new_password: "short" } })).status, 400);
  await new Promise((r) => setTimeout(r, 1100)); // tokens are timestamped in whole seconds
  assert.equal((await t.api("POST", "/api/admin/password", { ...bearer(old), body: { current_password: "supersecret1", new_password: "newpassword1" } })).status, 200);
  assert.equal((await t.api("GET", "/api/admin/orders", bearer(old))).status, 401);
  assert.equal((await t.api("POST", "/api/admin/login", { body: { email: "owner@beta.test", password: "supersecret1" } })).status, 401);
  const fresh = await login("owner@beta.test", "newpassword1");
  assert.equal((await t.api("GET", "/api/admin/orders", bearer(fresh))).status, 200);
});

test("live updates: the right cafe hears a new order, and the guest hears status changes", async () => {
  const sockA = connect(t.base, { auth: { token: ownerA.token }, transports: ["websocket"] });
  const freshB = await login("owner@beta.test", "newpassword1");
  const sockB = connect(t.base, { auth: { token: freshB.token }, transports: ["websocket"] });
  await Promise.all([waitFor(sockA, "connect"), waitFor(sockB, "connect")]);
  let leaked = false; sockB.on("order:new", () => { leaked = true; });

  const tok = A.tables[0].qr_token;
  const placed = (await t.api("POST", `/api/m/${tok}/orders`, { body: { items: [{ menu_item_id: ids.A["Cold Coffee"], qty: 1 }] } })).body.order;
  const guest = connect(t.base, { auth: { qr: tok, orderId: placed.public_id }, transports: ["websocket"] });
  await waitFor(guest, "connect");

  const newOrder = waitFor(sockA, "order:new");
  await t.api("POST", `/api/m/${tok}/orders/${placed.public_id}/mock-pay`);
  const evt = await newOrder;
  assert.equal(evt.table_label, "T1"); assert.equal(evt.payment_status, "paid"); assert.equal(evt.items[0].name, "Cold Coffee");

  const guestHears = waitFor(guest, "order:updated");
  const adminHears = waitFor(sockA, "order:updated");
  await t.api("PATCH", `/api/admin/orders/${evt.id}/status`, { ...bearer(ownerA), body: { status: "preparing" } });
  const g = await guestHears;
  assert.deepEqual(Object.keys(g).sort(), ["payment_status", "public_id", "status"]); // guest gets no private details
  assert.equal(g.status, "preparing");
  assert.equal((await adminHears).status, "preparing");
  assert.equal(leaked, false, "Cafe B must not hear Cafe A's order");
  sockA.close(); sockB.close(); guest.close();
});

test("live connections without valid credentials are refused", async () => {
  const bad = (auth) => new Promise((res) => { const s = connect(t.base, { auth, transports: ["websocket"], reconnection: false }); s.on("connect_error", (e) => { s.close(); res(e.message); }); s.on("connect", () => { s.close(); res("connected"); }); });
  assert.equal(await bad({}), "unauthorized");
  assert.equal(await bad({ token: "garbage" }), "unauthorized");
  assert.equal(await bad({ qr: B.tables[0].qr_token, orderId: "nope" }), "unauthorized");
  const o = (await t.pool.query("select public_id from orders limit 1")).rows[0].public_id;
  assert.equal(await bad({ qr: B.tables[1].qr_token, orderId: o }), "unauthorized"); // someone else's order
});

test("health and readiness endpoints", async () => {
  assert.equal((await t.api("GET", "/health")).status, 200);
  assert.equal((await t.api("GET", "/ready")).status, 200);
});
