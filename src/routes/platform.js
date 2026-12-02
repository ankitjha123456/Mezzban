// Your own super-admin API (protected by PLATFORM_KEY). This is how YOU onboard a new cafe:
// one call creates the cafe, owner login, tables with secret QR tokens and a starter menu.
import { Router } from "express";
import { config } from "../config.js";
import { query, tx } from "../db.js";
import { hashPassword, requirePlatform } from "../auth.js";
import { HttpError, token, isInt, cleanText } from "../util.js";

const router = Router();
router.use(requirePlatform);

const SLUG = /^[a-z0-9-]{2,40}$/;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const GSTIN = /^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
const RATES = [0, 500, 1200, 1800];

router.post("/cafes", async (req, res) => {
  const b = req.body || {};
  const name = cleanText(b.name, 80);
  const slug = cleanText(b.slug, 40);
  const email = cleanText(b.owner_email, 120).toLowerCase();
  const gstin = b.gstin ? cleanText(b.gstin, 15).toUpperCase() : null;
  const rate = b.gst_rate_bp ?? 500;
  const tableCount = b.tables ?? 8;
  const menu = b.menu ?? [];

  if (name.length < 2) throw new HttpError(400, "Cafe name is required");
  if (!SLUG.test(slug)) throw new HttpError(400, "slug must be 2-40 characters: a-z, 0-9 and hyphen");
  if (!EMAIL.test(email)) throw new HttpError(400, "A valid owner_email is required");
  if (typeof b.owner_password !== "string" || b.owner_password.length < 8) throw new HttpError(400, "Owner password must be at least 8 characters");
  if (gstin && !GSTIN.test(gstin)) throw new HttpError(400, "GSTIN format is not valid");
  if (!RATES.includes(rate)) throw new HttpError(400, "gst_rate_bp must be one of 0, 500, 1200, 1800");
  if (!isInt(tableCount, 1, 100)) throw new HttpError(400, "tables must be a number from 1 to 100");
  if (!Array.isArray(menu) || menu.length > 30) throw new HttpError(400, "menu must be a list of up to 30 categories");
  const prefix = (b.invoice_prefix || slug.replace(/[^a-z0-9]/g, "").slice(0, 2)).toUpperCase();

  const passwordHash = await hashPassword(b.owner_password);
  const br = b.branding || {};

  const result = await tx(async (c) => {
    const cafe = (await c.query(
      "insert into cafes(slug, name, gstin, gst_rate_bp, invoice_prefix) values ($1,$2,$3,$4,$5) returning id, slug, name",
      [slug, name, gstin, rate, prefix])).rows[0];
    await c.query(
      `insert into cafe_branding(cafe_id, tagline, welcome_message, primary_color, accent_color, layout)
       values ($1, $2, $3, coalesce($4,'#1F3D36'), coalesce($5,'#B84F1C'), coalesce($6,'list'))`,
      [cafe.id, cleanText(br.tagline, 80), cleanText(br.welcome_message, 200), br.primary_color ?? null, br.accent_color ?? null, br.layout ?? null]);
    await c.query("insert into admin_users(cafe_id, email, password_hash, role) values ($1,$2,$3,'owner')", [cafe.id, email, passwordHash]);

    const tables = [];
    for (let i = 1; i <= tableCount; i++) {
      const t = (await c.query(
        "insert into dining_tables(cafe_id, label, qr_token) values ($1,$2,$3) returning label, qr_token",
        [cafe.id, `T${i}`, token()])).rows[0];
      tables.push({ label: t.label, qr_token: t.qr_token, url: `${config.publicBaseUrl}/m/${t.qr_token}` });
    }
    let itemCount = 0;
    for (const [ci, cat] of menu.entries()) {
      const catName = cleanText(cat?.category, 60);
      if (!catName) throw new HttpError(400, "Every menu category needs a name");
      const cid = (await c.query("insert into categories(cafe_id, name, sort) values ($1,$2,$3) returning id", [cafe.id, catName, ci])).rows[0].id;
      const items = Array.isArray(cat.items) ? cat.items : [];
      if (items.length > 100) throw new HttpError(400, "Too many items in one category");
      for (const [ii, it] of items.entries()) {
        const iname = cleanText(it?.name, 80);
        if (!iname || !isInt(it.price_paise, 100, 10000000)) throw new HttpError(400, `Menu item "${iname || "?"}" needs a name and price_paise (100 or more)`);
        await c.query(
          "insert into menu_items(cafe_id, category_id, name, description, price_paise, is_veg, sort) values ($1,$2,$3,$4,$5,$6,$7)",
          [cafe.id, cid, iname, cleanText(it.description, 200), it.price_paise, it.is_veg !== false, ii]);
        itemCount++;
      }
    }
    return { cafe, tables, itemCount };
  });

  res.status(201).json({ cafe: result.cafe, owner_email: email, tables: result.tables, menu_items_created: result.itemCount });
});

router.get("/cafes", async (req, res) => {
  const { rows } = await query(
    `select c.id, c.slug, c.name, c.active, c.gst_rate_bp, c.created_at,
            (select count(*)::int from dining_tables t where t.cafe_id = c.id) as tables,
            (select count(*)::int from orders o where o.cafe_id = c.id and o.payment_status = 'paid') as paid_orders
     from cafes c order by c.id`);
  res.json({ cafes: rows });
});

router.patch("/cafes/:id/active", async (req, res) => {
  if (typeof req.body?.active !== "boolean") throw new HttpError(400, "active must be true or false");
  const { rows } = await query("update cafes set active = $1 where id = $2 returning id, slug, active", [req.body.active, Number(req.params.id) || 0]);
  if (!rows[0]) throw new HttpError(404, "Cafe not found");
  res.json({ cafe: rows[0] });
});

export default router;
