import { migrate, pool } from "./db.js";
import { log } from "./logger.js";
const applied = await migrate();
log.info("migrations complete", { applied });
await pool.end();
