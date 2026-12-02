import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { start, KEY, cafeBody } from "./helpers.js";

let t, A, B; // A = Cafe Alpha (5% GST), B = Cafe Beta (12% GST)
const menuIds = {};
const order = (tok, items, extra = {}) => t.api("POST", `/api/m/${tok}/orders`, { body: { items, ...extra } });
const pay = (tok, id) => t.api("POST", `/api/m/${tok}/orders/${id}/mock-pay`);

before(async () => {
  t = await start();
  A = (await t.api("POST", "/api/platform/cafes", { body: cafeBody({ branding: { tagline: "Fresh and fast", primary_color: "#0A5C4A", layout: "grid" } }), key: KEY })).body;
  B = (await t.api("POST", "/api/platform/cafes", { body: cafeBody({ name: "Cafe Beta", slug: "cafe-beta", invoice_prefix: "bt", owner_email: "owner@beta.test", gst_rate_bp: 1200 }), key: KEY })).body;
  for (const [k, slug] of [["A", "cafe-alpha"], ["B", "cafe-beta"]]) {
    const r = await t.pool.query("select i.id, i.name from menu_items i join cafes c on c.id = i.cafe_id where c.slug = $1", [slug]);
    menuIds[k] = Object.fromEntries(r.rows.map((x) => [x.name, x.id]));
  }
});
after(async () => { await t.close(); });

test("menu loads from the table QR with that cafe's branding", async () => {
  const r = await t.api("GET", `/api/m/${A.tables[0].qr_token}/menu`);
  assert.equal(r.status, 200);
  assert.equal(r.body.cafe.name, "Cafe Alpha");
  assert.equal(r.body.cafe.tagline, "Fresh and fast");
  assert.equal(r.body.cafe.primary_color, "#0A5C4A");
  assert.equal(r.body.cafe.layout, "grid");
  assert.equal(r.body.table.label, "T1");
  assert.deepEqual(r.body.categories.map((c) => c.name), ["Coffee", "Snacks"]);
  assert.equal(r.body.categories[0].items[0].price_paise, 18000);
  assert.equal(r.body.categories[1].items[0].is_veg, false);
});

test("unknown, short or inactive QR tokens give 404", async () => {
  assert.equal((await t.api("GET", "/api/m/short/menu")).status, 404);
  assert.equal((await t.api("GET", "/api/m/" + "x".repeat(24) + "/menu")).status, 404);
});

test("price and GST are calculated on the server and the phone's price is ignored", async () => {
  const r = await order(A.tables[0].qr_token, [
    { menu_item_id: menuIds.A.Cappuccino, qty: 2, price_paise: 1 },
    { menu_item_id: menuIds.A["Cold Coffee"], qty: 1, price_paise: 1 }]);
  assert.equal(r.status, 201);
  const o = r.body.order;
  assert.equal(o.subtotal_paise, 56000);         // 2 x 180 + 200 = 560 rupees
  assert.equal(o.cgst_paise, 1400);              // 2.5%
  assert.equal(o.sgst_paise, 1400);
  assert.equal(o.total_paise, 58800);
  assert.equal(o.payment_status, "pending");
  assert.equal(o.bill, undefined);               // no bill before payment
});

test("each cafe uses its own GST rate", async () => {
  const r = await order(B.tables[0].qr_token, [{ menu_item_id: menuIds.B.Cappuccino, qty: 2 }, { menu_item_id: menuIds.B["Cold Coffee"], qty: 1 }]);
  assert.equal(r.body.order.cgst_paise, 3360);   // 6%
  assert.equal(r.body.order.total_paise, 62720);
});

test("bad orders are refused", async () => {
  const tok = A.tables[1].qr_token, id = menuIds.A.Cappuccino;
  for (const items of [[], [{ menu_item_id: id, qty: 0 }], [{ menu_item_id: id, qty: 21 }], [{ menu_item_id: id, qty: 1.5 }],
    [{ menu_item_id: "1; drop table", qty: 1 }], [{ menu_item_id: id, qty: 1 }, { menu_item_id: id, qty: 1 }]]) {
    assert.equal((await order(tok, items)).status, 400, JSON.stringify(items));
  }
  assert.equal((await t.api("POST", `/api/m/${tok}/orders`, { body: {} })).status, 400);
});

test("an item from another cafe cannot be ordered", async () => {
  const r = await order(B.tables[1].qr_token, [{ menu_item_id: menuIds.A.Cappuccino, qty: 1 }]);
  assert.equal(r.status, 400);
});

