# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project

Pádel ELO: a pairs-padel ELO league for a private group of friends. A static web app (GitHub Pages, installed on iPhone home screens) plus an Android APK that is just a full-screen WebView of the same site. There is **no server**: the app reads/writes JSON files in a separate **private** GitHub repo (`datos_liga_padel`, checked out next to this one at `../datos_liga_padel`) through the GitHub Contents API.

Code, comments, commit messages and all user-facing strings are in **Spanish**; keep it that way.

## Commands

```bash
npm install
npm test                                        # node --test tests/*.test.mjs (API rules, ELO/pairing, GitHub store)
node --test tests/elo.test.mjs                  # a single test file
node --test --test-name-pattern="equilibrado" tests/elo.test.mjs   # a single test by name

# Local build against the fake GitHub (no real secrets needed)
GROUP_PASSWORD=prueba-local-1234 DATA_TOKEN=local DATA_REPO=yo/datos \
  API_BASE=http://localhost:8899 SIN_CIFRAR=1 npm run build
npm run dev          # :8888 serves dist/ (unencrypted app at /sin-cifrar.html), :8899 fake GitHub API, :8897 fake-GitHub stats
FAKE_LATENCY_MS=300 FAKE_STALE_MS=2500 npm run dev   # simulate slow / stale-cached GitHub

npm run test:ui           # Playwright E2E (ui-sync.cjs + ui-fase1.cjs); needs the build above and a FRESH `npm run dev`
                          # (the fake GitHub keeps data in memory: restart it between runs). First time: npx playwright install chromium
```

- Node >= 20, ESM (`"type": "module"`). Dev dependencies: esbuild and Playwright. `tests/ui-fase1.cjs` regenerates `tests/fixtures-stats.json` with `fixtures-stats-gen.mjs` (an independent reference ELO implementation; keep it independent of `src/shared/elo.mjs`).
- On Windows, `npm run dev` leaves the Node child running if only npm is killed; run `node tools/dev-server.mjs` directly when backgrounding it.
- `npm run build` hard-fails if `GROUP_PASSWORD` < 12 chars, `DATA_TOKEN` is missing, or `DATA_REPO` is not `owner/repo`.

## Architecture

**Build pipeline (`tools/build.mjs`)** — the key thing to understand:
1. esbuild bundles `src/browser/entry.mjs` (which imports `src/server/*`) into an IIFE global `PadelBackend`. The build fails if the bundle contains `node:` or `require(` — code under `src/server` and `src/browser` must stay browser-safe.
2. The bundle + `window.PADEL_CFG` (owner, repo, **data token**, branch, api) are injected into `src/app.html` at the `<!--BACKEND-->` marker; `__CSP__` is replaced too.
3. The whole app is encrypted (AES-256-GCM, PBKDF2-SHA256, 600k iterations, fixed public salt) and embedded in `src/wrapper.html` (the group-password screen) via placeholders `__SALT__`, `__IV__`, `__ITER__`, `__DATA__`, `__CSP__`. Don't remove those placeholders; changing the salt forces every phone to re-enter the password.
4. `public/` is copied to `dist/`; `__VERSION__` in `sw.js` is replaced so caches roll over.

**"Server in the browser"** — `src/server/` is the former Netlify Functions backend, now run on the phone:
- `src/app.html` (single-file UI: views, stats, animations) calls `PadelBackend.request(method, "/api/...", body)` exactly as it used to call HTTP endpoints. `entry.mjs` routes to `data.mjs` (`/api/data`), `auth.mjs` (`/api/auth/`), `admin.mjs` (`/api/admin/`), building real `Request` objects and serializing all calls through a promise chain.
- Handlers get their store from `globalThis.__PADEL_STORE__` (`lib/kv.mjs` `db()`). In the app it's `githubStore` (`src/browser/github-store.mjs`); in tests it's `memoryStore` (`tools/memory-store.mjs`). Both implement the Netlify-Blobs-like subset: `getWithMetadata`, `get`, `setJSON(key, value, {onlyIfMatch|onlyIfNew}) → {modified}`, `delete`, `list`.
- All writes go through `mutate()` in `lib/kv.mjs`: read → `fn(current)` returns `{value, result}` → conditional write → retry (up to 8) on `modified: false`. In GitHub, etag = file SHA; a 409/422 on PUT becomes `modified: false`. Never write without a condition.
- Store keys map to files in the data repo: `estado-v2` → `estado-v2.json`, `usuarios`, `frases`, `auditoria/YYYY-MM`, `copias/…`, `intentos/…`. Every write is a commit there.
- `lib/state.mjs` is pure logic (no I/O): schema (`SCHEMA = 2`), migrations from v1, backup import/export, validation (`validId` rejects `__proto__`/`constructor`/`prototype`), and `applyOps(state, ops, actor)`. **There are no roles**: every active user can do everything (stored legacy `role` fields are ignored). The only rule is the match policy `propuesta` (a match is confirmed by someone other than its creator) vs `directo` (default); a legacy `admin` policy becomes `directo`. `POST /api/data` takes `{opId, ops}`; `opId` dedupes retries via `state.recentOps`.
- `lib/league.mjs`: loads `estado-v2`, migrating non-destructively from legacy `estado` (backed up to `copias/`). `lib/auth.mjs`: device-based identity — each phone holds a random 256-bit secret sent as `x-padel-device`; only its SHA-256 is stored in `usuarios.json`. Claiming an existing name from a new device needs approval from any active device of the group (auto-approved only if no active device exists at all). `/api/admin/*` is open to every user despite its name.
- `lib/audit.mjs` appends changes to `auditoria/YYYY-MM`.
- `src/shared/elo.mjs`: ELO formulas, `computeElo` and `pairing` (pure). Exported in the bundle as `PadelBackend.Elo` and used by `app.html`; tested in `tests/elo.test.mjs`. Change ELO/pairing logic there, not in the HTML.
- `lib/kv.mjs` `mutate()` retries with exponential backoff and, when exhausted, throws 409 with `{ retry: true }`; the client keeps that op queued (as with offline/5xx) instead of dropping it. Only other 4xx errors discard a queued op.

**Client sync** (`src/app.html`): polls every 15 s, slowing to 60 s / 2 min when `PadelBackend.rateInfo()` (from `x-ratelimit-remaining`) is low; all phones share ONE token's rate limit (GitHub reads use ETag/304 to save it); unsent changes are queued in `localStorage` (`padel-liga-pendientes`) and retried when back online. `github-store.mjs` also tracks "superseded" SHAs to ignore stale reads GitHub may serve right after a write.

**Sheets and the back button**: opening a sheet pushes a history entry (`sheetHist`) so Android's back button / browser back closes it; always close sheets via `sheet = null; renderSheet()` so that entry is popped.

**Security constraints to preserve**: no secrets or group phrases in this public repo; CSP `connect-src` only allows self + the API origin; `sw.js` must never cache GitHub/API requests (it only caches same-origin GETs).

## Deployment

- `.github/workflows/web.yml`: on push to `main` (ignoring `android/**`, `docs/**`, `*.md`) runs `npm test`, then `npm run build` with secrets `GROUP_PASSWORD`, `DATA_TOKEN` and `DATA_REPO` (defaults to `jorgemugo2013-dotcom/datos_liga_padel`), and deploys `dist/` to Pages.
- `.github/workflows/android.yml`: builds the signed APK (`gradle assembleRelease`, keystore from secrets) and publishes it to Releases. The APK rarely needs rebuilding since it just loads the web.
- `docs/INFORME-v2-netlify.md` is the historical report from the Netlify-era v2 (phases plan, migration notes).
