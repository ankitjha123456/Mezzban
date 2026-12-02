import crypto from "node:crypto";

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
export const token = (bytes = 18) => crypto.randomBytes(bytes).toString("base64url");

// All money is integer paise. GST is split equally into CGST and SGST.
export function gst(subtotalPaise, rateBp) {
  const half = Math.round((subtotalPaise * rateBp) / 20000);
  return { cgst: half, sgst: half, total: subtotalPaise + half * 2 };
}

// Indian financial year (April to March) in IST, e.g. "2026-27".
export function financialYear(date = new Date()) {
  const ist = new Date(date.getTime() + 5.5 * 3600 * 1000);
  const y = ist.getUTCFullYear();
  const start = ist.getUTCMonth() >= 3 ? y : y - 1;
  return `${start}-${String((start + 1) % 100).padStart(2, "0")}`;
}

export function safeEqual(a, b) {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}
export const isInt = (v, min, max) => Number.isInteger(v) && v >= min && v <= max;
export const cleanText = (v, max) => (typeof v === "string" ? v.trim().slice(0, max) : "");
