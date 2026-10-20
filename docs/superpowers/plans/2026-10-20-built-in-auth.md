# Built-in auth (Better Auth) Implementation Plan

> **For agentic workers:** each task below is one jott card in project `shoppingo`, worked by the `kanban-worker` skill (implement → e2e → PR → CI → merge → deploy → live smoke). Every task ships to production on its own, so **login must keep working after every task**. Cards whose prerequisites are not done are `blocked`; do not start them early. Steps use checkbox (`- [ ]`) syntax.

**Goal:** Replace the external kivo auth service with Better Auth embedded in the shoppingo API: username+password and optional Google sign-in, no email, MongoDB as the only dependency.

**Architecture:** Better Auth is mounted at `/api/auth/*` in the existing Hono app and stores `user`/`session`/`account`/`verification` in shoppingo's Mongo. The `authenticate` middleware resolves the Better Auth cookie session into the existing `c.get('user')` `{id, username}` contract, so domain code is unchanged. Migration is expand/contract: the API accepts both Better Auth sessions and kivo bearer tokens until the web cutover ships, then kivo is removed everywhere.

**Tech Stack:** Bun, Hono 4, `better-auth` 1.7.x, `@better-auth/mongo-adapter` 1.7.x, `better-auth/react` client with `usernameClient`, React 19, TanStack Query, Playwright.

**Spec:** `docs/superpowers/specs/2026-10-20-built-in-auth-design.md` (read it first; decisions there are not re-argued here).

## Global Constraints

- `better-auth` and `@better-auth/mongo-adapter` pinned to the same version, `>= 1.7.12` (never `< 1.6.11`: CVE-2026-53516).
- Password hashing: `Bun.password.hash(pw, { algorithm: 'argon2id' })` / `Bun.password.verify(pw, hash)`.
- Password sign-up always stores `${crypto.randomUUID()}@users.invalid` as email, whatever the client sent. `/sign-in/email` returns 404.
- Usernames: 3–50 chars (matches `packages/web/src/hooks/authSchemas.ts` `usernameField`). Better Auth lowercases `username`; display uses `displayUsername ?? username`.
- Passwords: min 8 chars (matches the current register form rule).
- `c.get('user')` stays `{ id: string; username: string }`.
- Signed-in user without a username → `403 { error: 'username_required' }` from every `authenticate`-protected route.
- Env: `BETTER_AUTH_SECRET` (required), `BETTER_AUTH_URL` (required), `GOOGLE_CLIENT_ID` + `GOOGLE_CLIENT_SECRET` (optional, both or neither).
- API tests: Bun test runner (`bun:test`), run with `--isolate`. The CI `test` job has **no Mongo**; unit tests use `memoryAdapter` from `better-auth/adapters/memory`.
- Every user-visible commit ends with a `Release-Notes:` trailer (see AGENTS.md).

## File map

| File | Responsibility | Task |
|---|---|---|
| `packages/api/src/infrastructure/BetterAuth/index.ts` | `createAuth(options)` factory: the whole Better Auth config | 3 |
| `packages/api/src/infrastructure/BetterAuth/index.test.ts` | Behaviour of the auth config against `memoryAdapter` | 3 |
| `packages/api/src/middleware/auth.ts` | `authenticate`: session cookie → `{id, username}`; kivo bearer fallback until task 9 | 3, 9 |
| `packages/api/src/config/index.ts` | new env keys; `authFeaturesFromEnv` | 3 |
| `packages/api/src/index.ts` | mount `/api/auth/*`, CSRF | 3 |
| `scripts/auth/import-kivo.ts`, `scripts/auth/reset-password.ts`, `scripts/auth/lib.ts` | admin CLIs | 4 |
| `packages/web/src/auth/index.ts` | the web's only auth surface (facade) | 6, 7 |
| `packages/web/src/auth/client.ts` | `authClient = createAuthClient(...)` | 7 |
| `packages/web/src/auth/sessionCache.ts` | offline last-known session user | 7 |
| `packages/web/src/pages/ChooseUsernamePage/` | first Google sign-in username picker | 8 |
| `packages/web/src/pages/SettingsPage/AccountSection.tsx` | username + "Link Google" | 8 |

---

### Task 1: API — delete the dead kivo `/users` client

`HttpAuthClient.getUsersByUsernames` is injected into `ListService`/`RecipeService` as `_auth` but never called (friends pair through codes in `FriendService`). Removing it now shrinks the later cutover.

