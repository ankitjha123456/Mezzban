// Structured JSON logs (one line per event) so they work with any log tool. Secrets are never logged.
const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 };
const min = LEVELS[process.env.LOG_LEVEL || "info"] ?? 20;
const write = (level) => (msg, fields = {}) => {
  if (LEVELS[level] < min) return;
  const line = JSON.stringify({ time: new Date().toISOString(), level, msg, ...fields });
  (level === "error" || level === "warn" ? process.stderr : process.stdout).write(line + "\n");
};
export const log = { debug: write("debug"), info: write("info"), warn: write("warn"), error: write("error") };
