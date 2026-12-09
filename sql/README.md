# SQL

Reference schema and seed data for every feature in The Social Circle app.

The live app currently uses an in-memory store (`src/lib/db.ts`) because the
serverless runtime has no writable filesystem. These files mirror that store
one-to-one so you can migrate to a real SQL backend (SQLite, Cloudflare D1,
Postgres) without reshaping the application code — the module boundary is
`src/lib/db.ts` only.

## Files

- `schema.sql` — `CREATE TABLE` + `CREATE INDEX` for every collection:
  `users`, `bookings`, `favorites`, `reviews`, `chat_messages`,
  `direct_messages`, `reports`, `activity`, `donations`, and the reference
  tables `venues` / `bar_locations`.
- `seed.sql` — initial rows: the two built-in admin accounts, the seven
  venues, and every bar-location slug. No sample members, bookings or
  reports are seeded — those appear as users use the app.

## Admin accounts

The two seeded admin accounts (`admin@socialcircle.al` and the owner's
address) have **no password in source control**. They sign in with the
`ADMIN_PASSWORD` secret (min 12 characters) plus a TOTP code from
`ADMIN_TOTP_SECRET`, both set as server environment secrets. With either
secret missing, admin sign-in is disabled.

Admin rights come from the `is_admin` column, never from the email address.

## Local use (SQLite)

```sh
sqlite3 social-circle.db < sql/schema.sql
sqlite3 social-circle.db < sql/seed.sql
```

## Cloudflare D1

```sh
wrangler d1 execute social-circle --file=sql/schema.sql
wrangler d1 execute social-circle --file=sql/seed.sql
```
