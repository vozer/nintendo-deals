# Nintendo Deals — AI Agent Context

**This is a public repository. Never commit secrets, tokens, passwords, or `.env*` files.**

## Overview

Nintendo Deals is a personal, single-user tracker for discounted Nintendo Switch games in the Spanish eShop (EUR prices). It supports hiding, watching, bookmarking, search, sorting, IGDB and Steam ratings, editorial picks, and Telegram alerts. A password gate protects the website.

## Tech Stack

| Component | Technology |
|-----------|-----------|
| Framework | Next.js 16 (App Router), React 19 |
| Language | TypeScript, Node 24 (`engines`) |
| Styling | Tailwind CSS 4 |
| Storage | Vercel Blob (private store) |
| Data source | Nintendo Europe Solr API |
| Ratings | IGDB (daily worker) and Steam reviews (Steam backfill) |
| Alerts | Telegram bot: daily worker sends, Vercel webhook receives callbacks |
| Hosting | Vercel, region `fra1` |
| Automation | GitHub Actions, Python 3.14 worker in `automation/` |
| Tests | Vitest (unit), Playwright (browser), Python `unittest` (automation) |

## Commands

Run these from the repository root.

```bash
npm ci
npm run dev
npm run lint
npx tsc --noEmit
npm test
npm run test:e2e
npm run check:aiup
npm run build
python3 -m unittest discover -s automation/tests -t . -p 'test*.py'
```

`npm run test:e2e` starts a local dev server on port 3100 with synthetic credentials. Browser tests stub every API, so they never touch production.

## Key Paths

| Path | Purpose |
|------|---------|
| `proxy.ts` | Next.js 16 proxy (formerly `middleware.ts`). Redirects pages and unlisted APIs to `/login` without a valid session. |
| `app/page.tsx`, `components/DealsClient.tsx` | Main page: tabs, grid, search, sort, infinite scroll, preference actions. |
| `components/GameCard.tsx`, `components/GameDetailModal.tsx` | Game tile and detail dialog with media, ratings, and actions. |
| `lib/nintendo-api.ts` | Solr queries: deals, tabs, search, and lookups by Nintendo ID. |
| `lib/blob-json.ts` | Shared Blob read and conditional merge-write helpers. |
| `lib/blob-storage.ts` | Preferences, Telegram replay IDs, and daily delivery keys in `preferences.json`. |
| `lib/request-auth.ts` | Session-cookie and constant-time API-key checks. |
| `lib/filters.ts`, `lib/sort-utils.ts` | Content policy, homepage eligibility, Bayesian scoring, low-quality score. |
| `shared/content-policy.json` | Policy values shared by the web app and the Python worker. |
| `automation/run_daily.py` | Daily worker: catalog, IGDB ratings, price alerts, offer end dates, deal arrivals, Telegram. |
| `scripts/` | Maintenance jobs: Steam, media, curated sources, NT Deals, run finalization, AIUP check. |
| `docs/requirements.md` | Requirement IDs (FR, NFR). Update it before changing behavior. |
| `e2e/` | Playwright browser tests with synthetic data. |

## API Access Rules

| Access | Routes |
|--------|--------|
| Public read | `GET /api/ratings`, `/api/media`, `/api/steam`, `/api/curated` |
| Session cookie (via `proxy.ts`) | `/`, `GET /api/games`, `GET /api/game` |
| Session cookie or `x-api-key` | `GET`/`PUT /api/preferences`, `POST /api/preferences/actions`, `GET /api/offer-end-dates` |
| `x-api-key` only | All other `PUT` writes, `/api/telegram/deals`, `/api/telegram/deliveries/claim`, `/api/telegram/audit`, `/api/automation/runs` |
| Telegram secret header | `POST /api/telegram/webhook` |

The `x-api-key` value must match `RATINGS_API_KEY`. Routes that `proxy.ts` lets through must check access themselves. When you add a route to the bypass list in `proxy.ts`, add its own check and a denial test.

## Data and Writes

