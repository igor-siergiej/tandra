# Built-in auth (Better Auth) replacing kivo — design

**Status:** approved in chat 2026-10-20. Implementation plan: `docs/superpowers/plans/2026-10-20-built-in-auth.md`.

## Why

Shoppingo depends on the external `kivo` service for login, register, refresh and per-request token verification. A fresh clone cannot `bun run` without kivo (or `mock-kivo`), and self-hosting means deploying a second service. Moving auth inside the shoppingo API makes the repo self-contained: MongoDB is the only required dependency. kivo stays as the auth service for the other homelab apps; shoppingo simply stops using it.

## Decisions

| Topic | Decision | Reason |
|---|---|---|
| Library | [Better Auth](https://better-auth.com) `>= 1.7.12` (never below `1.6.11`, see CVE-2026-53516) embedded in the Hono API, `@better-auth/mongo-adapter` | Sessions, Google OAuth, username login, account linking and rate limiting maintained upstream; no extra service |
| Identities | **Password users:** username + password, no email collected. **Google users:** sign in with Google, pick a username on first sign-in | No email infrastructure needed anywhere; keeps `User.username` and the friend/list model unchanged |
| Email | None in core. Password users get a server-generated placeholder email `<uuid>@users.invalid` (RFC 2606 reserved TLD) because Better Auth requires one | Better Auth's `user.email` is mandatory; `.invalid` never routes and never collides with a Google email |
| Real emails on password sign-up | Rejected: the server overwrites any submitted email with a placeholder | Prevents squatting someone's Gmail address on an unverified account (which would lock them out of Google sign-in via `account_not_linked`) |
| Sign-in by email | `/sign-in/email` disabled (404); password sign-in is `/sign-in/username` only | Placeholder emails are not credentials |
| Google | Optional per deployment: enabled only when `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` are set. Redirect URI `<BETTER_AUTH_URL>/api/auth/callback/google` | A clone works without a Google Cloud project |
| Account linking | Better Auth defaults (`requireLocalEmailVerified: true`). Password users link Google explicitly from Settings (`linkSocial`) | Implicit linking can never match a placeholder email; explicit linking requires a signed-in session |
| Recovery | Google users: Google. Password users: link Google in Settings, or the admin runs `bun run auth:reset-password <username>` | No email sending |
| Password hashing | `Bun.password` argon2id via `emailAndPassword.password.{hash,verify}` | Same scheme as kivo, so kivo hashes import verbatim (`Bun.password.verify` also accepts kivo's legacy bcrypt) |
| Sessions | Better Auth httpOnly cookie sessions (`SameSite=Lax`, `Secure` in production). Web never holds a token | Removes `accessTokenStore`, `storagePatches`, `refreshSession` and the XSS-token concern |
| CSRF | `hono/csrf` on `/api/*` with the existing `allowedOrigins`; Better Auth's own origin check on `/api/auth/*` | Cookie auth replaces bearer headers |
| User shape for the domain | `{ id: session.user.id, username: session.user.displayUsername ?? session.user.username }` | Same `{id, username}` contract `c.get('user')` has today; display case preserved |
| Users without a username (fresh Google sign-up) | API returns `403 { error: 'username_required' }` on app routes; web routes them to `/choose-username` | Domain code always has a username |
| Existing kivo users | Optional `bun run auth:import-kivo` copies kivo users with **the same ids** and password hashes; run manually against prod before the web cutover | Lists/recipes/friendships are keyed by kivo user ids |
| Offline PWA | Web caches the last session user (`{id, username}` only, not a credential) in `localStorage` and treats network failures as "still signed in"; only a definitive 401 signs out | `get-session` cannot reach the server offline |
| Cutover | Expand/contract: API accepts Better Auth sessions **and** kivo bearer tokens until the web cutover ships, then the kivo path is deleted | Every kanban card deploys to production and must keep login working |

## New configuration

| Var | Required | Notes |
|---|---|---|
| `BETTER_AUTH_SECRET` | yes | `openssl rand -base64 32`; must stay stable or every session is invalidated |
| `BETTER_AUTH_URL` | yes | Public origin of the web app (API is same-origin under `/api`). Dev: `http://localhost:4000`. Prod: `https://shoppingo-app.imapps.uk` |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | no | Enables Google sign-in and the Settings link button |

Removed at the end: `AUTH_URL` (API and web `config.json`), `SERVICE_TOKEN`, `scripts/mock-kivo`, the selfhost `kivo` service, `@imapps/web-utils`.

## Out of scope

- Email sending (password reset/verification). Later, an optional sender behind one env var (SMTP or Cloudflare Email Service REST) can enable Better Auth's `sendResetPassword`.
- Adding Google to kivo for the other homelab apps (separate kivo project).
- Passkeys, 2FA.
- Account deletion (jott #114 covers it; after this migration it deletes the Better Auth user locally instead of calling kivo).
