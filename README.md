# Welcome to your Lovable project

This project was built with [Lovable](https://lovable.dev).

## Build with Lovable

Open your project in the [Lovable editor](https://lovable.dev) and keep building.

- **Ship faster**: describe what you want to build and Lovable handles the code.
- **Stay in sync**: connect the project to GitHub and every change made in Lovable is committed straight to your repository.
- **Full ownership**: this code is yours. Push to your repository and your changes sync back into Lovable, ready for your next prompt.

## Development

Prefer working locally? You need Node.js and npm — [install with nvm](https://github.com/nvm-sh/nvm#installing-and-updating).

```sh
git clone <this-repository-url>
cd <repository-name>
npm i
npm run dev
```

## Built with

- TanStack Start
- TypeScript
- React
- Tailwind CSS

## Data (Supabase)

All app data (accounts, venues, bookings, chat, messages, reports, donations)
lives in Supabase. The schema, Row Level Security policies and RPC functions are
in `supabase/migrations/`. The browser talks to Supabase directly with the
public publishable key (`public/config.js`); RLS is the access control.

### Admins

Grant admin rights in the Supabase SQL editor:

```sql
update auth.users
set raw_app_meta_data = raw_app_meta_data || '{"role":"admin"}'
where email = 'admin@example.com';
```

On the first admin login at `/admin.html` the admin must set up TOTP two-factor
authentication (scan the QR code with an authenticator app and enter the
6-digit code). Admin features only work in a 2FA-verified session.