**Files:**
- Delete: `packages/api/src/infrastructure/AuthClient/index.ts`, `packages/api/src/infrastructure/AuthClient/index.test.ts`
- Modify: `packages/api/src/domain/ListService/types.ts` (delete `AuthClient`), `packages/api/src/domain/ListService/index.ts:13,32` (drop import and `_auth` ctor param), `packages/api/src/domain/RecipeService/index.ts:10-12,46` (drop local `AuthClient` interface and `_auth` param), `packages/api/src/dependencies/index.ts:29,83,127,172`, `packages/api/src/dependencies/types.ts:38,85,144`, `packages/api/src/config/index.ts:14-15` (drop `serviceToken`), tests constructing those services (`ListService/index.test.ts`, `RecipeService/index.test.ts`: remove `MockAuthClient` and shift ctor args), README env table row `SERVICE_TOKEN`, AGENTS.md "Related Services" `SERVICE_TOKEN` bullet.

- [ ] **Step 1:** `xd://lsp` references on `HttpAuthClient`, `AuthClient`, `DependencyToken.AuthClient`, `_auth`; confirm no call site invokes `getUsersByUsernames`.
- [ ] **Step 2:** Remove the symbols above; shift positional constructor arguments in `dependencies/index.ts` and every test that builds `ListService`/`RecipeService`.
- [ ] **Step 3:** `bun run --filter @shoppingo/api test` → PASS; `bun run lint` clean.
- [ ] **Step 4:** Commit `refactor(api): drop unused kivo /users client and SERVICE_TOKEN` (no Release-Notes trailer).

**Acceptance:** no `SERVICE_TOKEN`, `HttpAuthClient` or `getUsersByUsernames` left in `packages/`; API tests and e2e green; prod login unaffected.

---

### Task 2: MANUAL — Google OAuth client and production env

Human-only (Google Cloud Console + Dokploy). Must be done before Task 3 deploys, because the API will refuse to boot without `BETTER_AUTH_SECRET`.

- [ ] Google Cloud Console → APIs & Services → Credentials → Create OAuth client ID → Web application "shoppingo". Authorized redirect URIs: `https://shoppingo-app.imapps.uk/api/auth/callback/google`, `http://localhost:4000/api/auth/callback/google`. OAuth consent screen: External, scopes `openid email profile`, publish (or add test users).
- [ ] Dokploy → shoppingo **api** app → Environment: `BETTER_AUTH_SECRET=<openssl rand -base64 32>`, `BETTER_AUTH_URL=https://shoppingo-app.imapps.uk`, `GOOGLE_CLIENT_ID=…`, `GOOGLE_CLIENT_SECRET=…`. Save; no redeploy needed yet (unused until Task 3). Record them in the foundry repo's homelab docs where other prod env lives.
- [ ] Add `GOOGLE_CLIENT_ID`/`GOOGLE_CLIENT_SECRET` to the local `.env` for dev if you want Google locally.

**Acceptance:** the four vars exist on the prod api app; unblock Task 3.

---

### Task 3: API — embed Better Auth alongside kivo

**Files:**
- Create: `packages/api/src/infrastructure/BetterAuth/index.ts`, `packages/api/src/infrastructure/BetterAuth/index.test.ts`
- Modify: `packages/api/package.json` (add `better-auth`, `@better-auth/mongo-adapter`, and `mongodb` if not already a direct dep), `packages/api/src/config/index.ts`, `packages/api/src/dependencies/{index,types}.ts` (new `DependencyToken.Auth`), `packages/api/src/index.ts` (mount + CSRF), `packages/api/src/middleware/auth.ts`, `packages/api/src/middleware/auth.test.ts`, `packages/api/src/routes/index.ts:107` (`/api/features`) and `:154-165` (`conditionalImageAuth`), `packages/api/src/test-setup.ts`, `.env.example`, `selfhost/docker-compose.yml` + `selfhost/.env.example` (pass `BETTER_AUTH_SECRET`/`BETTER_AUTH_URL` to `api`; kivo service stays until Task 9), `.github/workflows/pr.yml` e2e env and `.github/workflows/load.yml` env (add the two vars), `scripts/dev-local.sh` (export dev values), README env table.

**Interfaces:**
- Produces: `createAuth(options: AuthOptions): Auth`, `type Auth = ReturnType<typeof createAuth>`, `PLACEHOLDER_EMAIL_DOMAIN = 'users.invalid'`, `DependencyToken.Auth`, `authFeaturesFromEnv(env): { googleSignIn: boolean }`, `/api/features` response gains `googleSignIn: boolean`, `authenticate` sets `c.get('user')` from a session.
- Consumes: existing `allowedOrigins` in `packages/api/src/index.ts:23-27`.

- [ ] **Step 1: Write failing tests** in `infrastructure/BetterAuth/index.test.ts` against `memoryAdapter`:

