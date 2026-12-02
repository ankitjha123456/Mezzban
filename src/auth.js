import jwt from "jsonwebtoken";
import bcrypt from "bcryptjs";
import { config } from "./config.js";
import { query } from "./db.js";
import { HttpError, safeEqual } from "./util.js";

export const hashPassword = (p) => bcrypt.hash(p, config.bcryptRounds);
export const checkPassword = (p, hash) => bcrypt.compare(p, hash);
export const signToken = (u) =>
  jwt.sign({ uid: u.id, cafe_id: u.cafe_id, role: u.role }, config.jwtSecret, { expiresIn: config.jwtExpires });
export const verifyToken = (t) => jwt.verify(t, config.jwtSecret);

// Checks the signed token AND the database, so deleted users, deactivated cafes, role changes and
// password changes all take effect immediately. The cafe comes ONLY from here, never from the request.
export async function authenticate(token) {
  let claims;
  try { claims = verifyToken(token); } catch { throw new HttpError(401, "Session expired, please log in again"); }
  const { rows } = await query(
    `select u.id, u.cafe_id, u.role, u.password_changed_at, c.active
     from admin_users u join cafes c on c.id = u.cafe_id where u.id = $1 and u.cafe_id = $2`, [claims.uid, claims.cafe_id]);
  const u = rows[0];
  if (!u) throw new HttpError(401, "This account no longer exists");
  if (!u.active) throw new HttpError(403, "This cafe is not active");
  if (u.password_changed_at && claims.iat < Math.floor(u.password_changed_at.getTime() / 1000)) {
    throw new HttpError(401, "Password was changed, please log in again");
  }
  return { uid: u.id, cafe_id: u.cafe_id, role: u.role };
}

export async function requireAdmin(req, res, next) {
  const h = req.headers.authorization || "";
  if (!h.startsWith("Bearer ")) throw new HttpError(401, "Login required");
  req.admin = await authenticate(h.slice(7));
  next();
}
export const requireOwner = (req, res, next) => {
  if (req.admin.role !== "owner") throw new HttpError(403, "Only the owner can do this");
  next();
};

export function requirePlatform(req, res, next) {
  const key = req.headers["x-platform-key"];
  if (!key || !safeEqual(key, config.platformKey)) throw new HttpError(401, "Platform key required");
  next();
}

const attempts = new Map();
setInterval(() => { const now = Date.now(); for (const [k, v] of attempts) if (v.reset < now) attempts.delete(k); }, 60_000).unref();
export function loginLimiter(ip, email) {
  const k = `${ip}|${email}`;
  const now = Date.now();
  const a = attempts.get(k);
  if (!a || a.reset < now) { attempts.set(k, { n: 1, reset: now + 15 * 60 * 1000 }); return; }
  a.n += 1;
  if (a.n > 8) throw new HttpError(429, "Too many login attempts. Try again in 15 minutes.");
}
export const clearLoginAttempts = (ip, email) => attempts.delete(`${ip}|${email}`);
