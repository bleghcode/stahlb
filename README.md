# StahLB (Hotel List Board)

Booking confirmation board for the hotel team. Single-page app (`public/index.html`) plus a small API
(`functions/api/[[path]].js`) on Cloudflare Pages Functions, with **D1** (data, users) and **R2** (proof images).
Own login: username + password, accounts are made by an admin inside the app.

```
public/index.html            the app (works offline in one browser if opened as a file)
functions/api/[[path]].js    API: bookings, images, login, users
schema.sql                   D1 tables (new database)
schema-upgrade-0.7.sql       adds bookings.chain (only for databases made before v0.7)
schema-upgrade-0.8.sql       adds users + sessions (only for databases made before v0.8)
wrangler.example.toml        optional, for command-line deploys
```

## Deploy (Cloudflare dashboard + GitHub)

1. **D1**: create database `list-board`, open Console, paste `schema.sql` (or the upgrade files), Execute.
2. **R2**: create a private bucket `list-board-proofs`.
3. **Pages**: Workers & Pages > Create > Pages > Connect to Git. Framework None, build command empty,
   build output directory `public`.
4. **Bindings** (Settings > Bindings): D1 `DB` -> `list-board`; R2 `IMAGES` -> `list-board-proofs`.
5. **Secret** (Settings > Variables and secrets > Add, type Secret): `SETUP_KEY` = a long phrase only you know.
6. Deploy again (Retry deployment).

## First login

Open the site. With no users yet it shows "First-time setup": enter `SETUP_KEY`, your name, username and password
(a PIN of 6-12 digits or a password of 10+ characters). You become the admin. Then click your name (top right) > Users > add the shared team account
(role User). Give the team its username and password. After setup the setup form refuses to run again.

## Move existing data

Old app > Export backup. New site > Import... and pick the file (Hotel Status Report backups work too).

## Security notes

- Passwords are salted and hashed with PBKDF2-SHA256 (40,000 rounds by default, see below); sessions are random
  tokens stored as hashes in D1, 30 days, HttpOnly + SameSite=Strict cookies (Secure on https).
- A PIN (6-12 digits, not 123456 / 111111) is allowed instead of a password. It is easy to type on a phone but it is only
  as safe as the 5-tries lockout: if the database ever leaks, a PIN can be cracked quickly. Prefer 8+ digits.
- 5 wrong passwords lock that username for 10 minutes. Disabling a user or changing their password ends their sessions.
- Workers Free allows about 10 ms CPU per request, so the default hashing cost is modest. On a paid plan set the
  variable `PBKDF2_ITER` to 100000 (the maximum Cloudflare allows) and re-set passwords. Use long passwords.
- A shared team account means the app cannot tell team members apart. Give each person their own account if you need that.
- Anyone with the D1 Console can read the tables, so keep the Cloudflare login itself safe (2-step verification).
- `REQUIRE_ACCESS` and Cloudflare Access are no longer used; you can delete that variable.

## How it behaves

- Each save carries the booking's `version`; if a colleague saved first you get a clear message and the board reloads.
- The page checks one counter (`/api/rev`) every 20 s and reloads the list only when it changed.
- Deleting a booking also deletes its image in R2. Images are compressed in the browser (max 1600 px JPEG).