```ts
import { describe, expect, it } from 'bun:test';
import { memoryAdapter } from 'better-auth/adapters/memory';
import { createAuth } from './index';

const makeAuth = (google?: { clientId: string; clientSecret: string }) => {
    const db = { user: [], session: [], account: [], verification: [], rateLimit: [] } as Record<string, unknown[]>;
    const auth = createAuth({
        database: memoryAdapter(db),
        secret: 'test-secret-test-secret-test-secret-123',
        baseURL: 'http://localhost:4000',
        trustedOrigins: ['http://localhost:4000'],
        google,
    });
    return { auth, db };
};

describe('createAuth', () => {
    it('stores a placeholder email on password sign-up, ignoring the submitted one', async () => {
        const { auth, db } = makeAuth();
        await auth.api.signUpEmail({ body: { email: 'victim@gmail.com', name: 'x', password: 'password123', username: 'Alice' } });
        const [user] = db.user as Array<{ email: string; username: string; displayUsername: string }>;
        expect(user.email).toMatch(/^[0-9a-f-]{36}@users\.invalid$/);
        expect(user.username).toBe('alice');
        expect(user.displayUsername).toBe('Alice');
    });

    it('rejects password sign-up without a username', async () => {
        const { auth } = makeAuth();
        await expect(auth.api.signUpEmail({ body: { email: 'a@b.c', name: 'x', password: 'password123' } })).rejects.toThrow();
    });

    it('signs in by username with an argon2id hash and refuses /sign-in/email', async () => {
        const { auth, db } = makeAuth();
        await auth.api.signUpEmail({ body: { email: 'x@y.z', name: 'x', password: 'password123', username: 'bob' } });
        const account = (db.account as Array<{ password: string }>)[0];
        expect(account.password.startsWith('$argon2id$')).toBe(true);
        const ok = await auth.api.signInUsername({ body: { username: 'BOB', password: 'password123' } });
        expect(ok?.user.id).toBeString();
        const email = (db.user as Array<{ email: string }>)[0].email;
        await expect(auth.api.signInEmail({ body: { email, password: 'password123' } })).rejects.toThrow();
    });

    it('verifies a kivo-style bcrypt hash (legacy kivo users)', async () => {
        const { auth } = makeAuth();
        const ctx = await auth.$context;
        expect(await ctx.password.verify({ hash: await Bun.password.hash('pw12345678', 'bcrypt'), password: 'pw12345678' })).toBe(true);
    });

    it('offers Google only when configured', async () => {
        expect((await makeAuth().auth.$context).socialProviders.map((p) => p.id)).toEqual([]);
        const withGoogle = makeAuth({ clientId: 'id', clientSecret: 'secret' });
        expect((await withGoogle.auth.$context).socialProviders.map((p) => p.id)).toEqual(['google']);
    });
});
```

- [ ] **Step 2:** `bun test --isolate packages/api/src/infrastructure/BetterAuth` → FAIL (module missing).
- [ ] **Step 3: Implement** `infrastructure/BetterAuth/index.ts`:

```ts
import { betterAuth, type BetterAuthOptions } from 'better-auth';
import { APIError, createAuthMiddleware } from 'better-auth/api';
import { username } from 'better-auth/plugins';

export const PLACEHOLDER_EMAIL_DOMAIN = 'users.invalid';
const placeholderEmail = () => `${crypto.randomUUID()}@${PLACEHOLDER_EMAIL_DOMAIN}`;

export interface AuthOptions {
    database: BetterAuthOptions['database'];
    secret: string;
    baseURL: string;
    trustedOrigins: Array<string>;
    google?: { clientId: string; clientSecret: string };
}

export const createAuth = ({ database, secret, baseURL, trustedOrigins, google }: AuthOptions) =>
    betterAuth({
        database,
        secret,
        baseURL,
        trustedOrigins,
        emailAndPassword: {
            enabled: true,
            minPasswordLength: 8,
            password: {
                hash: (password) => Bun.password.hash(password, { algorithm: 'argon2id' }),
                verify: ({ hash, password }) => Bun.password.verify(password, hash),
            },
        },
        socialProviders: google
            ? { google: { clientId: google.clientId, clientSecret: google.clientSecret, prompt: 'select_account' } }
            : {},
        plugins: [username({ minUsernameLength: 3, maxUsernameLength: 50 })],
        rateLimit: { enabled: true, customRules: { '/sign-in/username': { window: 60, max: 10 } } },
        advanced: { ipAddress: { ipAddressHeaders: ['x-forwarded-for'] } },
        hooks: {
            before: createAuthMiddleware(async (ctx) => {
                // Placeholder emails are not credentials; passwords sign in by username only.
                if (ctx.path === '/sign-in/email') throw new APIError('NOT_FOUND');
                if (ctx.path !== '/sign-up/email') return;
                const name = typeof ctx.body?.username === 'string' ? ctx.body.username.trim() : '';
                if (!name) throw new APIError('BAD_REQUEST', { message: 'Username is required' });
                // Never store a client-supplied email: an unverified real address would squat it and block that
                // person's later Google sign-in (account_not_linked).
                return { context: { ...ctx, body: { ...ctx.body, email: placeholderEmail(), name } } };
            }),
        },
    });

export type Auth = ReturnType<typeof createAuth>;
```

