// Guest API. A guest has no login: the secret QR token on the table identifies the cafe and the table.
import { Router } from "express";
import { config } from "../config.js";
import { query, tx } from "../db.js";
import { rateLimit } from "../ratelimit.js";
import { HttpError, token, isInt, cleanText, gst } from "../util.js";
import { guestView, itemsOf, markPaid } from "../services/orders.js";

const router = Router();
const orderLimit = rateLimit({ windowMs: 60_000, max: 30, key: (req) => `${req.ip}|${req.params.token}` });

async function tableByToken(t) {
  if (typeof t !== "string" || t.length < 20 || t.length > 64) throw new HttpError(404, "This QR code is not valid");
  const { rows } = await query(
    `select t.id as table_id, t.label, c.id as cafe_id, c.name, c.gstin, c.gst_rate_bp,
            b.tagline, b.welcome_message, b.logo_url, b.primary_color, b.accent_color, b.layout
     from dining_tables t join cafes c on c.id = t.cafe_id join cafe_branding b on b.cafe_id = c.id
     where t.qr_token = $1 and t.active and c.active`, [t]);
  if (!rows[0]) throw new HttpError(404, "This QR code is not valid");
  return rows[0];
}

router.get("/m/:token/menu", async (req, res) => {
  const t = await tableByToken(req.params.token);
  const { rows } = await query(
    `select c.id as cat_id, c.name as cat_name, i.id, i.name, i.description, i.price_paise, i.is_veg, i.available
     from categories c join menu_items i on i.cafe_id = c.cafe_id and i.category_id = c.id
     where c.cafe_id = $1 order by c.sort, c.id, i.sort, i.id`, [t.cafe_id]);
  const cats = [];
  for (const r of rows) {
    let cat = cats.find((x) => x.id === r.cat_id);
    if (!cat) { cat = { id: r.cat_id, name: r.cat_name, items: [] }; cats.push(cat); }
    cat.items.push({ id: r.id, name: r.name, description: r.description, price_paise: r.price_paise, is_veg: r.is_veg, available: r.available });
  }
  res.json({
    cafe: { name: t.name, tagline: t.tagline, welcome_message: t.welcome_message, logo_url: t.logo_url,
            primary_color: t.primary_color, accent_color: t.accent_color, layout: t.layout, gst_rate_bp: t.gst_rate_bp },
    table: { label: t.label }, categories: cats,
    payments: config.allowMockPay ? "mock" : "none", // Step 6 adds the real gateway mode
  });
});

router.post("/m/:token/orders", orderLimit, async (req, res) => {
  const t = await tableByToken(req.params.token);
  const lines = req.body?.items;
  if (!Array.isArray(lines) || lines.length < 1 || lines.length > 30) throw new HttpError(400, "Add between 1 and 30 items");
  for (const l of lines) {
    if (!isInt(l?.menu_item_id, 1, 2147483647) || !isInt(l?.qty, 1, 20)) throw new HttpError(400, "Each item needs a menu_item_id and a quantity from 1 to 20");
  }
  const ids = lines.map((l) => l.menu_item_id);
  if (new Set(ids).size !== ids.length) throw new HttpError(400, "Each item can appear only once");

  // Prices come from OUR database. Whatever price the phone sends is ignored.
  const { rows: menu } = await query("select id, name, price_paise, available from menu_items where cafe_id = $1 and id = any($2::int[])", [t.cafe_id, ids]);
  if (menu.length !== ids.length) throw new HttpError(400, "Some items are not on this cafe's menu");
  const soldOut = menu.filter((m) => !m.available).map((m) => m.name);
  if (soldOut.length) throw new HttpError(400, `Sorry, sold out: ${soldOut.join(", ")}`);

  const pending = (await query(
    "select count(*)::int n from orders where table_id = $1 and payment_status = 'pending' and created_at > now() - interval '10 minutes'", [t.table_id])).rows[0].n;
  if (pending >= 5) throw new HttpError(429, "Too many unpaid orders from this table. Please pay or wait a few minutes.");

  const byId = new Map(menu.map((m) => [m.id, m]));
  const subtotal = lines.reduce((s, l) => s + byId.get(l.menu_item_id).price_paise * l.qty, 0);
  const { cgst, sgst, total } = gst(subtotal, t.gst_rate_bp);
  const publicId = token(12);

  const orderId = await tx(async (c) => {
    const o = (await c.query(
      `insert into orders(cafe_id, table_id, public_id, note, subtotal_paise, cgst_paise, sgst_paise, total_paise, gst_rate_bp)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9) returning id`,
      [t.cafe_id, t.table_id, publicId, cleanText(req.body.note, 200), subtotal, cgst, sgst, total, t.gst_rate_bp])).rows[0];
    for (const l of lines) {
      const m = byId.get(l.menu_item_id);
      await c.query("insert into order_items(order_id, cafe_id, menu_item_id, name, price_paise, qty) values ($1,$2,$3,$4,$5,$6)", [o.id, t.cafe_id, m.id, m.name, m.price_paise, l.qty]);
    }
    return o.id;
  });
  const o = (await query("select * from orders where id = $1", [orderId])).rows[0];
  res.status(201).json({ order: guestView(o, await itemsOf(orderId), t) });
});

async function guestOrder(req) {
  const t = await tableByToken(req.params.token);
  const { rows } = await query("select * from orders where public_id = $1 and cafe_id = $2 and table_id = $3", [req.params.publicId, t.cafe_id, t.table_id]);
  if (!rows[0]) throw new HttpError(404, "Order not found");
  return { t, o: rows[0] };
}

router.get("/m/:token/orders/:publicId", async (req, res) => {
  const { t, o } = await guestOrder(req);
  res.json({ order: guestView(o, await itemsOf(o.id), t) });
});

// Development stand-in for the payment gateway. Disabled in production. Step 6 replaces it with the real gateway.
router.post("/m/:token/orders/:publicId/mock-pay", async (req, res) => {
  if (!config.allowMockPay) throw new HttpError(404, "Not found");
  const { t, o } = await guestOrder(req);
  await markPaid(o.public_id);
  const fresh = (await query("select * from orders where id = $1", [o.id])).rows[0];
  res.json({ order: guestView(fresh, await itemsOf(o.id), t) });
});

export default router;
