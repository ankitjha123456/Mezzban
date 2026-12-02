process.env.DATABASE_URL = "postgres://tt:tt@localhost:5432/tabletap_test";
process.env.ALLOW_MOCK_PAY = "1";
process.env.PLATFORM_KEY = "test-platform-key-0123456789";
process.env.JWT_SECRET = "test-jwt-secret-0123456789-0123456789";
process.env.BCRYPT_ROUNDS = "4";
process.env.LOG_LEVEL = "error";

const { createApp } = await import("../src/app.js");
const { pool, migrate } = await import("../src/db.js");
const { attachRealtime } = await import("../src/realtime.js");
const http = await import("node:http");

export const KEY = "test-platform-key-0123456789";
export async function start() {
  await migrate();
  await pool.query("truncate cafes restart identity cascade");
  const server = http.createServer(createApp());
  const io = attachRealtime(server);
  await new Promise((r) => server.listen(0, r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const api = async (method, path, { body, token, key, raw } = {}) => {
    const headers = { "content-type": "application/json" };
    if (token) headers.authorization = `Bearer ${token}`;
    if (key) headers["x-platform-key"] = key;
    const r = await fetch(base + path, { method, headers, body: body ? JSON.stringify(body) : undefined });
    if (raw) return { status: r.status, text: await r.text(), headers: r.headers };
    return { status: r.status, body: await r.json().catch(() => null) };
  };
  const close = async () => { await new Promise((r) => io.close(() => r())); await pool.end(); };
  return { api, base, close, pool, server, io };
}
export const cafeBody = (over = {}) => ({
  name: "Cafe Alpha", slug: "cafe-alpha", owner_email: "owner@alpha.test", owner_password: "supersecret1",
  gstin: "07AABCU9603R1ZX", tables: 3,
  menu: [{ category: "Coffee", items: [{ name: "Cappuccino", price_paise: 18000 }, { name: "Cold Coffee", price_paise: 20000 }] },
         { category: "Snacks", items: [{ name: "Chicken Burger", price_paise: 24000, is_veg: false }] }],
  ...over,
});
