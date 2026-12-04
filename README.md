# Hotel List Board

Booking confirmation board for the hotel team. Single-page app (`public/index.html`) plus a small API
(`functions/api/[[path]].js`) on Cloudflare Pages Functions, with **D1** (data) and **R2** (proof images).

```
public/index.html            the app (works offline in one browser if opened as a file)
functions/api/[[path]].js    API: /api/bookings, /api/images, /api/rev, /api/me
schema.sql                   D1 tables
wrangler.example.toml        optional, for command-line deploys
```

## Deploy (Cloudflare dashboard + GitHub)

1. **D1**: Storage & databases → D1 SQLite Database → Create database `list-board`.
   Open it → Console → paste the contents of `schema.sql` → Execute.
2. **R2**: Storage & databases → R2 Object Storage → Create bucket `list-board-proofs` (keep it private).
3. **Pages**: Workers & Pages → Create → Pages → Connect to Git → pick this repository.
   Framework preset: None. Build command: empty. Build output directory: `public`.
4. **Bindings** (project → Settings → Bindings, then redeploy):
   - D1 database: variable name `DB` → database `list-board`
   - R2 bucket: variable name `IMAGES` → bucket `list-board-proofs`
   - Environment variable: `REQUIRE_ACCESS` = `1`
5. **Login (Cloudflare Access)**: Zero Trust → Access → Applications → Add → Self-hosted.
   Application domain = your Pages domain (and your custom domain if any).
   Policy: Allow → Emails → the team's addresses. For `*.pages.dev`, also enable the Access policy
   in the Pages project settings so the default address is protected too.
6. Open the site, sign in. The footer should say `Online · shared · your@email`.

Without step 5 anyone with the link could read the bookings; `REQUIRE_ACCESS=1` makes the API refuse
requests that did not pass through Access (so a missing policy fails closed).

## Move existing data

Open the old copy of the app → **Export backup**. Open the new site → **Import…** and choose the file.
Hotel Status Report backups are accepted too. Bookings are matched by id, so importing twice does not duplicate.

## How it behaves

- Every save is checked against the booking's `version`; if a colleague saved first you get a clear message
  and the board reloads (no silent overwrite).
- The page checks one counter (`/api/rev`) every 20 s while visible and reloads the list only when it changed.
- Deleting a booking also deletes its image in R2.
- Images are compressed in the browser (max 1600 px JPEG); the API accepts JPEG/PNG/WebP up to 5 MB.

## Local test

`npx wrangler pages dev public --d1 DB --r2 IMAGES` after `npx wrangler d1 execute DB --local --file schema.sql`
(needs a `wrangler.toml` with the bindings; copy `wrangler.example.toml`). Send the header
`Cf-Access-Authenticated-User-Email` or unset `REQUIRE_ACCESS`.

## Upgrading an existing database

v0.7.0 adds a `chain` column (links the hotels tried for one stay). If the D1 tables already exist, run
`schema-upgrade-0.7.sql` once in the D1 console, before deploying the new code. New databases get the column from `schema.sql`.