If a test shows `/sign-in/email` is not reachable as `ctx.path` with that exact string, log `ctx.path` once and match the real value; do not drop the test.

- [ ] **Step 4:** Tests from Step 1 PASS.
- [ ] **Step 5: Config + DI.** In `config/index.ts` add `betterAuthSecret` (`BETTER_AUTH_SECRET`, required), `betterAuthUrl` (`BETTER_AUTH_URL`, required), `googleClientId`/`googleClientSecret` (optional), and:

```ts
export const authFeaturesFromEnv = (env: NodeJS.ProcessEnv = process.env) => ({
    googleSignIn: Boolean(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET),
});
```

Register `DependencyToken.Auth` → `createAuth({ database: mongodbAdapter(db), … })`. For `db`: if the api-utils Mongo connection behind `DependencyToken.Database` exposes its `Db`, reuse it; otherwise create one `MongoClient(config.get('connectionUri')).db(config.get('databaseName'))` in the registration (the driver connects lazily). Pass `google` only when both Google vars are set; `trustedOrigins` = the `allowedOrigins` array (move it to `config` or a shared module so DI can read it). Set `BETTER_AUTH_SECRET`/`BETTER_AUTH_URL` in `src/test-setup.ts`.

- [ ] **Step 6: Mount + CSRF** in `packages/api/src/index.ts`, after `createApp(...)` and before `app.route('/', createRoutes())`:

```ts
import { csrf } from 'hono/csrf';
// ...
const auth = dependencyContainer.resolve(DependencyToken.Auth);
app.use('/api/*', csrf({ origin: allowedOrigins }));
app.on(['GET', 'POST'], '/api/auth/*', (c) => auth.handler(c.req.raw));
```

Verify `createApp` from `@imapps/api-utils/hono` does not consume the request body before Better Auth reads `c.req.raw` (a sign-up round-trip in Step 9 proves it).

- [ ] **Step 7: Failing middleware tests** in `middleware/auth.test.ts` (keep the existing kivo-bearer tests): a request carrying a cookie from `auth.api.signUpEmail(..., { asResponse: true })` reaches `next` with `c.get('user')` = `{ id, username: 'Alice' }`; a session whose user has no `username` (create via `ctx.internalAdapter.createUser` with a Google-like profile, then `createSession`) gets `403 { error: 'username_required' }`; no cookie and no bearer → 401. Resolve `Auth` via the DI container so tests can register a `memoryAdapter` instance.
- [ ] **Step 8: Implement** in `middleware/auth.ts`: rename the current exported function to a private `authenticateKivoBearer` (unchanged), and export:

```ts
export const authenticate = async (c: Context<AuthVariables>, next: Next) => {
    const auth = dependencyContainer.resolve(DependencyToken.Auth);
    const session = await auth.api.getSession({ headers: c.req.raw.headers });
    if (session) {
        const username = session.user.displayUsername ?? session.user.username;
        if (!username) return c.json({ error: 'username_required' }, 403);
        c.set('user', { id: session.user.id, username });
        return next();
    }
    // Kivo bearer tokens stay valid until the web cutover ships (Task 9 deletes this path).
    return authenticateKivoBearer(c, next);
};
```

In `routes/index.ts` `conditionalImageAuth`, soft-authenticate when **either** an `authorization` header or a Better Auth session cookie is present (cookie name: `(await auth.$context).authCookies.sessionToken.name`). `/api/features` returns `{ ...aiFeaturesFromEnv(), ...authFeaturesFromEnv() }`.

- [ ] **Step 9: Smoke.** `bun run start:api` with dev env; `curl -c jar -H 'Origin: http://localhost:4001' -H 'Content-Type: application/json' -d '{"email":"x@y.z","name":"x","username":"smoke1","password":"password123"}' http://localhost:4001/api/auth/sign-up/email` → 200; `curl -b jar http://localhost:4001/api/lists/user/<id>` → 200; a cross-origin form POST (`-H 'Origin: https://evil.example' -H 'Content-Type: application/x-www-form-urlencoded'`) to any `/api/*` mutating route → 403. Existing e2e (still kivo-mocked) green.
- [ ] **Step 10:** Commit `feat(api): embed Better Auth next to kivo verification` (no Release-Notes trailer: nothing user-visible yet).

