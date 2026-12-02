const prod = process.env.NODE_ENV === "production";
function need(name, devDefault, minLength = 0) {
  const v = process.env[name];
  if (v) {
    if (prod && v.length < minLength) throw new Error(`${name} must be at least ${minLength} characters in production`);
    return v;
  }
  if (prod) throw new Error(`${name} must be set in production`);
  return devDefault;
}
export const config = {
  prod,
  port: Number(process.env.PORT) || 3000,
  databaseUrl: need("DATABASE_URL", "postgres://tt:tt@localhost:5432/tabletap"),
  jwtSecret: need("JWT_SECRET", "dev-secret-change-me", 32),
  bcryptRounds: Number(process.env.BCRYPT_ROUNDS) || 12,
  jwtExpires: process.env.JWT_EXPIRES || "7d",
  platformKey: need("PLATFORM_KEY", "dev-platform-key", 24),
  // Development stand-in for the payment gateway. Can never be switched on in production.
  allowMockPay: !prod && process.env.ALLOW_MOCK_PAY === "1",
  publicBaseUrl: process.env.PUBLIC_BASE_URL || "http://localhost:3000",
};
