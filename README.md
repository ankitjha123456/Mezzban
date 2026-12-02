# Cafe QR Ordering Server

Multi-cafe backend: guests scan a table QR, order, pay by UPI and receive a GST bill; the cafe's counter screen
shows paid orders live and moves them Preparing, Ready, Served. One app and one database serve every cafe.

## How cafes stay separate
* Every business table has `cafe_id`; composite foreign keys (`cafe_id`, `id`) stop one cafe's rows pointing at another's.
* Cafe staff: the cafe comes only from the verified login (database-checked on every request).
* Guests: the cafe and table come only from the secret QR token. Rotate a leaked QR in one call.
* Prices and GST are always computed on the server. Only PAID orders reach the kitchen.

## Requirements
Node.js 20+ and PostgreSQL 14+ (or Docker).

## Run locally
1. Create the databases (SQL Shell / psql):
   `CREATE USER tt WITH PASSWORD 'tt' CREATEDB; CREATE DATABASE tabletap OWNER tt; CREATE DATABASE tabletap_test OWNER tt;`
2. `npm install`  then copy `.env.example` to `.env` (set `PLATFORM_KEY`, and `ALLOW_MOCK_PAY=1` if you want to try paying without a gateway)
3. `npm test`  (needs the `tabletap_test` database)
4. `npm start`  (applies database migrations automatically)
5. Open `requests.http` with the VS Code extension "REST Client" and click through the requests.

## Deploy (one small server)
1. Point your domain at the server. Install Docker and Nginx.
2. Copy the project to `/opt/cafe-app`, copy `.env.example` to `.env`, set `NODE_ENV`-independent values: `DB_PASSWORD`, `JWT_SECRET`, `PLATFORM_KEY`, `PUBLIC_BASE_URL=https://your-domain`.
3. `docker compose up -d --build`
4. Install `deploy/nginx.conf.example` as your Nginx site, run certbot for HTTPS.
5. Schedule `deploy/backup.sh`, copy backups offsite, and test a restore once.
6. Production safety: the server refuses to start without strong secrets, and the mock payment endpoint cannot be enabled.

## API summary
Platform (header `x-platform-key`): `POST /api/platform/cafes`, `GET /api/platform/cafes`, `PATCH /api/platform/cafes/:id/active`
Guest: `GET /api/m/:qr/menu`, `POST /api/m/:qr/orders`, `GET /api/m/:qr/orders/:publicId`
Cafe login: `POST /api/admin/login`, `GET /api/admin/me`, `POST /api/admin/password`
Orders (owner + staff): `GET /api/admin/orders?scope=active|served`, `GET /api/admin/stats`, `PATCH /api/admin/orders/:id/status`
Bills: `GET /api/admin/invoices?from=&to=`, `GET /api/admin/invoices.csv`
Menu: `GET /api/admin/menu`, `POST /api/admin/categories`, `POST /api/admin/menu-items`, `PATCH /api/admin/menu-items/:id` (staff: only `available`)
Owner only: `PATCH /api/admin/cafe`, `GET|PUT /api/admin/branding`, `GET|POST|PATCH /api/admin/tables`, `POST /api/admin/tables/:id/rotate-token`, `GET|POST|DELETE /api/admin/staff`
Live updates (Socket.io): dashboard `auth: { token }` receives `order:new` and `order:updated`; guest `auth: { qr, orderId }` receives `order:updated` for that order only.
Health: `GET /health` (alive), `GET /ready` (database reachable).

## Build status
1. Database with cross-cafe protection, versioned migrations  (done)
2. Add-a-cafe and owner login                                 (done)
3. Guest menu, orders and GST bill                             (done)
4. Cafe dashboard API, live updates, staff, branding, deploy   (done)
5. Guest and counter-screen web pages (per-cafe branding)      (next)
6. UPI payment gateway (replaces the development mock payment) (after 5)