**Acceptance:** all API tests + e2e green; prod still logs in through kivo; `POST /api/auth/sign-up/email` on prod creates a user whose stored email ends in `@users.invalid`; `/api/features` on prod reports `googleSignIn: true`.

---

### Task 4: Scripts — auth admin CLIs (`auth:import-kivo`, `auth:reset-password`)

**Files:**
- Create: `scripts/auth/lib.ts`, `scripts/auth/import-kivo.ts`, `scripts/auth/reset-password.ts`, `scripts/auth/lib.test.ts`
- Modify: root `package.json` scripts, README (new "Admin" subsection), CONTRIBUTING.md

**Interfaces:**
- Consumes: `createAuth`, `PLACEHOLDER_EMAIL_DOMAIN` from `packages/api/src/infrastructure/BetterAuth`.
- Produces (in `lib.ts`, injected `auth` so tests use `memoryAdapter`):
  - `importKivoUsers(auth: Auth, users: Array<{ _id: string; username: string; passwordHash: string; createdAt?: Date }>, opts: { apply: boolean }): Promise<{ created: number; skipped: number }>`
  - `resetPassword(auth: Auth, username: string, newPassword: string): Promise<void>` (throws `Error('No user with username …')`)

- [ ] **Step 1: Failing tests** (`bun:test`, `memoryAdapter`): imported kivo user `{ _id: '65f0…', username: 'Igor', passwordHash: <argon2id of 'kivo-pass-1'> }` can `signInUsername({ username: 'igor', password: 'kivo-pass-1' })` and the session's `user.id === '65f0…'`, `displayUsername === 'Igor'`, email ends `@users.invalid`; running the import twice reports `skipped: 1` and creates nothing; `apply: false` writes nothing; bcrypt hashes import and verify; `resetPassword` lets the user sign in with the new password, rejects the old one, and deletes that user's existing sessions.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3: Implement** through Better Auth's adapter so the code is adapter-agnostic:

```ts
const ctx = await auth.$context;
const existing = await ctx.adapter.findOne({ model: 'user', where: [{ field: 'id', value: kivo._id }] });
if (existing) { skipped++; continue; }
if (!opts.apply) { created++; continue; }
const now = new Date();
await ctx.adapter.create({
    model: 'user',
    forceAllowId: true,
    data: {
        id: kivo._id,
        name: kivo.username,
        email: `${crypto.randomUUID()}@${PLACEHOLDER_EMAIL_DOMAIN}`,
        emailVerified: false,
        username: kivo.username.toLowerCase(),
        displayUsername: kivo.username,
        createdAt: kivo.createdAt ?? now,
        updatedAt: now,
    },
});
await ctx.internalAdapter.linkAccount({ userId: kivo._id, providerId: 'credential', accountId: kivo._id, password: kivo.passwordHash });
```

`resetPassword`: find by `username` (lowercased), `ctx.internalAdapter.updatePassword(user.id, await ctx.password.hash(pw))`, `ctx.internalAdapter.deleteUserSessions(user.id)`.