- Each JSON document is one private Blob: `preferences.json`, `ratings.json`, `media.json`, `steam_ratings.json`, `curated-nintendolife.json`, `curated-ntdeals.json`, `telegram-deals.json`, and `offer-end-dates.json`.
- The Blob plan has an operation limit. Avoid extra writes. Skip a write when nothing changed, and never write in a loop.
- `PUT /api/ratings`, `/api/steam`, and `/api/media` merge the sent entries into the stored map with an ETag-conditional write. Send only changed games. Media and Steam also require `If-Match` from the last read.
- Preference changes from the website and Telegram go through atomic actions (`lib/preferences-actions.ts`). `PUT /api/preferences` replaces the whole list and blocks large drops unless `x-force-overwrite: true` is sent.

## Frontend Behavior

- Tabs: Deals, Collections, Sports, Thinking, Hidden, Watched, Few Reviews, Low Quality.
- Default sort is Best Value: 70% Bayesian rating and 30% price score. Rating and value sorts load up to 3000 games and sort them in the browser.
- The Deals tab shows only games with at least 100 combined IGDB and Steam votes, or a Nintendo Life pick. Hidden, thinking, watched-above-threshold, blocked, and low-quality games are excluded.
- Thinking, Hidden, and Watched list every saved game. Games that are not in the loaded pages are fetched by ID through `GET /api/game?ids=` (at most 500 IDs per request).
- A newer catalog request replaces older ones. Slow earlier responses are ignored.
- UI text is English. Add new Spanish category translations to the `CATEGORIES` map in `lib/game-presentation.ts`.

## Automation

- `.github/workflows/ci.yml` runs on every push and pull request to `main`: lint, typecheck, unit tests, AIUP check, build, browser tests, and Python tests.
- `.github/workflows/nintendo-deals-daily.yml` runs at 10:07 Europe/Madrid. It refreshes Steam scores, Nintendo Life picks, then runs `python -m automation.run_daily`. A manual run defaults to dry run.
- `.github/workflows/nintendo-deals-maintenance.yml` runs one manual job: `ntdeals`, `steam`, `steam-refresh`, or `media`. It defaults to dry run.
- `.github/workflows/dependabot-security-automerge.yml` tests and merges Dependabot security updates.
- Telegram uses webhook delivery only. Never add a polling consumer.
- A production scraper or worker run needs explicit approval that names the environment and run mode.

GitHub Actions secrets: `RATINGS_API_KEY`, `TWITCH_CLIENT_ID`, `TWITCH_CLIENT_SECRET`, `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`, and `WORKSPACE_SECURITY_READ_TOKEN` (Dependabot workflow). The repository variable is `NINTENDO_DEALS_BASE_URL`.

Vercel environment variables: `ACCESS_PASSWORD`, `BLOB_READ_WRITE_TOKEN` (or `nintendo_READ_WRITE_TOKEN`), `RATINGS_API_KEY`, `TELEGRAM_BOT_TOKEN`, `TELEGRAM_WEBHOOK_SECRET`, `NINTENDO_TELEGRAM_CHAT_ID`, and optional `NINTENDO_TELEGRAM_USER_ID`.

## Deployment

- Production URL: https://nintendo-deals.vercel.app
- Vercel auto-deploy to production is off. A push to `main` creates a preview only.
- A production deploy needs explicit user approval. After a deploy, run read-only checks only: `/login`, `GET /api/ratings`, and an unauthenticated `GET /api/preferences` that must return 401.
- When an API contract changes, deploy the API before the worker or scripts that depend on it.

## Critical Rules

1. Keep secrets in environment variables only.
2. Do not force push. This is a public repository.
3. Run the commands in Commands before you ask to deploy.
4. Use synthetic data in tests. Never write production data during verification.
5. Every change to authentication, an API, or a write path needs a success test and a denial or failure test.
6. Update `docs/requirements.md` with every behavior change. `npm run check:aiup` fails otherwise.

## History

The previous n8n workflows were replaced by GitHub Actions and the Vercel webhook. Their IDs remain only for forensic comparison: `IQAxU4FrfJbU97N4` (daily), `9MvabizSCzYJCVwn` (Telegram callback), and `VHlYChVKtFofIVdp` (old 06:00 schedule). See [CHANGELOG.md](CHANGELOG.md) and [README.md](README.md).

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