test("sold-out items are refused with a clear message", async () => {
  await t.pool.query("update menu_items set available = false where id = $1", [menuIds.A["Chicken Burger"]]);
  const r = await order(A.tables[1].qr_token, [{ menu_item_id: menuIds.A["Chicken Burger"], qty: 1 }]);
  assert.equal(r.status, 400); assert.match(r.body.error, /sold out.*Chicken Burger/i);
  const menu = await t.api("GET", `/api/m/${A.tables[1].qr_token}/menu`);
  assert.equal(menu.body.categories[1].items[0].available, false);
});

test("a guest can read only their own table's order", async () => {
  const mine = (await order(A.tables[1].qr_token, [{ menu_item_id: menuIds.A.Cappuccino, qty: 1 }])).body.order;
  assert.equal((await t.api("GET", `/api/m/${A.tables[1].qr_token}/orders/${mine.public_id}`)).status, 200);
  assert.equal((await t.api("GET", `/api/m/${A.tables[2].qr_token}/orders/${mine.public_id}`)).status, 404); // other table, same cafe
  assert.equal((await t.api("GET", `/api/m/${B.tables[1].qr_token}/orders/${mine.public_id}`)).status, 404); // other cafe
});

test("payment gives a numbered GST bill, numbers run per cafe, and paying twice changes nothing", async () => {
  const tok = A.tables[0].qr_token;
  const o1 = (await order(tok, [{ menu_item_id: menuIds.A.Cappuccino, qty: 1 }])).body.order;
  const o2 = (await order(tok, [{ menu_item_id: menuIds.A["Cold Coffee"], qty: 1 }])).body.order;
  const [p1a, p1b] = await Promise.all([pay(tok, o1.public_id), pay(tok, o1.public_id)]); // simultaneous duplicate
  assert.equal(p1a.body.order.bill.invoice_no, p1b.body.order.bill.invoice_no);
  const p2 = await pay(tok, o2.public_id);
  const n1 = Number(p1a.body.order.bill.invoice_no.split("/")[2]);
  const n2 = Number(p2.body.order.bill.invoice_no.split("/")[2]);
  assert.equal(n2, n1 + 1);                      // no gaps and no duplicates
  assert.match(p1a.body.order.bill.invoice_no, /^CA\/\d{4}-\d{2}\/\d{4}$/);
  assert.equal(p1a.body.order.bill.gstin, "07AABCU9603R1ZX");
  assert.equal(p1a.body.order.payment_status, "paid");
  const again = await pay(tok, o1.public_id);
  assert.equal(again.body.order.bill.invoice_no, p1a.body.order.bill.invoice_no);
  // Cafe Beta has its own counter, starting from 1 with its own prefix
  const ob = (await order(B.tables[0].qr_token, [{ menu_item_id: menuIds.B.Cappuccino, qty: 1 }])).body.order;
  const pb = await pay(B.tables[0].qr_token, ob.public_id);
  assert.match(pb.body.order.bill.invoice_no, /^BT\/\d{4}-\d{2}\/0001$/);
});

test("a table cannot flood the cafe with unpaid orders", async () => {
  const tok = A.tables[2].qr_token, id = menuIds.A.Cappuccino;
  for (let i = 0; i < 5; i++) assert.equal((await order(tok, [{ menu_item_id: id, qty: 1 }])).status, 201);
  assert.equal((await order(tok, [{ menu_item_id: id, qty: 1 }])).status, 429);
});

test("a cancelled order cannot be paid, and unknown orders give 404", async () => {
  const tok = B.tables[2].qr_token;
  const o = (await order(tok, [{ menu_item_id: menuIds.B.Cappuccino, qty: 1 }])).body.order;
  await t.pool.query("update orders set status = 'cancelled' where public_id = $1", [o.public_id]);
  assert.equal((await pay(tok, o.public_id)).status, 409);
  assert.equal((await pay(tok, "doesnotexist")).status, 404);
});

test("switching a cafe off stops its QR codes working", async () => {
  const id = (await t.api("GET", "/api/platform/cafes", { key: KEY })).body.cafes.find((c) => c.slug === "cafe-beta").id;
  await t.api("PATCH", `/api/platform/cafes/${id}/active`, { body: { active: false }, key: KEY });
  assert.equal((await t.api("GET", `/api/m/${B.tables[0].qr_token}/menu`)).status, 404);
});
