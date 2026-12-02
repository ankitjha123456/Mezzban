import http from "node:http";
import { createApp } from "./app.js";
import { config } from "./config.js";
import { migrate, pool } from "./db.js";
import { attachRealtime } from "./realtime.js";
import { log } from "./logger.js";

const applied = await migrate();
if (applied.length) log.info("migrations applied", { applied });

const server = http.createServer(createApp());
const io = attachRealtime(server);
server.listen(config.port, () => log.info("server started", { port: config.port, env: config.prod ? "production" : "development" }));

let closing = false;
async function shutdown(signal) {
  if (closing) return;
  closing = true;
  log.info("shutting down", { signal });
  setTimeout(() => process.exit(1), 10_000).unref();
  await new Promise((r) => io.close(() => r())); // also stops accepting HTTP connections
  await pool.end();
  process.exit(0);
}
process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
process.on("unhandledRejection", (e) => { log.error("unhandled rejection", { error: String(e?.stack || e) }); process.exit(1); });