CLIs: `import-kivo.ts` reads `KIVO_CONNECTION_URI` + `KIVO_DATABASE_NAME` (kivo's `users` collection: `_id`, `username`, `passwordHash`, `createdAt`), builds the shoppingo `auth` from `CONNECTION_URI`/`DATABASE_NAME`/`BETTER_AUTH_SECRET`/`BETTER_AUTH_URL` with `mongodbAdapter`, dry-run by default, `--apply` writes (same convention as `scripts/dedupe-list-titles.ts`). `reset-password.ts <username>` prompts for the password on stdin without echo (`prompt` is not hidden; read from `process.stdin` with raw mode) or accepts `--password-stdin`.

- [ ] **Step 4:** `bun run test:scripts` → PASS.
- [ ] **Step 5:** Local smoke against Docker Mongo: seed a kivo-shaped `users` doc in a scratch DB, run `bun run auth:import-kivo` (dry) then `--apply`, sign in through `curl …/api/auth/sign-in/username` → 200 with the kivo id.
- [ ] **Step 6:** Commit `feat(scripts): kivo user import and admin password reset` (no trailer).

**Acceptance:** both CLIs documented in README; tests green. Running against prod is Task 5 (manual).

---

### Task 5: MANUAL — run the kivo import against production (optional)

Skip by moving this card to `done` with a note if existing users should re-register. Otherwise, before Task 7 deploys:

- [ ] Back up the prod shoppingo DB.
- [ ] From a machine that can reach both prod Mongos: `KIVO_CONNECTION_URI=… KIVO_DATABASE_NAME=… CONNECTION_URI=… DATABASE_NAME=… BETTER_AUTH_SECRET=… BETTER_AUTH_URL=https://shoppingo-app.imapps.uk bun run auth:import-kivo` → review counts → re-run with `--apply`.
- [ ] Verify: `curl -X POST https://shoppingo-app.imapps.uk/api/auth/sign-in/username -H 'Content-Type: application/json' -H 'Origin: https://shoppingo-app.imapps.uk' -d '{"username":"<you>","password":"<your kivo password>"}'` returns your kivo user id.

**Acceptance:** household accounts sign in via Better Auth with their kivo passwords and ids; unblock Task 7.

---

### Task 6: Web — single local auth facade (no behaviour change)

Mechanical prep that keeps Task 7's diff focused: every component reads auth through `packages/web/src/auth/index.ts`, which still delegates to `@imapps/web-utils` in this task.

**Files:**
- Create: `packages/web/src/auth/index.ts`
- Modify: every non-test importer of `useAuth`, `useUser`, `ProtectedRoute` from `@imapps/web-utils` (`components/AppInitializer`, `components/ListViewers`, `components/ToolBar`, `components/ToolBar/AddFromRecipeDrawer`, `guest/GuestAwareProtectedRoute.tsx`, `hooks/useLabels.ts`, `hooks/useListSource.ts`, `hooks/useTodos.ts`, `hooks/useWebMcpTools.ts`, `pages/AddRecipePage`, `pages/CalendarPage`, `pages/DiscoverRecipePage`, `pages/MealPlanPage`, `pages/RecipeDetailPage`, `pages/RecipesPage`, `pages/UseUpIngredientPage`) and the `vi.mock('@imapps/web-utils', …)` calls in their tests (mock `'../auth'`-style paths instead).

**Interfaces (Produces — Task 7 reimplements exactly this):**

```ts
export interface SessionUser { id: string; username: string }
export function useUser(): { user: SessionUser | null };
export function useAuth(): { isAuthenticated: boolean; isLoading: boolean; logout: () => Promise<void> };
export { ProtectedRoute };      // redirects to /login when signed out
export { AuthRoot };            // wraps the providers currently nested in src/index.tsx:269-282
```

Login/register hooks, `AppInitializer`'s token refresh, `makeRequest`, `refreshSession`, `useMigration` keep using web-utils directly in this task (they are rewritten in Task 7).

- [ ] **Step 1:** Read web-utils' `useAuth`/`useUser` return types in `node_modules/@imapps/web-utils`; adapt the facade to the contract above and fix any caller that used extra fields (list them in the PR).
- [ ] **Step 2:** Swap imports; `grep` must show `@imapps/web-utils` only in `auth/`, `hooks/useLoginForm.ts`, `hooks/useRegisterForm.ts`, `components/AppInitializer`, `auth/refreshSession.ts`, `api/makeRequest`, `hooks/useItemImage.ts`, `utils/config`, `guest/useMigration.ts`, `config/auth.ts`.
- [ ] **Step 3:** `bun run --filter @shoppingo/web test`, `bun run test:e2e` → PASS.
- [ ] **Step 4:** Commit `refactor(web): route auth reads through a local facade` (no trailer).

---

### Task 7: Web + e2e — cut over to Better Auth sessions

**Prerequisites:** Task 3 deployed; Task 5 done or skipped.

**Files:**
- Create: `packages/web/src/auth/client.ts`, `packages/web/src/auth/sessionCache.ts` (+ test)
- Rewrite: `packages/web/src/auth/index.ts` (facade on Better Auth), `hooks/useLoginForm.ts`, `hooks/useRegisterForm.ts`, `components/AppInitializer/index.tsx`, `api/makeRequest/index.ts`, `api/index.ts` (`authHeaders` and its 3 callers), `hooks/useAuthedImage.ts`, `hooks/useItemImage.ts`, `guest/useMigration.ts`, `utils/config/index.ts` (drop the `AUTH_URL` requirement and cache check), `src/index.tsx` (providers, drop `storagePatches` import)
- Delete: `auth/accessTokenStore.ts`, `auth/storagePatches.ts` (+ test), `auth/refreshSession.ts`, `config/auth.ts`, `AUTH_URL` from `packages/web/public/config.json`
- Keep: `auth/returningUserCookie.ts` (set it when a session is first established)
- e2e: `e2e/global-setup.ts` (stop starting mock-kivo; create `testuser`/`otheruser` with `POST /api/auth/sign-up/email` and save `storageState` to `e2e/.auth/<user>.json`, git-ignored), `e2e/fixtures/index.ts` (`authenticatedPage` uses `storageState`, no `localStorage.accessToken`, no `mockAuthRoutes`), delete `e2e/mocks/auth.ts` + `e2e/mocks/data/users.ts` usages; tests asserting `user-testuser` ids read the id from `/api/auth/get-session`.

**Interfaces:**
- Consumes: Task 6 facade contract; `/api/features.googleSignIn` (unused until Task 8).
- Produces: `authClient` (`createAuthClient({ plugins: [usernameClient()] })`, same-origin `/api/auth`); facade `useUser()` additionally returns `needsUsername: boolean` (signed in, no username) for Task 8.

Behaviour:
- Login: `authClient.signIn.username({ username, password })`; map Better Auth error codes (`INVALID_USERNAME_OR_PASSWORD`, rate limit 429) to the existing form messages.
- Register: `authClient.signUp.email({ username, password, name: username, email: \`${crypto.randomUUID()}@users.invalid\` })` (server overwrites the email anyway); `USERNAME_IS_ALREADY_TAKEN` → "That username is taken".
- After either: `migrateAfterAuth(user: SessionUser)` (was token-based).
- Requests: no `Authorization` header anywhere; same-origin cookies. On 401 dispatch the existing `auth:session-expired` event; no refresh/retry loop (Better Auth slides the session via `updateAge`).
- Offline: `sessionCache` stores `{ id, username }` in `localStorage['shoppingo:session-user']` on every successful `get-session`; when `get-session` fails with a network error the facade returns the cached user (`isAuthenticated: true`); a 401 or `null` session clears it. Logout clears it.
- Logout: `authClient.signOut()`, clear TanStack Query cache, clear `sessionCache`.

- [ ] **Step 1: Failing unit tests:** `sessionCache` (network error → cached user; null session → cleared), `useLoginForm` posts to `/api/auth/sign-in/username` and maps errors, `makeRequest` sends no `Authorization` header and fires `auth:session-expired` on 401.
- [ ] **Step 2:** Implement; delete the files listed above; `grep -r "accessToken\|AUTH_URL\|tryRefreshToken" packages/web/src` returns nothing.
- [ ] **Step 3:** e2e infra switch (global-setup + fixtures); full `bun run test:e2e` green. Add `@smoke` spec `e2e/tests/auth.spec.ts`: register a fresh user (random username), sign out, sign in, see the lists page.
- [ ] **Step 4:** Manual offline check in Chrome DevTools: sign in, go offline, reload → lists still render from cache, outbox still queues.
- [ ] **Step 5:** Commit `feat(web): sign in with shoppingo's own accounts` with trailer:

```
Release-Notes: Shoppingo now handles sign-in itself. You'll be asked to sign in once more; your username and password are unchanged.
```

(If Task 5 was skipped, the trailer says existing users need to create a new account.)

**Acceptance:** prod live smoke passes the new `@smoke` auth spec; no request from the web goes to kivo (check DevTools network on prod).

---

### Task 8: Web — Google sign-in, choose-username, link Google in Settings

**Prerequisites:** Task 7 deployed.

**Files:**
- Create: `packages/web/src/pages/ChooseUsernamePage/index.tsx` (+ test), `packages/web/src/pages/SettingsPage/AccountSection.tsx` (+ test), `packages/web/src/components/GoogleButton/index.tsx`
- Modify: `components/LoginForm`, `components/RegisterForm` (render `GoogleButton` when `useAiFeatures`-style `/api/features` reports `googleSignIn`; extend `utils/useAiFeatures.ts` or add `useAuthFeatures`), router (add `/choose-username`), `guest/GuestAwareProtectedRoute.tsx` (signed-in `needsUsername` users redirect to `/choose-username` from every guarded route), `pages/SettingsPage/index.tsx` (render `AccountSection`), `api/makeRequest` (a `403 username_required` also redirects to `/choose-username`)

Behaviour:
- Google button: `authClient.signIn.social({ provider: 'google', callbackURL: '/', newUserCallbackURL: '/choose-username', errorCallbackURL: '/login' })`. Login page shows a readable message for `?error=` values.
- Choose username: debounced `authClient.isUsernameAvailable({ username })`, submit `authClient.updateUser({ username })`, then guest migration (`migrateAfterAuth`) and navigate `/`. Same 3–50 char validation as register.
- Settings → Account: shows the username; when Google is enabled and `authClient.listAccounts()` has no `google` entry, a "Link Google account" button → `authClient.linkSocial({ provider: 'google', callbackURL: '/settings' })`; when linked, shows "Google linked".

- [ ] **Step 1: Failing unit tests:** ChooseUsernamePage blocks submit for taken/short names and calls `updateUser`; AccountSection shows the link button only when `googleSignIn` and not linked; guard redirects a `needsUsername` user.
- [ ] **Step 2:** Implement.
- [ ] **Step 3:** e2e: mock `/api/features` with `googleSignIn: true` → Google button visible on login/register; with `false` → hidden; Settings shows the Account section for `authenticatedPage`.
- [ ] **Step 4:** Manual prod-like check with the real Google client on `http://localhost:4000`: new Google account → choose username → lists page; existing password user → Settings → Link Google → sign out → Continue with Google lands in the same account.
- [ ] **Step 5:** Commit `feat(web): sign in with Google` with trailer:

```
Release-Notes: You can now sign in with Google, and link Google to an existing account from Settings so you can always get back in.
```

---

### Task 9: Remove kivo from shoppingo

**Prerequisites:** Task 7 deployed (no web client sends kivo tokens any more).

**Files:**
- API: `middleware/auth.ts` (delete `authenticateKivoBearer`, `KivoVerifyResponse`, verify cache, `buildKivoHeaders`, `clearVerifyCache`), `middleware/auth.test.ts` (delete kivo cases), `routes/index.ts` `conditionalImageAuth` (cookie only), `config/index.ts` (drop `authUrl`), delete `config/auth-url.ts` + its tests in `config/index.test.ts`, `test-setup.ts` (drop `AUTH_URL`).
- Web: remove `@imapps/web-utils` from `packages/web/package.json` (replace remaining `getStorageItem`/`setStorageItem` in `utils/config` with `localStorage`), drop `AUTH_URL` from `AppConfig`.
- Scripts/infra: delete `scripts/mock-kivo/`, `scripts/load/mock-kivo.ts`; `scripts/load/run-local.sh` + `k6-capacity.js` create users via `/api/auth/sign-up/email` and send the session cookie; `scripts/dev-local.sh` (no mock; just mongo + rustfs + api + web); root `package.json` (`mock-kivo` script); `selfhost/docker-compose.yml` (delete `kivo` service and `depends_on`); `selfhost/smoke.sh` (sign up via `/api/auth`); `.env.example` (drop `AUTH_URL`), `.github/workflows/{pr,load}.yml` (drop kivo env).
- Docs: README (architecture, env table, quickstart, scripts, e2e, deployment, "Auth is its own service" rationale, self-hosting), CONTRIBUTING.md, SECURITY.md (kivo scope lines → Better Auth config in scope), `docs/README.md`, `docs/diagrams/architecture.excalidraw` (remove the kivo node/arrows; label the api "api (+ auth)"), `docs/discovery-publish.md` (`DISCOVERY_ADMIN_USER_IDS` are shoppingo user ids), `scripts/load/README.md`, `e2e/README.md`, AGENTS.md ("Related Services", Architecture "Additional Services", infrastructure list `HttpAuthClient`).

- [ ] **Step 1:** Delete code + adjust tests; `grep -ri kivo --exclude-dir=node_modules --exclude=release-notes.json --exclude=CHANGELOG.md .` returns only the spec/plan docs.
- [ ] **Step 2:** Fresh-clone check: `git clone` into a temp dir, `bun install`, copy `.env.example` → `.env`, start Docker Mongo + RustFS, `bun run start` → register at `http://localhost:4000`, add a list item. Then `selfhost/smoke.sh` against `docker compose -f selfhost/docker-compose.yml up` passes.
- [ ] **Step 3:** All tests, e2e, `bun run load:local` green.
- [ ] **Step 4:** Commit `refactor: remove kivo; shoppingo runs standalone` with trailer:

```
Release-Notes: Self-hosting shoppingo no longer needs a separate auth service; MongoDB and object storage are all it needs.
```

**Acceptance:** fresh clone runs with only Mongo + RustFS; selfhost compose has no kivo; prod login and live smoke green.

---

## Sequencing

```mermaid
flowchart LR
  T1[1 drop /users client] --> T3
  T2[2 MANUAL Google + env] --> T3[3 API Better Auth]
  T3 --> T4[4 admin CLIs] --> T5[5 MANUAL prod import]
  T6[6 web facade] --> T7
  T3 --> T7[7 web cutover]
  T5 --> T7
  T7 --> T8[8 Google UI]
  T7 --> T9[9 remove kivo]
```
