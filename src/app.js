import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import express from "express";
import helmet from "helmet";
import { query } from "./db.js";
import { HttpError } from "./util.js";
import { log } from "./logger.js";
import { config } from "./config.js";
import platform from "./routes/platform.js";
import admin from "./routes/admin.js";
import publicRoutes from "./routes/public.js";

const PUBLIC_DIR = fileURLToPath(new URL("../public/", import.meta.url));
// QR tokens are secrets, so they never reach the logs.
const redact = (url) => url.split("?")[0].replace(/\/m\/[^/]+/, "/m/[redacted]");

export function createApp() {
  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", 1); // we sit behind Nginx in production
  app.use(helmet({
    contentSecurityPolicy: {
      directives: {
        ...helmet.contentSecurityPolicy.getDefaultDirectives(),
        // Scripts only from our own server (no inline scripts). Logos may come from any https address.
        "img-src": ["'self'", "data:", "https:"],
        "connect-src": ["'self'", "ws:", "wss:"],
        "upgrade-insecure-requests": config.prod ? [] : null, // would break plain http on a local PC
      },
    },
  }));
  app.use((req, res, next) => {
    req.id = crypto.randomUUID();
    res.setHeader("x-request-id", req.id);
    const start = process.hrtime.bigint();
    res.on("finish", () => log.info("request", {
      id: req.id, method: req.method, path: redact(req.originalUrl), status: res.statusCode, reason: res.locals.reason,
      ms: Math.round(Number(process.hrtime.bigint() - start) / 1e6), ip: req.ip,
    }));
    next();
  });
  app.use(express.json({ limit: "50kb" }));

  app.get("/health", (req, res) => res.json({ ok: true }));                                   // is the process alive
  app.get("/ready", async (req, res) => { await query("select 1"); res.json({ ok: true }); }); // can it reach the database

  // The two web pages. Both are plain files with no secrets inside; the QR token in the address is read by the page itself.
  const page = (file) => (req, res) => { res.set({ "Cache-Control": "no-cache", "X-Robots-Tag": "noindex" }); res.sendFile(PUBLIC_DIR + file); };
  app.get("/m/:token", page("guest.html"));
  app.get("/admin", page("admin.html"));
  app.use("/assets", express.static(PUBLIC_DIR + "assets", { maxAge: config.prod ? "1h" : 0 }));

  app.use("/api/platform", platform);
  app.use("/api/admin", admin);
  app.use("/api", publicRoutes);

  app.use((req, res) => res.status(404).json({ error: "Not found" }));
  app.use((err, req, res, next) => {
    if (err instanceof HttpError) { res.locals.reason = err.message; return res.status(err.status).json({ error: err.message }); }
    if (err.type === "entity.parse.failed") return res.status(400).json({ error: "Invalid JSON" });
    if (err.type === "entity.too.large") return res.status(413).json({ error: "Request too large" });
    if (err.code === "23505") return res.status(409).json({ error: "That already exists" });
    if (err.code === "23514") return res.status(400).json({ error: "A value is not allowed" });
    if (err.code === "23503") return res.status(400).json({ error: "That refers to something that does not exist" });
    log.error("unhandled error", { id: req.id, error: String(err.stack || err) });
    res.status(500).json({ error: "Something went wrong", request_id: req.id });
  });
  return app;
}