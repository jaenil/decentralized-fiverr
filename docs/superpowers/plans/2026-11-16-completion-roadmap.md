# Decentralized Fiverr Completion Roadmap — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Turn the prototype into a working marketplace: worker wallet login that actually works, real vote results, task listing, deterministic next-task selection, atomic balances, a complete payout state machine with a pluggable Solana transfer, verified task funding, configurable uploads, backend CI, and docs that match the code.

**Architecture:** Keep the existing stack and layout. The backend gets two small "driver" modules behind interfaces (`Payer` for outgoing SOL, `FundingVerifier` for incoming SOL). A single switch, `PAYMENTS_MODE`, selects `simulated` for both (every test and local run works with no RPC) or `solana` for both (devnet, one treasury wallet that receives budgets and sends payouts). Money correctness rests on three rules: every balance or counter change happens under a row lock, a payout's transaction signature is stored before it is broadcast, and funds are refunded only on a definite failure. Every backend change is proven first by an HTTP test in `apps/tests/backend` run through the isolated PostgreSQL runner. Frontend changes follow with component tests in `apps/tests/frontend`.

**Tech Stack:** Node 24, npm 11.17.0, Express 5, Prisma 8 (`@prisma/orm-postgres`, contract-first), PostgreSQL 15+, Next.js 16 / React 19, `@solana/web3.js` 1.x, `@solana/wallet-adapter-*`, Vitest 5, Playwright, Zod 3.

**Spec:** This document's § *Gap audit* is the spec. There is no separate design doc; the audit was taken from the code and the READMEs on 2026-11-16.

---

## How to run this plan with Claude only

Every task is implemented by one fresh Claude subagent and then checked by a second fresh Claude subagent on a stronger model. No other tool is needed. Your Claude Pro login covers all of it.

### Model tiers

Each task carries a **Model** line. The tiers are:

| Tier | Implementer | Reviewer | Tasks | Why |
| --- | --- | --- | --- | --- |
| Hard | `opus`, effort `high` | `opus` in a fresh session, effort `high` | 8, 9, 10, 12 | Concurrency, money movement and Solana transaction parsing. A subtle bug costs real value. |
| Standard, may escalate | `sonnet`, then `opus` after two failed attempts | `opus` | 3, 13 | Moderate risk: wallet signing flow, and paying from the wallet with safe resume. |
| Standard | `sonnet` | `opus` | 1, 4, 5, 6, 7, 11, 14, 15A, 16, 17 | Well-specified endpoints and UI with the tests written out below. |
| Mechanical | `haiku` | `sonnet` | 2, 15 | Script and CI edits with nothing to design. |

Rules that go with the tiers:

- The reviewer is always a fresh session, one tier above the implementer where a higher tier exists (for the Hard tier, which already uses the strongest model available on a Pro plan, it is a fresh `opus` session at the same `high` effort, given an adversarial brief: find the sequence of events that breaks each Review Focus item). Same-family models share blind spots, so the reviewer is backed by two checks that do not depend on any model: the scope check and the full test suite (both below).
- `fable` is not available on this Pro plan; no task uses it. Because the Hard tier loses a second model family, each Hard task must also carry a test that provokes the failure it guards against (a race, a timeout, a crash between steps), shown red before the fix, so the guarantee does not rest on review alone.
- `opus` uses up a Pro allowance much faster than `sonnet`, and `high` effort more so. Run the Hard tasks one at a time and expect to wait for the usage window to reset between them. Run the Hard tasks one at a time and expect to wait for the usage window to reset between them.
- Escalation: if an implementer fails its own tests twice, stop it, throw away **its worktree only** (`git worktree remove --force ../df-task-NN && git branch -D task-NN`), and dispatch the task again one tier up in a new worktree. Never run `git clean` or `git checkout .` in the main checkout: they delete untracked work that belongs to nobody's task.

### Before the first task

Commit this plan so no cleanup can ever remove it:

```bash
git checkout -b completion-roadmap
git add docs/superpowers/plans/2026-11-16-completion-roadmap.md
git commit -m "docs: completion roadmap"
```

### Option A: let one session dispatch everything (recommended)

Open Claude Code in the repo on `sonnet` and say:

```text
Execute docs/superpowers/plans/2026-11-16-completion-roadmap.md with
superpowers:subagent-driven-development. For every task, spawn the implementer
and the reviewer as separate subagents using the models on that task's
"Model" line. One task at a time, in plan order. After each task run the
scope check and the full suite named in the plan, show me the results, and
wait for my go-ahead before starting the next task.
```

The orchestrating session only reads the plan, dispatches, and reports, so `sonnet` is enough for it. It passes the model to each subagent through the Agent tool's `model` parameter (`haiku`, `sonnet` or `opus`) and its `effort` parameter where a task asks for one.

### Option B: dispatch by hand

Start a fresh Claude Code session per task, set the model with `/model <name>` from the task's **Model** line, and paste the implementer prompt. When it has committed, start another fresh session on the reviewer model and paste the review prompt.

### Implementer prompt

```text
You are implementing ONE task from an implementation plan in this repo.
Read docs/superpowers/plans/2026-11-16-completion-roadmap.md sections
"Global Constraints" and "Gap audit", then the task below. Do only this task.

Scope lock:
- You may create or modify ONLY the files listed under "Files" for this task.
- If a test forces you to touch another file, stop, name the file and the
  reason, and wait for approval before editing it.
- Do not refactor, rename, reformat or clean up anything outside that list.
- Do not change test expectations this task does not mention. If an unrelated
  test fails, report it and stop.

Work test-first: write the failing test, run it and show that it fails,
implement, run it and show that it passes, then run `npm run gate` (plus any
extra command the task names) and commit with the given message. Report real
test output.
Isolated backend suite:
  PG_BIN=/opt/homebrew/opt/postgresql@16/bin npm run test:backend:isolated -w tests
(adjust PG_BIN to your PostgreSQL install).

<paste the whole task here, including its Model, Files and Interfaces blocks>
```

### Reviewer prompt

```text
You are reviewing one commit. You did not write it. Do not fix anything.
Review the last commit on this branch against the task text below. Check:
(1) every step's test exists and asserts what the plan says,
(2) the Interfaces block is honored exactly (names, status codes, JSON shapes),
(3) `git diff --name-only completion-roadmap...HEAD` lists only files from the task's
    "Files" list; every extra file is a finding,
(4) no test expectation outside this task was weakened or deleted,
(5) run `npm run gate` plus any extra command the task names; report real output.
Report problems as a numbered list with file:line, most severe first.
End with one line: APPROVE or REJECT.

<paste the task here>
```

### Keeping agents in their lane

- **One worktree per task**, cut from the previous task's merged result: `git worktree add ../df-task-07 -b task-07 completion-roadmap`. The agent works only inside that directory, so a failed attempt is discarded by removing the directory and nothing else is touched. Merge task N into `completion-roadmap` before starting task N+1; the Interfaces blocks assume earlier tasks exist exactly as written.
- **Scope check after every commit:** `git diff --name-only completion-roadmap...HEAD` compared with the task's **Files** list. Anything extra is rejected or split into its own commit, however good it looks.
- **One gate for every task:** `npm run gate` (defined in Task 2) type-checks every workspace and runs the backend suite and both frontend component suites. A task that breaks any of them cannot merge. Tasks that change a wire shape update the other workspace's types and fixtures in the same task, and list those files.
- **Parallel runs only for tasks that share no files.** Never run in parallel two tasks that both edit `packages/types/src/index.ts`, `apps/backend/src/routers/*.ts` or `apps/backend/src/prisma/contract.prisma`.

---

## Gap audit (what is missing or incomplete today)

Found by reading the code and docs on 2026-11-16. "Security" items are intentionally **not** in this plan (nonce storage/expiry, replay protection, rate limits, CORS lockdown, JWT hygiene). They are listed at the end for the later iteration.

### Broken today

1. **Worker login cannot succeed.** `apps/backend/src/routers/workers.ts` `POST /signup` demands `{ address, nonce, signature }` and verifies the Ed25519 signature, but `apps/workers-frontend/lib/api.ts` `workerSignup` sends only `walletId` with `nonce`/`signature` undefined. Every real worker login gets 400. The worker frontend has no wallet adapter at all. The README and backend README still describe address-only worker signup.
2. **Backend cannot start from a clean install.** `apps/backend/package.json` does not declare `tsx` (used by `dev`), `zod` (imported by `src/types.ts`) or `@solana/web3.js` (imported by both routers); they work only because of hoisting from other workspaces.
3. **Port conflict.** `apps/docs` (unused Turborepo starter) and `apps/user-frontend` both use port 3001, so root `npm run dev` breaks.

### Incomplete features

4. **Vote results are raw rows.** `GET /v1/users/task` returns each option's full `submissions` array; the client counts them. The code has a TODO to return counts. The response also lacks task status, submission count, max submissions and amount, so a customer cannot tell when a task is finished.
5. **No task list.** There is no endpoint to list a customer's tasks; the dashboard makes the customer type a task ID from memory.
6. **Task budget/max votes are not exposed.** The backend accepts `maxSubmissions` and `totalBudget` but `CreateTaskPayload` and the create page do not send them; every task is silently 1 SOL / 100 votes.
7. **Next-task selection is non-deterministic and has side effects.** `apps/backend/src/db.ts` `getNextTask` loads every active task with no ordering, mutates tasks to `COMPLETED` while reading, and when called from inside the submission transaction uses `db` instead of `tx`.
8. **Balances and task capacity are not synchronized.** The submission route reads `pending_amount` then writes `pending_amount + reward`; two concurrent votes on *different* tasks can lose a reward (the `it.todo` in `regressions.test.ts`). It also reads `submission_count` and writes `count + 1` with no lock, so two workers can both take a task's last slot and both be paid.
9. **Duplicate vote is a 500.** The unique `(task_id, worker_id)` violation surfaces as `500 Failed to submit task` instead of a 409.
10. **Payout is a stub.** `POST /v1/workers/payout` writes the placeholder signature `abkdkdkd`, accepts a zero-amount payout, never leaves `PENDING`, never clears `locked_amount`, and on failure inserts a `FAILED` row with a hardcoded 0.01 SOL amount. `PROCESSING`/`DONE` are never used. No payout history endpoint.
11. **Task funding is not verified and signatures can be reused.** `POST /v1/users/task` stores any string as `signature`; the same string creates unlimited tasks. The create page asks the customer to paste a signature by hand even though the wallet is already connected.
12. **Uploads are hardcoded.** Both frontends hardcode the image hosts they will display, so a different bucket or CDN uploads fine and then shows nothing. Bucket `decentralized-fiverr-jp` is a literal in `users.ts`; object keys are `<userId>/<Date.now()>/image.jpg` (parallel uploads in the same millisecond collide; every file is called `.jpg`); the presigned PUT does not pin `Content-Type`.
13. **Config and scripts.** `.env.example` lacks `WORKER_JWT_SECRET`, AWS vars and bucket; `index.ts` hardcodes port 3000 and has no health route; root `check-types` calls a script the frontends name `typecheck`; `npm test -w backend` is a placeholder.
14. **CI runs no backend tests.** `.github/workflows/frontend.yml` only covers the frontends.
15. **Docs are stale** on worker signup, the manual signature flow, and the list of unfinished work.

---

## Global Constraints

- Node `>=24`, npm `11.17.0`, PostgreSQL `>=15`; install with `npm ci --legacy-peer-deps --ignore-scripts`.
- Backend tests are HTTP tests in `apps/tests/backend/*.test.ts`, run with `npm run test:backend:isolated -w tests` (set `PG_BIN` to your PostgreSQL `bin` directory). The runner calls `prisma db init` on a fresh cluster, so contract changes need no migration for tests. The runner forces `PAYMENTS_MODE=simulated` and removes Solana credentials from the environment, so no test can reach an RPC node or a real wallet.
- **The gate.** From Task 2 on, every task ends with `PG_BIN=<pg bin> npm run gate` passing: type-check of every workspace, the isolated backend suite, and both frontend component suites. Browser (Playwright) suites run only in tasks that name them.
- **Existing databases are reset, not migrated.** There is no production data. Several contract changes (unique `Task.signature`, payout columns, mode stamps) are incompatible with rows the old code wrote: duplicate signatures, `abkdkdkd` payouts, permanently locked balances. After Tasks 9 and 12, recreate your development database: `dropdb <name> && createdb <name> && (cd apps/backend && npx prisma db init)`. Task 16 documents this.
- **Money rules.** (1) Read a task counter or worker balance for writing only through `lockTask` / `lockWorker` (Task 8), in the order Task then Worker. (2) A payout's signature is stored before it is broadcast. (3) Refund only on a definite `failed` outcome, never on `unknown`. (4) `PAYMENTS_MODE` is the only payments switch; simulated and chain-backed records never share a database. (5) Row locks are `FOR NO KEY UPDATE`, never `FOR UPDATE`: inserting a `Submission` takes a key-share lock on the Task and Worker rows, and `FOR UPDATE` deadlocks against it (found and proven in Task 8). Nothing may update a key column (`id`, `address`) of Task or Worker under these locks. (6) `POST /v1/workers/payout` must read and write the worker balance only through `lockWorker` (Task 10); today it does not, and a vote landing between its read and write loses a reward.
- After any edit to `apps/backend/src/prisma/contract.prisma`, run `npm run contract:emit -w backend` and commit `contract.json` and `contract.d.ts` with it. For a developer's existing database, apply with `npx prisma db update --db "$DATABASE_URL"` from `apps/backend` (see `apps/backend/.claude/skills/prisma-8/references/migrations.md` § *db update*).
- Prisma 8 ORM is addressed as `db.orm.public.<Model>`; transactions are `db.transaction(async (tx) => …)` and inside them you must use `tx.orm`. Raw SQL is `db.raw.sql\`…\`` (see `references/queries.md` § *A raw-SQL lane*). Never invent `$transaction`, `.stream()` or `db.sql.raw`.
- Lamports are `bigint` in the backend and strings on the wire. 1 SOL = `1_000_000_000` lamports. Default reward per vote stays `10_000_000` lamports (1 SOL / 100 votes) so existing tests keep their numbers.
- Validation failures from Zod keep returning HTTP `411` (existing tests depend on it). New "conflict" cases return `409`. New "nothing to do" cases return `400`. An unverified payment returns `402`. A payout whose outcome is not yet known returns `202`.
- Shared wire types live in `packages/types/src/index.ts` (`@repo/types`). Shared constants live in `packages/config/src/index.ts` (`@repo/config`).
- Frontend component tests mock `@/lib/api` with `vi.mock`; browser tests stub `/v1/**` routes in `apps/tests/frontend/*/e2e/*.spec.ts` and the wallet via `installWallet` in `apps/tests/frontend/shared/browser.ts`. When a wire shape changes, update those stubs in the same task.
- Commit after every task with the message given. Do not commit `.env` files.
- **Devnet checks (Tasks 9, 12, 17).** Simulated tests prove the logic; only devnet proves the chain behaves as the drivers assume, so each chain-facing driver gets a devnet check script in the task that builds it. The scripts are **opt-in and never part of `npm run gate`** (devnet rate-limits and goes down; a flaky gate is worse than none). Each refuses to run unless `SOLANA_RPC_URL` contains `devnet`, reads keys only from the untracked `apps/backend/.env`, and is **run by the user, not an agent** (no agent holds or is given a key). The implementer builds the script and proves it refuses a non-devnet URL; the controller then asks the user to run it and records PASS/FAIL in the ledger. A FAIL blocks the next payment task. One-time setup (see Task 17 § Wallet roles): a throwaway treasury key and a throwaway funded "customer" key, both outside the repo, both airdropped on devnet; scripts need `tsx`, so run them from a real `npm install` checkout.
- Security hardening is out of scope (see § *Deferred security work*).

## Review Focus

Inputs the audit implies but which only the tasks below pin down. Each line names the owning task.

1. A transfer whose confirmation times out must **not** be refunded: funds stay locked, and the next request settles it from the chain without sending a second transfer (Tasks 9, 10).
2. Two workers racing for a task's last slot: exactly one vote is accepted and paid, and the count never exceeds the limit (Task 8).
3. Two payout requests at once, or a vote racing a payout: the balance is paid exactly once and no reward is lost (Task 10).
4. Task creation that fails, or whose response is lost, after the customer has paid: retrying with the same payment returns or creates one task and never charges again (Tasks 12, 13).
5. A payment signature used by another customer is refused with `409`, in simulated and solana mode (Task 12).
6. A results request for a task with zero votes returns every option with `voteCount: 0` and `totalVotes: 0` (Task 4); a worker with nothing left to vote on gets `404` and reading never changes a task (Task 7).

---

## Phase 1 — Make the backend honest and runnable

### Task 1: Declare backend dependencies, env, port and health route

**Model:** implementer `sonnet` · reviewer `opus`

**Files:**
- Modify: `apps/backend/package.json`
- Modify: `apps/backend/.env.example`
- Modify: `apps/backend/src/index.ts`
- Create: `apps/backend/src/app.ts`
- Modify: `apps/tests/backend/isolated-server.ts`
- Modify: `apps/tests/scripts/backend-isolated.mjs`
- Create: `apps/tests/backend/health.test.ts`
- Modify: `package-lock.json`

**Interfaces:**
- Produces: `export interface AppDeps {}` (empty for now; Tasks 10 and 12 add the payment drivers) and `createApp(overrides: Partial<AppDeps> = {}): express.Express` in `apps/backend/src/app.ts` that mounts JSON parsing, CORS, the bigint JSON replacer, `/v1/users`, `/v1/workers` and `GET /health`. `index.ts` becomes `createApp().listen(Number(process.env.PORT ?? 3000))`. The isolated test server imports `createApp` instead of rebuilding the app by hand.
- Produces: `GET /health` → `200 { "status": "ok" }`.

- [ ] **Step 1: Write the failing test**

```ts
// apps/tests/backend/health.test.ts
import { describe, it, expect } from "vitest";
import axios from "axios";

const API_URL = process.env.API_URL || "http://localhost:3000/v1";
const ROOT = API_URL.replace(/\/v1$/, "");

describe("Health", () => {
  it("GET /health returns status ok", async () => {
    const res = await axios.get(`${ROOT}/health`, { validateStatus: () => true });
    expect(res.status).toBe(200);
    expect(res.data).toEqual({ status: "ok" });
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `PG_BIN=<your pg bin> npm run test:backend:isolated -w tests -- health.test.ts`
Expected: FAIL, status 404.

- [ ] **Step 3: Create `apps/backend/src/app.ts` exporting `createApp()`**

Move everything from `index.ts` except `listen` into it. Use `app.set("json replacer", …)` for bigint (the pattern already in `isolated-server.ts`) instead of patching `BigInt.prototype`. Add `app.get("/health", (_req, res) => res.json({ status: "ok" }))`.

- [ ] **Step 4: Rewrite `apps/backend/src/index.ts`**

```ts
import { createApp } from "./app";
const port = Number(process.env.PORT ?? 3000);
createApp().listen(port, () => console.log(`backend listening on ${port}`));
```

- [ ] **Step 5: Point `apps/tests/backend/isolated-server.ts` at `createApp`**

Replace the hand-built `express()` block with `const { createApp } = await import("../../backend/src/app"); const app = createApp();`. Keep the `db.close()` teardown.

- [ ] **Step 6: Declare dependencies and env**

In `apps/backend/package.json` add to `dependencies`: `"zod": "^3.25.76"`, `"@solana/web3.js": "^1.99.0"`; to `devDependencies`: `"tsx": "^4.20.0"`. Run `npm install --legacy-peer-deps --ignore-scripts` from the root and commit the lockfile.

Replace `apps/backend/.env.example` with:

```sh
# PostgreSQL >= 15
DATABASE_URL="postgresql://user:password@localhost:5432/decentralized_fiverr"
PORT=3000

# Separate secrets for the two portals
JWT_SECRET=""
WORKER_JWT_SECRET=""

# S3 uploads
AWS_ACCESS_KEY_ID=""
AWS_SECRET_ACCESS_KEY=""
AWS_REGION="ap-south-1"
S3_BUCKET="decentralized-fiverr-jp"
# Public base URL for uploaded images (CloudFront or the bucket URL)
PUBLIC_IMAGE_BASE_URL="https://d3bjd59ge2rr0k.cloudfront.net"

# Payments (Phases 4 and 5). ONE switch controls both customer funding checks
# and worker payouts, so simulated money can never be paid out as real SOL.
PAYMENTS_MODE="simulated"        # simulated | solana
SOLANA_RPC_URL="https://api.devnet.solana.com"
# solana mode only: base58 secret key of the single treasury wallet. Customers
# pay task budgets INTO it and worker payouts are sent FROM it.
TREASURY_WALLET_SECRET_KEY=""
```

- [ ] **Step 6b: Pin the test runner to simulated payments**

In `apps/tests/scripts/backend-isolated.mjs`, add `PAYMENTS_MODE: "simulated"` to the `env` object and, right after it is built, `delete env.SOLANA_RPC_URL; delete env.TREASURY_WALLET_SECRET_KEY;`. The runner inherits your shell environment; without this, exported devnet settings would make tests contact an RPC node or attempt real payouts once Phases 4 and 5 land.

- [ ] **Step 7: Run the whole isolated suite**

Run: `PG_BIN=<your pg bin> npm run test:backend:isolated -w tests`
Expected: all existing tests PASS plus the health test.

- [ ] **Step 8: Commit**

```bash
git add apps/backend apps/tests/backend package-lock.json
git commit -m "chore(backend): declare deps, env example, createApp and /health"
```

### Task 2: Remove the port conflict and align root scripts

**Model:** implementer `haiku` · reviewer `sonnet`

**Files:**
- Delete: `apps/docs/` (entire directory)
- Modify: `apps/user-frontend/package.json`, `apps/workers-frontend/package.json` (add `"check-types": "npm run typecheck"`)
- Modify: `apps/backend/package.json` (`"check-types": "tsc --noEmit"`, `"test": "echo 'backend tests live in apps/tests: npm run test:backend:isolated -w tests' && exit 0"`)
- Modify: `package.json` (root): add `"test:backend": "npm run test:backend:isolated -w tests"` and `"gate": "npm run check-types && npm run test:backend && npm run test:frontend:user -w tests && npm run test:frontend:worker -w tests"`
- Modify: `package-lock.json`

**Interfaces:**
- Produces: `npm run check-types` at the root succeeds via Turbo for backend, both frontends and `@repo/types`.
- Produces: `npm run gate`, the single command every later task must pass (needs `PG_BIN` set).

- [ ] **Step 1: Verify the failure**

Run: `npm run check-types`
Expected: Turbo reports no `check-types` script for the frontends (or skips them) and the backend has none.

- [ ] **Step 2: Delete `apps/docs` and add the scripts above**

Run `git rm -r apps/docs`. Then edit the three manifests and the root manifest. Run `npm install --legacy-peer-deps --ignore-scripts` to refresh the lockfile.

- [ ] **Step 3: Verify**

Run: `npm run check-types`
Expected: every workspace listed passes (backend, user-frontend, workers-frontend, @repo/types).

Run: `npm run dev` for ten seconds and stop it.
Expected: ports 3000, 3001 and 3002 start with no `EADDRINUSE`.

Run: `PG_BIN=<pg bin> npm run gate`
Expected: PASS.

- [ ] **Step 4: Commit**

```bash
git add -A
git commit -m "chore: drop unused docs app, align check-types and test scripts"
```

---

## Phase 2 — Worker wallet login that works

### Task 3: Worker frontend signs the nonce with a wallet

**Model:** implementer `sonnet` (escalate to `opus` after two failed attempts) · reviewer `opus`

**Files:**
- Modify: `apps/workers-frontend/package.json` (add `@solana/wallet-adapter-base ^0.9.28`, `@solana/wallet-adapter-react ^0.15.40`, `@solana/wallet-adapter-react-ui ^0.9.40`, `@solana/web3.js ^1.99.0`, `bs58 ^6.0.0`, same versions as `apps/user-frontend/package.json`)
- Create: `apps/workers-frontend/components/Providers.tsx` — a `"use client"` component that wraps `children` in `ConnectionProvider` / `WalletProvider autoConnect` / `WalletModalProvider` / `WorkerAuthProvider`, with the endpoint, empty wallet list and `onError` filter copied from `apps/user-frontend/app/(root)/layout.tsx`
- Modify: `apps/workers-frontend/app/layout.tsx` — stays a **server** component (it exports `metadata` and loads the font, which a client component cannot do); it only swaps `<WorkerAuthProvider>` for `<Providers>`
- Modify: `package-lock.json`
- Modify: `apps/workers-frontend/lib/api.ts`
- Modify: `apps/workers-frontend/contexts/WorkerAuthContext.tsx`
- Modify: `apps/workers-frontend/app/(auth)/login/page.tsx`
- Create: `apps/workers-frontend/components/WalletButton.tsx` (copy of the customer one: SSR-safe `WalletMultiButton`)
- Modify: `apps/workers-frontend/next.config.ts` only if the build needs the same `transpilePackages`/fallbacks the customer app has.
- Test: `apps/tests/frontend/worker/components/login.test.tsx`, `apps/tests/frontend/worker/components/auth.test.tsx`, `apps/tests/frontend/worker/e2e/journeys.spec.ts`, `apps/tests/frontend/worker/e2e/route-guard.spec.ts`

**Interfaces:**
- Consumes: backend `GET /v1/workers/nonce → { nonce }` and `POST /v1/workers/signup { address, nonce, signature } → { token }` (unchanged).
- Produces: `workerSignup(payload: { address: string; nonce: string; signature: string }): Promise<WorkerSignupResponse>` in `lib/api.ts` (drop `walletId`). `WorkerAuthContext.login(): Promise<boolean>` takes no argument; it reads `publicKey` and `signMessage` from `useWallet()`, fetches the nonce, signs `new TextEncoder().encode(nonce)`, base58-encodes the signature, calls `workerSignup`. Error copy when no wallet: `"Connect your wallet first"`. The login page shows `WalletButton` and a button `"Sign In with Wallet"`, disabled until connected.

- [ ] **Step 1: Write the failing component tests**

Replace `login.test.tsx` body with a test that mocks `@solana/wallet-adapter-react`'s `useWallet` and `@/lib/api`:

```tsx
it("signs the nonce and stores the token", async () => {
  const signMessage = vi.fn(async () => new Uint8Array(64).fill(7));
  useWalletMock.mockReturnValue({ connected: true, publicKey: { toBase58: () => "WorkerPubKey111" }, signMessage, disconnect: vi.fn() });
  getWorkerNonce.mockResolvedValue("nonce-abc");
  workerSignup.mockResolvedValue({ token: "jwt-1" });
  render(<WorkerAuthProvider><LoginPage /></WorkerAuthProvider>);
  await userEvent.click(screen.getByRole("button", { name: "Sign In with Wallet" }));
  await waitFor(() => expect(localStorage.getItem("dw_token")).toBe("jwt-1"));
  expect(signMessage).toHaveBeenCalledWith(new TextEncoder().encode("nonce-abc"));
  expect(workerSignup).toHaveBeenCalledWith({ address: "WorkerPubKey111", nonce: "nonce-abc", signature: expect.any(String) });
});

it("disables sign-in until a wallet is connected", () => {
  useWalletMock.mockReturnValue({ connected: false, publicKey: null, signMessage: undefined, disconnect: vi.fn() });
  render(<WorkerAuthProvider><LoginPage /></WorkerAuthProvider>);
  expect(screen.getByRole("button", { name: "Sign In with Wallet" })).toBeDisabled();
});
```

Update `auth.test.tsx` so every `login("address")` call becomes `login()` with the same `useWallet` mock; assertions on token/logout behavior stay as they are.

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npm run test:frontend:worker -w tests`
Expected: FAIL (`getWorkerNonce` never called; button not found).

- [ ] **Step 3: Implement the wallet flow**

Install the deps (`npm install --legacy-peer-deps --ignore-scripts` after editing the manifest). Write `Providers.tsx`, the one-line `layout.tsx` change, `WalletButton.tsx`, `api.ts`, `WorkerAuthContext.tsx`, and the login page per the Interfaces block. Mirror the customer `AuthContext` for the invalidate-on-disconnect behavior (clear `dw_token` when the wallet disconnects or changes address).

- [ ] **Step 4: Run component tests, typecheck and lint**

Run: `npm run test:frontend:worker -w tests && npm run typecheck -w workers-frontend && npm run lint -w workers-frontend`
Expected: PASS.

- [ ] **Step 5: Update the browser tests**

In `apps/tests/frontend/worker/e2e/journeys.spec.ts` and `route-guard.spec.ts`, replace typing an address with `installWallet(context)` + `connectWallet(page)` from `../../shared/browser` (already used by the customer e2e). Add a `/v1/workers/nonce` stub returning `{ nonce: "e2e-nonce" }`. The `/v1/workers/signup` stub must assert the posted body has `address`, `nonce === "e2e-nonce"` and a non-empty `signature`.

Run: `npm run build -w workers-frontend && npm run test:e2e:worker -w tests -- --project=chromium`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add apps/workers-frontend apps/tests/frontend/worker package-lock.json
git commit -m "feat(workers-frontend): wallet-signed login matching the backend contract"
```

---

## Phase 3 — Tasks and voting done properly

### Task 4: Results endpoint returns counts and task state

**Model:** implementer `sonnet` · reviewer `opus`

**Files:**
- Modify: `apps/backend/src/routers/users.ts` (`GET /task`)
- Create: `apps/backend/src/services/taskResults.ts`
- Modify: `packages/types/src/index.ts`
- Modify: `apps/user-frontend/lib/api.ts` (`getTaskResults` returns `data` as is; delete `TaskResultsWire` mapping)
- Modify: `apps/user-frontend/components/TaskResults.tsx`, `apps/user-frontend/app/(root)/dashboard/task/[taskId]/page.tsx` (show title, status badge, `submissionCount / maxSubmissions`)
- Test: `apps/tests/backend/users.test.ts`, `apps/tests/backend/regressions.test.ts`, `apps/tests/frontend/user/components/results-contract.test.ts`, `results.test.tsx`, `results-page.test.tsx`, `apps/tests/frontend/user/e2e/journeys.spec.ts`

**Interfaces:**
- Produces: `getTaskResults(taskId: number): Promise<TaskResultsResponse | null>` in `services/taskResults.ts`.
- Produces wire shape (replace `OptionWithSubmissions`/`TaskResultsResponse` in `@repo/types`):

```ts
export type TaskStatus = "ACTIVE" | "COMPLETED" | "EXHAUSTED";
export interface OptionResult { id: number; image_url: string; task_id: number; voteCount: number; }
export interface TaskResultsResponse {
  taskId: number; title: string; status: TaskStatus;
  submissionCount: number; maxSubmissions: number;
  /** lamports as string */ amount: string;
  totalVotes: number; options: OptionResult[];
}
```

- [ ] **Step 1: Write the failing backend test** (in `users.test.ts`, replacing the "happy path: returns task and options array" case)

```ts
it('GET /users/task — returns counts, status and totals; zero votes gives voteCount 0 for every option', async () => {
  const res = await http.get(`${API_URL}/users/task`, { params: { taskId }, headers: auth(userToken) });
  expect(res.status).toBe(200);
  expect(res.data).toMatchObject({
    taskId, title: expect.any(String), status: 'ACTIVE',
    submissionCount: 0, maxSubmissions: 100, amount: '1000000000', totalVotes: 0,
  });
  expect(res.data.options).toHaveLength(2);
  for (const option of res.data.options) {
    expect(option).toEqual({ id: expect.any(Number), image_url: expect.any(String), task_id: taskId, voteCount: 0 });
    expect(option).not.toHaveProperty('submissions');
  }
});
```

In `regressions.test.ts`, change the duplicate-vote assertion to `expect(detail.data.totalVotes).toBe(1)` and the `task()` helper to read `detail.data.options[0].id` (unchanged).

- [ ] **Step 2: Run to verify failure**

Run: `PG_BIN=<pg bin> npm run test:backend:isolated -w tests -- users.test.ts`
Expected: FAIL on `totalVotes`/`voteCount`.

- [ ] **Step 3: Implement `getTaskResults`**

Load the task with `.first()`, the options with `.include("submissions")` (or a `groupBy` on `Submission` by `option_id` with `count`, see `references/queries-postgres.md`), map to `voteCount`, sum `totalVotes`. The router keeps the 404 / 403 checks and returns the service result.

- [ ] **Step 4: Run backend suite**

Run: `PG_BIN=<pg bin> npm run test:backend:isolated -w tests`
Expected: PASS.

- [ ] **Step 5: Update frontend tests then code**

In `results-contract.test.ts` assert `getTaskResults` returns the server body unchanged. In `results.test.tsx` render `TaskResults` with `options: [{ …, voteCount: 2 }, { …, voteCount: 0 }]` and `totalVotes: 2`, expecting `"100% (2 votes)"` and `"0% (0 votes)"`. In `results-page.test.tsx` expect the status badge text `"Active"` and the counter `"0 / 100 votes"`. Update the e2e `/v1/users/task` stub to the new shape. Then change `TaskResults` to take `{ options: OptionResult[]; totalVotes: number }` and the page to show title, status and counter.

Run: `npm run test:frontend:user -w tests && npm run typecheck -w user-frontend && npm run lint -w user-frontend && npm run test:e2e:user -w tests -- --project=chromium`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add apps/backend packages/types apps/user-frontend apps/tests
git commit -m "feat(tasks): results endpoint returns vote counts and task state"
```

### Task 5: Customers can list their tasks

**Model:** implementer `sonnet` · reviewer `opus`

**Files:**
- Modify: `apps/backend/src/routers/users.ts` (add `GET /tasks`)
- Modify: `packages/types/src/index.ts`
- Modify: `apps/user-frontend/lib/api.ts` (`listTasks(): Promise<TaskListResponse>`)
- Modify: `apps/user-frontend/hooks/useTasks.ts` (`fetchTaskList`)
- Modify: `apps/user-frontend/app/(root)/dashboard/page.tsx` (render list above the ID form)
- Test: `apps/tests/backend/users.test.ts`, `apps/tests/frontend/user/components/dashboard.test.tsx`, `apps/tests/frontend/user/e2e/journeys.spec.ts`

**Interfaces:**
- Produces: `GET /v1/users/tasks` (customer JWT) → `200 { tasks: TaskSummary[] }`, newest first (`id` descending).

```ts
export interface TaskSummary { id: number; title: string; status: TaskStatus; submissionCount: number; maxSubmissions: number; amount: string; }
export interface TaskListResponse { tasks: TaskSummary[]; }
```

- [ ] **Step 1: Write the failing backend tests**

```ts
it('GET /users/tasks — returns only the caller\'s tasks, newest first', async () => {
  const other = await signupUser();
  const foreign = await createTask(other.token);   // helper already in this file
  const first = await createTask(userToken);
  const second = await createTask(userToken);
  const res = await http.get(`${API_URL}/users/tasks`, { headers: auth(userToken) });
  expect(res.status).toBe(200);
  const ids = res.data.tasks.map((t: { id: number }) => t.id);
  expect(ids.slice(0, 2)).toEqual([second, first]);
  expect(ids).not.toContain(foreign);              // another customer's task must never appear
  const mine = await Promise.all(ids.map((id: number) =>
    http.get(`${API_URL}/users/task`, { params: { taskId: id }, headers: auth(userToken) })));
  expect(mine.every((r) => r.status === 200)).toBe(true);   // every listed task passes the ownership check
  expect(res.data.tasks[0]).toEqual({ id: second, title: expect.any(String), status: 'ACTIVE', submissionCount: 0, maxSubmissions: 100, amount: '1000000000' });
});
it('GET /users/tasks — no auth header: returns 401', async () => {
  expect((await http.get(`${API_URL}/users/tasks`)).status).toBe(401);
});
```

- [ ] **Step 2: Run to verify failure** — Expected: 404 from Express.

- [ ] **Step 3: Implement the route** with `db.orm.public.Task.where({ user_id }).orderBy((t) => t.id.desc()).all()` mapped to `TaskSummary`.

- [ ] **Step 4: Run backend suite** — Expected: PASS.

- [ ] **Step 5: Frontend test, then UI**

In `dashboard.test.tsx` mock `listTasks` to resolve two summaries and expect two links to `/dashboard/task/<id>` with the title and `"3 / 100 votes"` text, plus the empty state `"No tasks yet."` when the list is empty. Add a `/v1/users/tasks` stub to the e2e journey. Implement.

Run: `npm run test:frontend:user -w tests && npm run typecheck -w user-frontend && npm run lint -w user-frontend`
Expected: PASS.

- [ ] **Step 6: Commit** — `git commit -m "feat(tasks): list a customer's tasks on the dashboard"`

### Task 6: Budget and vote limit are first-class task inputs

**Model:** implementer `sonnet` · reviewer `opus`

**Files:**
- Modify: `apps/backend/src/types.ts` (`createTaskInput`: `maxSubmissions` int 1..1000 default 100; `totalBudgetSol` number from 0.001 to 100, default 1; drop `totalBudget`)
- Modify: `apps/backend/src/routers/users.ts` (`POST /task`: `amount = BigInt(Math.round(totalBudgetSol * LAMPORTS_PER_SOL))`, `reward_per_vote = amount / BigInt(maxSubmissions)`; reject with `411` when the reward would be `0n`)
- Modify: `packages/types/src/index.ts` (`CreateTaskPayload` gains `maxSubmissions?: number; totalBudgetSol?: number`)
- Modify: `apps/user-frontend/app/(root)/dashboard/create/page.tsx`, `apps/user-frontend/hooks/useTasks.ts`, `apps/user-frontend/lib/task-input.ts` (`parseBudgetSol`, `parseMaxVotes` validators)
- Test: `apps/tests/backend/users.test.ts`, `apps/tests/backend/workers.test.ts`, `apps/tests/frontend/user/components/uploads.test.tsx`

**Interfaces:**
- Rounding: `reward_per_vote = floor(amount / max_submissions)`. Any remainder is never paid to workers and stays with the platform. With the limits above the reward is always at least 1000 lamports.
- Produces: `POST /v1/users/task` body `{ options, signature, title?, maxSubmissions?, totalBudgetSol? }`. Defaults keep `amount = 1000000000`, `reward_per_vote = 10000000`.

- [ ] **Step 1: Write the failing backend tests**

```ts
it('POST /users/task — custom budget and max votes set reward_per_vote', async () => {
  const id = await createTask(userToken, { totalBudgetSol: 0.5, maxSubmissions: 10 });
  const res = await http.get(`${API_URL}/users/task`, { params: { taskId: id }, headers: auth(userToken) });
  expect(res.data).toMatchObject({ amount: '500000000', maxSubmissions: 10 });
});
it('POST /users/task — out-of-range vote limit or budget: 411', async () => {
  for (const extra of [{ maxSubmissions: 0 }, { maxSubmissions: 1001 }, { totalBudgetSol: 0.0009 }, { totalBudgetSol: 100.1 }]) {
    const res = await http.post(`${API_URL}/users/task`, { ...validBody(), ...extra }, { headers: auth(userToken) });
    expect(res.status).toBe(411);
  }
});
```

Also add a worker-side assertion in `workers.test.ts`: a vote on a task created with `{ totalBudgetSol: 0.5, maxSubmissions: 10 }` credits `pendingAmount: "50000000"`.

- [ ] **Step 2: Run to verify failure** — Expected: amount stays `1000000000`.

- [ ] **Step 3: Implement** the Zod schema and router changes.

- [ ] **Step 4: Run backend suite** — Expected: PASS.

- [ ] **Step 5: Frontend** — add "Budget (SOL)" (default `1`) and "Number of votes" (default `100`) inputs to the create page; `submitTask` forwards them. Test in `uploads.test.tsx`: `createTask` is called with `{ maxSubmissions: 25, totalBudgetSol: 0.5 }` after the user edits the inputs, and an invalid budget (`"abc"`, `0`) shows `"Enter a budget between 0.001 and 100 SOL."`.

Run: `npm run test:frontend:user -w tests && npm run typecheck -w user-frontend && npm run lint -w user-frontend`
Expected: PASS.

- [ ] **Step 6: Commit** — `git commit -m "feat(tasks): budget and vote limit inputs"`

### Task 7: Deterministic, side-effect-free next task

**Model:** implementer `sonnet` · reviewer `opus`

**Files:**
- Modify: `apps/backend/src/db.ts` → rename to `apps/backend/src/services/nextTask.ts`
- Modify: `apps/backend/src/routers/workers.ts` (imports; pass `tx` inside the submission transaction)
- Test: `apps/tests/backend/workers.test.ts`

**Interfaces:**
- Produces: `getNextTask(client: Pick<typeof db, "orm">, workerId: number): Promise<TaskWithOptions>` — lowest `id` among tasks with `done: false`, `status: "ACTIVE"` and no submission by this worker; no writes. Works with `db` or a transaction `tx`.

- [ ] **Step 1: Write the failing test**

```ts
it('GET /workers/nextTask — reading is repeatable and changes nothing', async () => {
  const user = await signupUser();
  const worker = await signupWorker();
  await createTask(user.token);
  const before = await http.get(`${API_URL}/users/tasks`, { headers: auth(user.token) });
  const reads = await Promise.all([1, 2, 3].map(() => http.get(`${API_URL}/workers/nextTask`, { headers: auth(worker.token) })));
  expect(new Set(reads.map((r) => r.data.task.id)).size).toBe(1);        // same task every time
  const after = await http.get(`${API_URL}/users/tasks`, { headers: auth(user.token) });
  expect(after.data).toEqual(before.data);                               // no status or counter moved
});

it('GET /workers/nextTask — serves tasks oldest first and ends with 404', async () => {
  const user = await signupUser();
  const worker = await signupWorker();
  const a = await createTask(user.token);
  const b = await createTask(user.token);
  // Older tasks from other tests share the database, so assert ordering, not absolute ids.
  const seen: number[] = [];
  for (;;) {
    const res = await http.get(`${API_URL}/workers/nextTask`, { headers: auth(worker.token) });
    if (res.status === 404) break;
    expect(res.status).toBe(200);
    if (seen.length) expect(res.data.task.id).toBeGreaterThan(seen[seen.length - 1]);
    seen.push(res.data.task.id);
    await vote(worker.token, res.data.task);          // helper: POST /workers/submission on options[0]
  }
  expect(seen).toContain(a.taskId);
  expect(seen).toContain(b.taskId);
  expect(seen.indexOf(a.taskId)).toBeLessThan(seen.indexOf(b.taskId));
  // Nothing was mutated by reading: the owner's tasks are still ACTIVE with exactly one vote each.
  const list = await http.get(`${API_URL}/users/tasks`, { headers: auth(user.token) });
  for (const t of list.data.tasks) expect(t).toMatchObject({ status: 'ACTIVE', submissionCount: 1 });
});
```

`vote` and `createTask` are small helpers inside `workers.test.ts`; the loop ends with the 404 that Review Focus item 1 requires.

- [ ] **Step 2: Run to verify failure** — Expected: ordering assertion fails intermittently or the file import fails after the rename.

- [ ] **Step 3: Implement** with `.orderBy((t) => t.id.asc()).limit(1)` and `.include("options")`; delete the in-loop `update`. In the submission route call `getNextTask(tx, workerId)` inside the transaction.

- [ ] **Step 4: Run backend suite** — Expected: PASS.

- [ ] **Step 5: Commit** — `git commit -m "fix(workers): deterministic next-task selection without side effects"`

### Task 8: Row locks for votes — task capacity, atomic credit, 409 on duplicate

**Model:** implementer `opus` (effort `high`) · reviewer fresh `opus` (effort `high`)

**Files:**
- Create: `apps/backend/src/services/locks.ts`
- Modify: `apps/backend/src/routers/workers.ts` (`POST /submission`)
- Create: `apps/tests/backend/helpers/locks.ts`
- Create: `apps/tests/backend/concurrency.test.ts`
- Modify: `apps/tests/backend/regressions.test.ts`, `apps/tests/backend/workers.test.ts`

**Interfaces:**
- Produces, in `services/locks.ts`. From this task on, these are the **only** way a task counter or a worker balance is read for writing, in every route and service:

```ts
/** SELECT … FROM "Task" WHERE id = $1 FOR NO KEY UPDATE. Returns the fresh row, or null. */
export async function lockTask(tx: Tx, taskId: number): Promise<TaskRow | null>;
/** SELECT … FROM "Worker" WHERE id = $1 FOR NO KEY UPDATE. Returns the fresh row, or null. */
export async function lockWorker(tx: Tx, workerId: number): Promise<WorkerRow | null>;
```

- Lock order is always **Task, then Worker**. Never take them the other way round (deadlock).
- Spelling: use the raw lane inside the transaction (`references/queries.md` § *A raw-SQL lane*, run with `tx.query(plan)`). If this Prisma version cannot bind the raw lane to a transaction, take the same row lock with an ORM `update` that rewrites an immutable column to its current value (`Worker.address`, `Task.user_id`), then read the row with `tx.orm`. Under PostgreSQL's default READ COMMITTED level both give a fresh, exclusive view. The tests below decide which spelling works.
- `POST /v1/workers/submission` inside one transaction: `lockTask` → reject if missing, `done`, not `ACTIVE`, or `submission_count >= max_submissions` (`400 { message: "Task already completed" }`) → reject if this worker already has a submission for the task (`409 { message: "Already voted on this task" }`, also mapped from a unique violation) → insert submission → `lockWorker` → write `pending_amount + reward_per_vote` → write `submission_count + 1` and completion flags → `getNextTask(tx, workerId)`.
- Produces test helpers (isolated runner only, they need `DATABASE_URL`):

```ts
/** Opens its own connection, BEGIN, SELECT 1 FROM <table> WHERE id = $1 FOR UPDATE. */
export async function holdRowLock(table: "Task" | "Worker", id: number): Promise<{ release(): Promise<void> }>;
/** Polls pg_stat_activity until `count` backends have wait_event_type = 'Lock'. Throws after timeoutMs. */
export async function waitForBlockedQueries(count: number, timeoutMs?: number): Promise<void>;
export async function workerIdByAddress(address: string): Promise<number>;
```

These make concurrency tests deterministic: the test holds the row lock, fires the requests, waits until every one of them is provably blocked on that lock, then releases. No reliance on scheduling luck.

- [ ] **Step 1: Write the failing tests** in `concurrency.test.ts` (wrapped in `describe.skipIf(process.env.DF_ISOLATED_TEST !== "1")`)

```ts
it("two votes by one worker on DIFFERENT tasks are both credited", async () => {
  const user = await signupUser();
  const worker = await signupWorker();
  const inputs = [await task(user.token), await task(user.token)];
  const lock = await holdRowLock("Worker", await workerIdByAddress(worker.walletId));
  const pending = inputs.map((input) =>
    http.post(`${API_URL}/workers/submission`, input, { headers: headers(worker.token) }));
  await waitForBlockedQueries(2);
  await lock.release();
  expect((await Promise.all(pending)).map((r) => r.status)).toEqual([200, 200]);
  const balance = await http.get(`${API_URL}/workers/balance`, { headers: headers(worker.token) });
  expect(balance.data.pendingAmount).toBe("20000000");
});

it("when one slot remains, exactly one of two workers is accepted and paid", async () => {
  const user = await signupUser();
  const [w1, w2] = [await signupWorker(), await signupWorker()];
  const input = await task(user.token, undefined, { maxSubmissions: 1, totalBudgetSol: 0.01 });
  const lock = await holdRowLock("Task", input.taskId);
  const pending = [w1, w2].map((w) =>
    http.post(`${API_URL}/workers/submission`, { taskId: input.taskId, optionId: input.optionId }, { headers: headers(w.token) }));
  await waitForBlockedQueries(2);
  await lock.release();
  const results = await Promise.all(pending);
  expect(results.map((r) => r.status).sort()).toEqual([200, 400]);
  expect(results.find((r) => r.status === 400)!.data).toEqual({ message: "Task already completed" });
  const detail = await http.get(`${API_URL}/users/task`, { params: { taskId: input.taskId }, headers: headers(user.token) });
  expect(detail.data).toMatchObject({ status: "COMPLETED", submissionCount: 1, totalVotes: 1 });
  const balances = await Promise.all([w1, w2].map((w) => http.get(`${API_URL}/workers/balance`, { headers: headers(w.token) })));
  expect(balances.map((b) => b.data.pendingAmount).sort()).toEqual(["0", "10000000"]);
});
```

Extend the `task()` helper in `regressions.test.ts` with an optional third argument merged into the request body, and export it for `concurrency.test.ts`. Delete the `it.todo` about different tasks. Change duplicate-vote expectations: `regressions.test.ts` → `[200, 409, 409, 409]`; `workers.test.ts` "duplicate submission" → `409` with `{ message: "Already voted on this task" }`.

- [ ] **Step 2: Run to verify failure**

Run: `PG_BIN=<pg bin> npm run test:backend:isolated -w tests -- concurrency.test.ts regressions.test.ts`
Expected: FAIL. The first test reports `"10000000"`, the second reports `[200, 200]`, the duplicate case reports 500.

- [ ] **Step 3: Implement** `services/locks.ts` and rewrite the submission transaction in the order given under Interfaces. Remove the unlocked `Worker.where().first()` + `update` pair and the unlocked task re-read.

- [ ] **Step 4: Run the gate** — `npm run gate`. Expected: PASS.

- [ ] **Step 5: Commit** — `git commit -m "fix(workers): row locks for task capacity and reward credit, 409 on duplicate votes"`

---

## Phase 4 — Payouts that finish

### Task 9: Payout contract changes and the `Payer` driver

**Model:** implementer `opus` (effort `high`) · reviewer fresh `opus` (effort `high`)

**Files:**
- Modify: `apps/backend/src/prisma/contract.prisma`
- Regenerate: `apps/backend/src/prisma/contract.json`, `contract.d.ts` (`npm run contract:emit -w backend`)
- Create: `apps/backend/src/solana/payer.ts`
- Create: `apps/backend/scripts/devnet-payer-check.ts`; Modify: `apps/backend/package.json` (`"devnet:payer": "tsx scripts/devnet-payer-check.ts"`)
- Modify: `apps/backend/.env.example` (commented, empty `DEVNET_CHECK_RECIPIENT=` and `DEVNET_CUSTOMER_SECRET_KEY=` entries with a one-line note: devnet check scripts only; never a mainnet key)
- Test: `apps/tests/backend/payer.test.ts` (unit test, no HTTP, no network)

**Interfaces:**
- Contract changes:

```prisma
enum PaymentsMode {
  SIMULATED
  SOLANA
}

model Worker {
  id             Int          @id @default(autoincrement())
  address        String       @unique
  pending_amount BigInt       @default(0)
  locked_amount  BigInt       @default(0)
  paid_amount    BigInt       @default(0)
  submissions    Submission[]
  payouts        Payouts[]
}

model Payouts {
  id                      Int          @id @default(autoincrement())
  worker_id               Int
  worker                  Worker       @relation(fields: [worker_id], references: [id])
  status                  TrxnStatus
  amount                  BigInt
  mode                    PaymentsMode @default(SIMULATED)
  signature               String?
  last_valid_block_height BigInt?
  failure_reason          String?
}
```

- The key idea: **a transfer error is not a transfer failure.** A confirmation can time out after the transaction was broadcast. So the driver separates three moments, and the transaction's identity (its signature) is known *before* anything is broadcast:

```ts
export type PaymentsMode = "simulated" | "solana";
export type TransferOutcome =
  | { status: "confirmed" }
  | { status: "failed"; reason: string }     // definite: nothing was or ever will be paid
  | { status: "unknown"; reason: string };   // may still land; never refund on this
export interface PreparedTransfer { signature: string; lastValidBlockHeight: bigint; serialized: Uint8Array; }
export type SimulatedBehavior = "confirm" | "fail" | "unknown-landed" | "unknown-lost";

export interface Payer {
  readonly mode: PaymentsMode;
  /** Treasury address. "simulated-treasury" in simulated mode. */
  readonly address: string;
  /** Builds and signs. Broadcasts nothing. A throw here means nothing was sent. */
  prepare(input: { to: string; lamports: bigint; simulate?: SimulatedBehavior }): Promise<PreparedTransfer>;
  /** Broadcasts and waits. Never throws: every error becomes an outcome. */
  submit(prepared: PreparedTransfer): Promise<TransferOutcome>;
  /** Asks the chain what happened to an earlier signature. Never throws. */
  check(input: { signature: string; lastValidBlockHeight: bigint }): Promise<TransferOutcome>;
}
export class SimulatedPayer implements Payer {}
export class SolanaPayer implements Payer {}   // constructor(rpcUrl: string, secretKeyBase58: string)
export function createPayerFromEnv(env?: NodeJS.ProcessEnv): Payer;
```

- `SimulatedPayer`: signature is `simulated-<behavior>-<uuid>` (behavior defaults to `confirm`), `lastValidBlockHeight` is `0n`. The behavior is read back from the signature, so the payer is stateless:

| behavior | `submit` | later `check` |
| --- | --- | --- |
| `confirm` | confirmed | confirmed |
| `fail` | failed, `"simulated transfer failure"` | failed, same reason |
| `unknown-landed` | unknown, `"simulated confirmation timeout"` | confirmed |
| `unknown-lost` | unknown, `"simulated confirmation timeout"` | failed, `"simulated blockhash expired"` |

- `SolanaPayer`:
  - `prepare`: `getLatestBlockhash("confirmed")`; throw `Error("Treasury balance too low")` if `getBalance` is below `lamports + 5000n` (fee reserve); build a `Transaction` with `SystemProgram.transfer`, set `recentBlockhash` and `feePayer`, sign; `signature` is the base58 of the first signature.
  - `submit`: `sendRawTransaction(serialized, { maxRetries: 3 })`. A `SendTransactionError` from preflight means the node refused it and never broadcast → `failed` with its message. Any other throw → `unknown`. After a successful send, call `check` every 2 seconds for up to 60 seconds and return the first `confirmed`/`failed`, else the last `unknown`.
  - `check`: `getSignatureStatuses([signature], { searchTransactionHistory: true })`. Status with `err` → `failed` (`"Transaction failed on chain"`). `confirmationStatus` of `confirmed` or `finalized` → `confirmed`. No status: if `getBlockHeight("confirmed") > lastValidBlockHeight` → `failed` (`"Blockhash expired before the transaction landed"`), else `unknown`. An RPC throw → `unknown`.
- `createPayerFromEnv`: `PAYMENTS_MODE` unset or `"simulated"` → `SimulatedPayer`; `"solana"` requires `SOLANA_RPC_URL` and `TREASURY_WALLET_SECRET_KEY`, else throws `Error("PAYMENTS_MODE=solana requires SOLANA_RPC_URL and TREASURY_WALLET_SECRET_KEY")`; any other value throws `Error("PAYMENTS_MODE must be simulated or solana")`.

- [ ] **Step 1: Write the failing unit tests**

```ts
describe("SimulatedPayer", () => {
  it.each([
    ["confirm", "confirmed", "confirmed"],
    ["fail", "failed", "failed"],
    ["unknown-landed", "unknown", "confirmed"],
    ["unknown-lost", "unknown", "failed"],
  ] as const)("%s: submit is %s, later check is %s", async (simulate, onSubmit, onCheck) => {
    const payer = new SimulatedPayer();
    const prepared = await payer.prepare({ to: "any", lamports: 5n, simulate });
    expect(prepared.signature).toMatch(new RegExp(`^simulated-${simulate}-[0-9a-f-]{36}$`));
    expect((await payer.submit(prepared)).status).toBe(onSubmit);
    expect((await payer.check(prepared)).status).toBe(onCheck);
  });
});

describe("createPayerFromEnv", () => {
  it("defaults to simulated", () => expect(createPayerFromEnv({})).toBeInstanceOf(SimulatedPayer));
  it("solana mode requires its env", () =>
    expect(() => createPayerFromEnv({ PAYMENTS_MODE: "solana" })).toThrow(/requires SOLANA_RPC_URL and TREASURY_WALLET_SECRET_KEY/));
  it("rejects unknown modes", () =>
    expect(() => createPayerFromEnv({ PAYMENTS_MODE: "manual" })).toThrow("PAYMENTS_MODE must be simulated or solana"));
});

describe("SolanaPayer (Connection stubbed with vi.spyOn(Connection.prototype, …))", () => {
  it("prepare signs without broadcasting", async () => {
    // stub getLatestBlockhash → { blockhash, lastValidBlockHeight: 100 }, getBalance → 1_000_000
    const send = vi.spyOn(Connection.prototype, "sendRawTransaction");
    const prepared = await payer.prepare({ to: recipient, lamports: 1000n });
    expect(bs58.decode(prepared.signature)).toHaveLength(64);
    expect(prepared.lastValidBlockHeight).toBe(100n);
    expect(send).not.toHaveBeenCalled();
  });
  it("prepare refuses when the treasury cannot cover amount plus fee", async () => {
    // getBalance → 1000
    await expect(payer.prepare({ to: recipient, lamports: 1000n })).rejects.toThrow("Treasury balance too low");
  });
  it.each([
    [{ confirmationStatus: "confirmed", err: null }, 50, "confirmed"],
    [{ confirmationStatus: "confirmed", err: { InstructionError: [0, "x"] } }, 50, "failed"],
    [null, 101, "failed"],     // no status and the blockhash has expired: it can never land
    [null, 50, "unknown"],     // no status yet and it may still land
  ])("check maps status %j at block height %i to %s", async (status, height, expected) => {
    // stub getSignatureStatuses → { value: [status] }, getBlockHeight → height
    expect((await payer.check({ signature, lastValidBlockHeight: 100n })).status).toBe(expected);
  });
  it("check turns an RPC error into unknown, never a throw", async () => {
    // getSignatureStatuses rejects
    expect((await payer.check({ signature, lastValidBlockHeight: 100n })).status).toBe("unknown");
  });
  it("submit reports a preflight rejection as failed and any other send error as unknown", async () => { /* SendTransactionError → failed; Error("socket hang up") → unknown */ });
});
```

- [ ] **Step 2: Run to verify failure** — `PG_BIN=<pg bin> npm run test:backend:isolated -w tests -- payer.test.ts`. Expected: FAIL, module not found.

- [ ] **Step 3: Edit the contract, emit, implement the payer.** No test may reach the network: every `Connection` method used is stubbed.

- [ ] **Step 4: Run the gate** — `npm run gate`. Expected: PASS (the payout route is unchanged in this task).

- [ ] **Step 5: Devnet payer check (script by the implementer, run by the user).** `devnet-payer-check.ts` builds `SolanaPayer` from `.env` and prints PASS/FAIL for four checks, exiting non-zero on any FAIL; it refuses to run unless `SOLANA_RPC_URL` contains `devnet`:
  1. Treasury balance is at least 0.05 SOL.
  2. `prepare` + `submit` sends 1000 lamports to `DEVNET_CHECK_RECIPIENT` (default: the customer Phantom address in Task 17) with outcome `confirmed`, and `check` on the same signature also reports `confirmed`.
  3. `check` on a freshly generated, never-broadcast signature with `lastValidBlockHeight: 0n` reports `failed` with `"Blockhash expired before the transaction landed"`.
  4. `prepare` for more lamports than the treasury holds throws `"Treasury balance too low"` and broadcasts nothing (the balance is unchanged afterwards).
  A unit test in `payer.test.ts` asserts the script's guard function rejects a non-devnet URL (no network). The user then runs `npm run devnet:payer -w backend`; **Task 10 does not start until the ledger records PASS**.
- [ ] **Step 6: Commit** — `git commit -m "feat(payouts): payout ledger columns and a Payer driver that separates failed from unknown"` (the script and `package.json` entry are in this commit; the devnet run happens after it).

### Task 10: Payout state machine with reconciliation

**Model:** implementer `opus` (effort `high`) · reviewer fresh `opus` (effort `high`)

**Files:**
- Create: `apps/backend/src/services/payouts.ts`
- Create: `apps/backend/scripts/reconcile-payouts.ts`; Modify: `apps/backend/package.json` (`"payouts:reconcile": "tsx scripts/reconcile-payouts.ts"`)
- Modify: `apps/backend/src/routers/workers.ts` (`POST /payout`, `GET /payouts`, `GET /balance`)
- Modify: `apps/backend/src/app.ts` (`AppDeps` gains `payer: Payer`, default `createPayerFromEnv()`; the worker router becomes `createWorkerRouter(deps)`)
- Modify: `packages/types/src/index.ts`
- Modify, **only as far as needed to keep `npm run gate` green** (types and fixtures, no new UI): `apps/workers-frontend/lib/api.ts`, `apps/workers-frontend/contexts/BalanceContext.tsx`, `apps/workers-frontend/components/WorkerNavbar.tsx`, `apps/tests/frontend/worker/components/*.test.tsx`, `apps/tests/frontend/worker/e2e/journeys.spec.ts`
- Create: `apps/tests/backend/helpers/app.ts`
- Test: new `apps/tests/backend/payouts.test.ts`; modify `apps/tests/backend/workers.test.ts`, `regressions.test.ts`, `payout-recovery.test.ts`, `concurrency.test.ts`

**Interfaces:**
- Consumes: `Payer`, `TransferOutcome`, `SimulatedBehavior` (Task 9); `lockWorker` (Task 8).
- Rule that everything else follows from: **a `PROCESSING` payout row always carries a signature, and money is only refunded on a definite `failed`.** A worker has at most one `PROCESSING` payout.
- Produces, in `services/payouts.ts`:

```ts
export class PayoutError extends Error { constructor(message: string, readonly status: 400 | 409) }
export async function requestPayout(deps: { payer: Payer }, workerId: number, simulate?: SimulatedBehavior): Promise<PayoutRecord>;
export async function settlePayout(payoutId: number, outcome: TransferOutcome): Promise<PayoutRecord>;   // idempotent
export async function reconcilePayout(deps: { payer: Payer }, payoutId: number): Promise<PayoutRecord>;
export async function reconcileAllProcessing(deps: { payer: Payer }): Promise<PayoutRecord[]>;           // used by the script
```

`requestPayout` steps:
  1. **Reconcile first.** If the worker has a `PROCESSING` payout, `reconcilePayout` it. If it is still `PROCESSING` afterwards, throw `PayoutError("A payout is already in progress", 409)`. If it settled, return that record and start nothing new.
  2. **Prepare (no lock held, nothing broadcast).** Read `pending_amount`; if `0n` throw `PayoutError("Nothing to pay out", 400)`. `payer.prepare({ to: worker.address, lamports: amount, simulate })`. If `prepare` throws, rethrow as a plain 500: nothing was reserved and nothing was sent.
  3. **Reserve (one transaction).** `lockWorker`; if a `PROCESSING` payout now exists throw the 409; if `pending_amount !== amount` (a vote landed meanwhile) abandon the prepared transfer and go back to step 2, at most 3 times, then throw `PayoutError("Balance changed, try again", 409)`. Otherwise `pending → 0`, `locked += amount`, insert `Payouts { status: PROCESSING, amount, mode, signature, last_valid_block_height }`.
  4. **Broadcast.** `payer.submit(prepared)`. This only happens after step 3 committed, so the signature is always on record first.
  5. **Settle.** `settlePayout(id, outcome)`. If settling throws (database down), swallow and log it and return the row as `PROCESSING`: the next reconcile will finish it. Never refund here.

`settlePayout` (one transaction): `lockWorker`; load the payout; if its status is not `PROCESSING`, return it unchanged. `confirmed` → `DONE`, `locked -= amount`, `paid_amount += amount`. `failed` → `FAILED`, `failure_reason`, `locked -= amount`, `pending += amount`. `unknown` → no change.

`reconcilePayout`: if `PROCESSING`, `payer.check({ signature, lastValidBlockHeight })` then `settlePayout`.

- Wire shapes (replace the old `PayoutResponse` and `WorkerBalanceResponse`):

```ts
export type PayoutStatus = "PROCESSING" | "DONE" | "FAILED";
export interface PayoutRecord { id: number; status: PayoutStatus; amount: string; signature: string | null; failureReason: string | null; }
export type PayoutResponse = PayoutRecord;
export interface PayoutListResponse { payouts: PayoutRecord[]; }   // newest first
export interface WorkerBalanceResponse { pendingAmount: string; lockedAmount: string; paidAmount: string; }
```

- Routes:
  - `POST /v1/workers/payout` → `200 PayoutRecord` when the record is `DONE` or `FAILED`; `202 PayoutRecord` when it is `PROCESSING`; `400 { message: "Nothing to pay out" }`; `409 { message }` for the two `PayoutError` 409 cases; `500` when the database or `prepare` fails before anything was sent.
  - The header `x-simulate-payout: fail | unknown-landed | unknown-lost` is passed as `simulate` **only when `deps.payer.mode === "simulated"`**; otherwise it is ignored.
  - `GET /v1/workers/payouts` → `200 PayoutListResponse` (read only, does not reconcile).
  - `GET /v1/workers/balance` adds `paidAmount`.
- `npm run payouts:reconcile -w backend` calls `reconcileAllProcessing`, prints one line per payout, and closes the database. This is the recovery path after a process crash.
- Produces test helper `startApp(overrides?: Partial<AppDeps>): Promise<{ apiUrl: string; close(): Promise<void> }>` in `helpers/app.ts`: builds `createApp(overrides)` on port 0 inside the test worker (isolated runner only), for tests that need an injected driver.
- The `PENDING` enum value stays in the contract but is no longer written.

- [ ] **Step 1: Write the failing tests** (`payouts.test.ts`; `workerWithOneVote()` is a local helper: user + worker + task + one vote → pending `10000000`)

```ts
const payout = (token: string, simulate?: string) =>
  http.post(`${API_URL}/workers/payout`, {}, { headers: { ...headers(token), ...(simulate ? { "x-simulate-payout": simulate } : {}) } });
const balance = async (token: string) => (await http.get(`${API_URL}/workers/balance`, { headers: headers(token) })).data;

it("confirmed transfer: DONE, signature recorded, locked cleared", async () => {
  const { worker } = await workerWithOneVote();
  const res = await payout(worker.token);
  expect(res.status).toBe(200);
  expect(res.data).toEqual({ id: expect.any(Number), status: "DONE", amount: "10000000", signature: expect.stringMatching(/^simulated-confirm-/), failureReason: null });
  expect(await balance(worker.token)).toEqual({ pendingAmount: "0", lockedAmount: "0", paidAmount: "10000000" });
});

it("definite failure: FAILED, balance restored, retry pays once", async () => {
  const { worker } = await workerWithOneVote();
  const failed = await payout(worker.token, "fail");
  expect(failed.status).toBe(200);
  expect(failed.data).toMatchObject({ status: "FAILED", failureReason: "simulated transfer failure" });
  expect(await balance(worker.token)).toEqual({ pendingAmount: "10000000", lockedAmount: "0", paidAmount: "0" });
  expect((await payout(worker.token)).data.status).toBe("DONE");
  const list = await http.get(`${API_URL}/workers/payouts`, { headers: headers(worker.token) });
  expect(list.data.payouts.map((p: { status: string }) => p.status)).toEqual(["DONE", "FAILED"]);
});

it("unknown outcome that landed: funds stay locked, no refund, next call settles DONE without a second transfer", async () => {
  const { worker } = await workerWithOneVote();
  const first = await payout(worker.token, "unknown-landed");
  expect(first.status).toBe(202);
  expect(first.data.status).toBe("PROCESSING");
  expect(await balance(worker.token)).toEqual({ pendingAmount: "0", lockedAmount: "10000000", paidAmount: "0" });
  const second = await payout(worker.token);
  expect(second.status).toBe(200);
  expect(second.data).toMatchObject({ id: first.data.id, status: "DONE", signature: first.data.signature });
  expect(await balance(worker.token)).toEqual({ pendingAmount: "0", lockedAmount: "0", paidAmount: "10000000" });
  const list = await http.get(`${API_URL}/workers/payouts`, { headers: headers(worker.token) });
  expect(list.data.payouts).toHaveLength(1);
});

it("unknown outcome that was lost: next call settles FAILED and restores the balance", async () => {
  const { worker } = await workerWithOneVote();
  const first = await payout(worker.token, "unknown-lost");
  expect(first.status).toBe(202);
  const second = await payout(worker.token);
  expect(second.data).toMatchObject({ id: first.data.id, status: "FAILED", failureReason: "simulated blockhash expired" });
  expect(await balance(worker.token)).toEqual({ pendingAmount: "10000000", lockedAmount: "0", paidAmount: "0" });
});

it("nothing pending is a 400", async () => {
  const worker = await signupWorker();
  const res = await payout(worker.token);
  expect(res.status).toBe(400);
  expect(res.data).toEqual({ message: "Nothing to pay out" });
});
```

Add to `concurrency.test.ts`:

```ts
it("two simultaneous payout requests pay the balance exactly once", async () => {
  const { worker } = await workerWithOneVote();
  const lock = await holdRowLock("Worker", await workerIdByAddress(worker.walletId));
  const pending = [payout(worker.token), payout(worker.token)];
  await waitForBlockedQueries(2);
  await lock.release();
  const results = await Promise.all(pending);
  expect(results.filter((r) => r.status === 200 && r.data.status === "DONE")).toHaveLength(1);
  expect([400, 409]).toContain(results.find((r) => r.data.status !== "DONE")!.status);
  expect(await balance(worker.token)).toEqual({ pendingAmount: "0", lockedAmount: "0", paidAmount: "10000000" });
  const list = await http.get(`${API_URL}/workers/payouts`, { headers: headers(worker.token) });
  expect(list.data.payouts).toHaveLength(1);
});

it("a vote racing a payout is never lost: pending + locked + paid equals everything earned", async () => {
  const { worker, user } = await workerWithOneVote();
  const second = await task(user.token);
  const lock = await holdRowLock("Worker", await workerIdByAddress(worker.walletId));
  const pending = [
    http.post(`${API_URL}/workers/submission`, second, { headers: headers(worker.token) }),
    payout(worker.token),
  ];
  await waitForBlockedQueries(2);
  await lock.release();
  await Promise.all(pending);
  const b = await balance(worker.token);
  expect(BigInt(b.pendingAmount) + BigInt(b.lockedAmount) + BigInt(b.paidAmount)).toBe(20000000n);
  expect(b.lockedAmount).toBe("0");
});
```

Rewrite `payout-recovery.test.ts` as two database-fault cases (real PostgreSQL triggers, no mocks):
  1. *Reservation fails:* a `BEFORE INSERT` trigger on `"Payouts"` raises. Expect `500`, balance still `{ pendingAmount: "10000000", lockedAmount: "0", paidAmount: "0" }`, and **no** payout row for the worker. Drop the trigger; a retry returns `DONE`.
  2. *Settlement fails after the money moved:* a `BEFORE UPDATE` trigger on `"Payouts"` raises when `NEW.status::text = 'DONE'`. Expect `202` with `status: "PROCESSING"` and locked funds still locked (not refunded). Drop the trigger; the next `POST /payout` returns `200`, the **same id and signature**, `status: "DONE"`, and `paidAmount: "10000000"`. Exactly one payout row exists.

Update old expectations: `workers.test.ts` payout happy path expects `status: "DONE"` and the three-field balance; delete its "pending is 0 → amount 0" case. In `regressions.test.ts` delete the "leaves payouts locked with a placeholder signature" characterization and both payout `it.todo`s.

- [ ] **Step 2: Run to verify failure** — Expected: every new test fails on `status` or shape.

- [ ] **Step 3: Implement** `services/payouts.ts`, the routes, the script, the `AppDeps` wiring and `helpers/app.ts`. Then make the minimum type and fixture edits in the worker frontend so the gate passes (new UI is Task 11).

- [ ] **Step 4: Run the gate** — `npm run gate`, then `npm run test:e2e:worker -w tests -- --project=chromium`. Expected: PASS.

- [ ] **Step 5: Commit** — `git commit -m "feat(payouts): reserve, broadcast, settle and reconcile without double payment"`

### Task 11: Worker frontend shows payout results and history

**Model:** implementer `sonnet` · reviewer `opus`

**Files:**
- Modify: `apps/workers-frontend/lib/api.ts` (`listPayouts(): Promise<PayoutListResponse>`; `requestPayout(): Promise<PayoutResponse>`)
- Modify: `apps/workers-frontend/contexts/BalanceContext.tsx` (expose `paidAmount`, `lastPayout`, `payouts`, `refreshPayouts()`)
- Modify: `apps/workers-frontend/components/WorkerNavbar.tsx` (show paid total; payout button result text)
- Create: `apps/workers-frontend/components/PayoutHistory.tsx`; render it on `app/task/page.tsx` below the task card
- Test: `apps/tests/frontend/worker/components/tasks.test.tsx` (or a new `payouts.test.tsx`), `apps/tests/frontend/worker/e2e/journeys.spec.ts`

**Interfaces:**
- Consumes Task 10 wire shapes. Task 10 already updated this app's types and fixtures; this task adds the UI.
- A `202` / `PROCESSING` payout shows `"Payout is being confirmed. Press Withdraw again in a minute to check."` and the history row reads `"PROCESSING · 0.0100 SOL"`.
- Copy: success → `"Paid 0.0100 SOL · <signature>"`; failure → `"Payout failed: <failureReason>. Your balance was restored."`; empty history → `"No payouts yet."`.

- [ ] **Step 1: Write failing component tests** asserting the three copy strings above and that `PayoutHistory` lists rows as `"DONE · 0.0100 SOL"` / `"FAILED · 0.0100 SOL"`.
- [ ] **Step 2: Run** `npm run test:frontend:worker -w tests` — Expected: FAIL.
- [ ] **Step 3: Implement**; update the e2e `/v1/workers/payout`, `/v1/workers/payouts` and `/v1/workers/balance` stubs to the new shapes.
- [ ] **Step 4: Run** `npm run test:frontend:worker -w tests && npm run typecheck -w workers-frontend && npm run lint -w workers-frontend && npm run test:e2e:worker -w tests -- --project=chromium` — Expected: PASS.
- [ ] **Step 5: Commit** — `git commit -m "feat(workers-frontend): payout result and history"`

---

## Phase 5 — Verified task funding

### Task 12: Funding verification, idempotent task creation and the ledger guard

**Model:** implementer `opus` (effort `high`) · reviewer fresh `opus` (effort `high`)

**Files:**
- Modify: `apps/backend/src/prisma/contract.prisma` (`Task.signature String @unique`, `Task.funding_mode PaymentsMode @default(SIMULATED)`), emit
- Create: `apps/backend/src/solana/funding.ts`
- Create: `apps/backend/src/services/ledger.ts`
- Create: `apps/backend/scripts/devnet-funding-check.ts`; Modify: `apps/backend/package.json` (`"devnet:funding": "tsx scripts/devnet-funding-check.ts"`)
- Modify: `apps/backend/src/routers/users.ts` (`POST /task`; the router becomes `createUserRouter(deps)`)
- Modify: `apps/backend/src/app.ts` (`AppDeps` gains `fundingVerifier: FundingVerifier`; add `GET /v1/config`), `apps/backend/src/index.ts` (call the ledger guard before `listen`)
- Modify: `packages/types/src/index.ts` (`CreateTaskResponse`, `AppConfigResponse`)
- Test: new `apps/tests/backend/funding.test.ts`; modify `apps/tests/backend/users.test.ts`, `regressions.test.ts`, `workers.test.ts`, `payout-recovery.test.ts` (seed signatures must be unique per task: use `crypto.randomUUID()`)

**Interfaces:**
- Consumes: `Payer.mode` and `Payer.address` (Task 9); `startApp` (Task 10).
- One switch, `PAYMENTS_MODE`, selects both drivers. There is no way to combine unverified funding with real payouts.

```ts
export type FundingCheck = { ok: true; lamports: bigint } | { ok: false; reason: string };
export interface FundingVerifier {
  verify(input: { signature: string; payerAddress: string; expectedLamports: bigint }): Promise<FundingCheck>;
}
export class SimulatedFundingVerifier implements FundingVerifier {}   // ok for any non-empty signature; lamports = expectedLamports
export class SolanaFundingVerifier implements FundingVerifier {}      // constructor(rpcUrl: string, treasuryAddress: string)
export function createFundingVerifier(payer: Payer, env?: NodeJS.ProcessEnv): FundingVerifier;   // simulated payer → simulated verifier; solana payer → SolanaFundingVerifier(SOLANA_RPC_URL, payer.address)
```

- `SolanaFundingVerifier.verify`: `getParsedTransaction(signature, { commitment: "confirmed", maxSupportedTransactionVersion: 0 })`. Reasons, in this order: not found → `"Transaction not found"`; `meta.err` → `"Transaction failed on chain"`; no parsed `system` `transfer` from `payerAddress` to the treasury → `"No transfer to the treasury from this address"`; lamports below expected → `"Transfer amount below task budget"`. An RPC throw → `"Could not reach Solana RPC"`.
- `POST /v1/users/task`, in this order:
  1. A task with this signature already exists and belongs to **this** customer → `200 { id, alreadyCreated: true }`, nothing is written. This makes a retry after a lost response safe.
  2. It belongs to **another** customer → `409 { message: "Payment signature already used" }`.
  3. `verify` not ok → `402 { message: reason }`.
  4. Create → `200 { id, alreadyCreated: false }`. If the insert hits the unique constraint (two requests raced), re-run rules 1 and 2.
- Budget accounting, stated once: `amount` is the **requested** budget, never the transferred amount. A transfer larger than the budget is accepted; the excess stays in the treasury and is not allocated or refunded in this iteration. `reward_per_vote = floor(amount / max_submissions)`; the remainder also stays in the treasury.
- `export interface CreateTaskResponse { id: number; alreadyCreated: boolean }`.
- `GET /v1/config` (no auth) → `200 { paymentsMode: "simulated" | "solana", treasuryAddress: string | null }` (`null` in simulated mode). The frontends read the mode from here, so the frontend and backend can never disagree.
- `assertLedgerMode(client, mode: PaymentsMode): Promise<void>` in `services/ledger.ts`: throws `Error("This database holds <other> payment records. Use a separate database for PAYMENTS_MODE=<mode>.")` if any `Task.funding_mode` or `Payouts.mode` differs from `mode`. `index.ts` awaits it before `listen`. Simulated balances can therefore never be paid out from a real wallet. New tasks are stamped with `funding_mode`, new payouts with `mode`.

- [ ] **Step 1: Write the failing tests**

Unit and guard (`funding.test.ts`):

```ts
it("simulated verifier accepts any non-empty signature at the expected amount", async () => {
  expect(await new SimulatedFundingVerifier().verify({ signature: "manual-test-001", payerAddress: "x", expectedLamports: 7n }))
    .toEqual({ ok: true, lamports: 7n });
});
it.each([
  [null, "Transaction not found"],
  [parsedTx({ err: {} }), "Transaction failed on chain"],
  [parsedTx({ from: OTHER }), "No transfer to the treasury from this address"],
  [parsedTx({ lamports: 99 }), "Transfer amount below task budget"],
])("solana verifier rejects %#", async (tx, reason) => {
  vi.spyOn(Connection.prototype, "getParsedTransaction").mockResolvedValue(tx as never);
  expect(await verifier.verify({ signature: "sig", payerAddress: PAYER, expectedLamports: 100n })).toEqual({ ok: false, reason });
});
it("solana verifier accepts an exact or larger transfer and reports what was sent", async () => {
  vi.spyOn(Connection.prototype, "getParsedTransaction").mockResolvedValue(parsedTx({ lamports: 150 }) as never);
  expect(await verifier.verify({ signature: "sig", payerAddress: PAYER, expectedLamports: 100n })).toEqual({ ok: true, lamports: 150n });
});
it("the ledger guard refuses solana mode on a database that holds simulated records", async () => {
  await expect(assertLedgerMode(db, "solana")).rejects.toThrow("Use a separate database for PAYMENTS_MODE=solana");
});
```

HTTP against an app with an **injected** Solana verifier (`startApp({ fundingVerifier: new SolanaFundingVerifier("http://127.0.0.1:1", TREASURY) })`, `getParsedTransaction` spied), proving the rules hold in solana mode too:

```ts
it("solana mode: underpayment is 402, a verified payment creates the task with the REQUESTED amount", async () => { /* 402 { message: "Transfer amount below task budget" }; then parsedTx({ lamports: 2_000_000_000 }) with totalBudgetSol 1 → 200 and GET /users/task amount "1000000000" */ });
it("solana mode: another customer cannot reuse a verified signature", async () => { /* 409 { message: "Payment signature already used" } */ });
```

HTTP against the default app (`regressions.test.ts`, replacing the "accepts an unfunded signature and reuses it" characterization and the funding `it.todo`):

```ts
it("retrying task creation with the same payment returns the same task and creates nothing", async () => {
  const user = await signupUser();
  const body = { signature: `pay-${crypto.randomUUID()}`, options: twoOptions };
  const first = await http.post(`${API_URL}/users/task`, body, { headers: headers(user.token) });
  const retry = await http.post(`${API_URL}/users/task`, body, { headers: headers(user.token) });
  expect(first.data).toEqual({ id: expect.any(Number), alreadyCreated: false });
  expect(retry.status).toBe(200);
  expect(retry.data).toEqual({ id: first.data.id, alreadyCreated: true });
});
it("two simultaneous creations with one payment produce one task", async () => {
  const user = await signupUser();
  const body = { signature: `pay-${crypto.randomUUID()}`, options: twoOptions };
  const results = await Promise.all([1, 2].map(() => http.post(`${API_URL}/users/task`, body, { headers: headers(user.token) })));
  expect(results.map((r) => r.status)).toEqual([200, 200]);
  expect(new Set(results.map((r) => r.data.id)).size).toBe(1);   // the unique constraint guarantees this on any schedule
  const list = await http.get(`${API_URL}/users/tasks`, { headers: headers(user.token) });
  expect(list.data.tasks).toHaveLength(1);
});
it("another customer cannot reuse a payment signature", async () => {
  const [a, b] = [await signupUser(), await signupUser()];
  const body = { signature: `pay-${crypto.randomUUID()}`, options: twoOptions };
  await http.post(`${API_URL}/users/task`, body, { headers: headers(a.token) });
  const res = await http.post(`${API_URL}/users/task`, body, { headers: headers(b.token) });
  expect(res.status).toBe(409);
  expect(res.data).toEqual({ message: "Payment signature already used" });
});
it("GET /config reports the payments mode", async () => {
  expect((await http.get(`${API_URL}/config`)).data).toEqual({ paymentsMode: "simulated", treasuryAddress: null });
});
```

- [ ] **Step 2: Run to verify failure** — Expected: module missing; retry returns a second id; `/config` is 404.
- [ ] **Step 3: Implement** the contract change, verifier, guard, route rules and config route.
- [ ] **Step 4: Run the gate** — `npm run gate`. Expected: PASS.
- [ ] **Step 5: Devnet funding check (script by the implementer, run by the user).** `devnet-funding-check.ts` uses `SolanaPayer` (treasury) and a throwaway customer key `DEVNET_CUSTOMER_SECRET_KEY` from `.env` (funded with at least 0.02 SOL), refuses non-devnet URLs, and prints PASS/FAIL for five checks against `SolanaFundingVerifier(SOLANA_RPC_URL, treasury)`:
  1. The customer key sends 0.001 SOL to the treasury; `verify` with that signature, the customer address and `expectedLamports` 1_000_000n returns `ok` with at least 1_000_000n lamports.
  2. The same signature with `expectedLamports` 2_000_000n returns `"Transfer amount below task budget"`.
  3. The same signature with a different `payerAddress` returns `"No transfer to the treasury from this address"`.
  4. A treasury payout signature (treasury → customer, 1000 lamports, via `SolanaPayer`) fails `verify` with `"No transfer to the treasury from this address"` (a payout is not a deposit).
  5. A well-formed signature that was never broadcast returns `"Transaction not found"`.
  The user then runs `npm run devnet:funding -w backend`; **Task 13 does not start until the ledger records PASS**. The guard function (non-devnet URL refused) is unit-tested offline as in Task 9.
- [ ] **Step 6: Commit** — `git commit -m "feat(funding): verified, idempotent task creation and a ledger mode guard"` (script and `package.json` entry included).

### Task 13: Customer pays from the wallet, with recovery if creation fails

**Model:** implementer `sonnet` (escalate to `opus` after two failed attempts) · reviewer `opus`

**Files:**
- Create: `apps/user-frontend/lib/funding.ts`, `apps/user-frontend/lib/pending-task.ts`
- Modify: `apps/user-frontend/lib/api.ts` (`getConfig(): Promise<AppConfigResponse>`), `apps/user-frontend/hooks/useTasks.ts`, `apps/user-frontend/app/(root)/dashboard/create/page.tsx`
- Test: new `apps/tests/frontend/user/components/funding.test.tsx`; modify `apps/tests/frontend/user/components/uploads.test.tsx`, `apps/tests/frontend/user/e2e/journeys.spec.ts` (stub `/v1/config`)

**Interfaces:**
- Consumes: `GET /v1/config` and `CreateTaskResponse.alreadyCreated` (Task 12).
- The danger this task removes: money leaves the wallet, then task creation fails or its response is lost, and a retry charges again. The fix is to save the payment signature and the task draft **before** calling the API, and to resume with the same signature.

```ts
// lib/funding.ts
export async function payTaskBudget(input: {
  connection: Connection;
  wallet: { publicKey: PublicKey; sendTransaction: WalletAdapterProps["sendTransaction"] };
  treasuryAddress: string;
  lamports: bigint;
  onSignature: (signature: string) => void;   // called as soon as sendTransaction returns, BEFORE confirmation
}): Promise<string>;                           // resolves after connection.confirmTransaction(signature, "confirmed")

// lib/pending-task.ts — localStorage key "df_pending_task"
export interface PendingTask { address: string; signature: string; title?: string; imageUrls: string[]; maxSubmissions: number; totalBudgetSol: number; }
export function savePendingTask(task: PendingTask): void;
export function loadPendingTask(address: string): PendingTask | null;   // null when absent, malformed, or for another address
export function clearPendingTask(): void;
```

- `submitTask` order in solana mode: upload images → `payTaskBudget` (its `onSignature` calls `savePendingTask`) → `createTask` with that signature → `clearPendingTask`. A failure after `onSignature` leaves the draft in place.
- `resumePendingTask(): Promise<number>` in `useTasks`: calls `createTask` with the saved draft and signature, **never pays**, clears the draft on `200`.
- Create page: the mode comes from `getConfig()`. In solana mode the signature textbox is hidden and the button reads `"Pay <budget> SOL & create task"`. When `loadPendingTask(address)` returns a draft, the form is replaced by a banner: `"You paid for a task that was not created."` with buttons `"Finish creating it"` and `"Discard"`. A `402` on resume shows the server message plus `"If the payment never went through, discard and start again."`. In simulated mode the textbox stays, with helper text `"Local testing: any unique text works, for example manual-test-001. Each value funds one task."`.
- Budget validation matches the backend: `0.001` to `100` SOL.

- [ ] **Step 1: Write the failing tests** (`funding.test.tsx`; mocks `@/lib/api`, `@/lib/funding`, `useWallet`, `useConnection`; `getConfig` resolves `{ paymentsMode: "solana", treasuryAddress: "Treasury111" }`)

```tsx
it("pays the budget, then creates the task with the returned signature", async () => {
  payTaskBudget.mockImplementation(async ({ onSignature }) => { onSignature("sig-1"); return "sig-1"; });
  createTask.mockResolvedValue({ id: 9, alreadyCreated: false });
  // fill two images, budget 0.5, click "Pay 0.5 SOL & create task"
  expect(payTaskBudget).toHaveBeenCalledWith(expect.objectContaining({ treasuryAddress: "Treasury111", lamports: 500000000n }));
  expect(createTask).toHaveBeenCalledWith(expect.objectContaining({ signature: "sig-1", totalBudgetSol: 0.5 }), expect.anything());
  expect(localStorage.getItem("df_pending_task")).toBeNull();
});
it("if creation fails after payment, the draft survives and resuming does not pay again", async () => {
  payTaskBudget.mockImplementation(async ({ onSignature }) => { onSignature("sig-2"); return "sig-2"; });
  createTask.mockRejectedValueOnce(new Error("Network Error")).mockResolvedValueOnce({ id: 11, alreadyCreated: false });
  // submit → error shown
  expect(JSON.parse(localStorage.getItem("df_pending_task")!)).toMatchObject({ signature: "sig-2" });
  // re-render the page → banner → click "Finish creating it"
  expect(payTaskBudget).toHaveBeenCalledTimes(1);
  expect(createTask).toHaveBeenLastCalledWith(expect.objectContaining({ signature: "sig-2" }), expect.anything());
  expect(localStorage.getItem("df_pending_task")).toBeNull();
});
it("if payment confirmation fails after the signature is known, the draft is still saved", async () => {
  payTaskBudget.mockImplementation(async ({ onSignature }) => { onSignature("sig-3"); throw new Error("confirmation timeout"); });
  // submit → error shown; createTask not called
  expect(JSON.parse(localStorage.getItem("df_pending_task")!)).toMatchObject({ signature: "sig-3" });
});
it("if the response was lost, resuming lands on the task that already exists", async () => {
  // draft present; createTask resolves { id: 11, alreadyCreated: true } → navigates to /dashboard/task/11, draft cleared
});
it("a draft saved by another wallet address is ignored", () => { /* loadPendingTask("Other") → null */ });
```

`uploads.test.tsx` keeps covering simulated mode with `getConfig` resolving `{ paymentsMode: "simulated", treasuryAddress: null }`.

- [ ] **Step 2: Run** `npm run test:frontend:user -w tests` — Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm run gate && npm run build -w user-frontend && npm run test:e2e:user -w tests -- --project=chromium` — Expected: PASS.
- [ ] **Step 5: Commit** — `git commit -m "feat(user-frontend): pay task budget from the wallet with safe resume"`

### Task 14: Configurable uploads that both portals can display

**Model:** implementer `sonnet` · reviewer `opus`

**Files:**
- Modify: `apps/backend/src/routers/users.ts` (`GET /preSignedUrl`), `apps/backend/src/types.ts`
- Modify: `packages/types/src/index.ts` (`PreSignedUrlResponse { url: string; key: string; publicUrl: string }`)
- Modify: `apps/user-frontend/lib/api.ts`, `apps/user-frontend/hooks/useTasks.ts`, `apps/user-frontend/components/TaskResults.tsx`, `apps/user-frontend/next.config.ts`, `apps/user-frontend/.env.example`
- Create: `apps/user-frontend/lib/image-hosts.ts`
- Modify: `apps/workers-frontend/lib/task-images.ts`, `apps/workers-frontend/.env.example` (`next.config.ts` already imports `taskImagePatterns`)
- Test: `apps/tests/backend/users.test.ts`, `apps/tests/frontend/user/components/uploads.test.tsx`, `apps/tests/frontend/user/components/images.test.tsx`, `apps/tests/frontend/worker/components/images.test.tsx`, `apps/tests/frontend/user/e2e/journeys.spec.ts`

**Interfaces:**
- `preSignedUrlQuery = z.object({ contentType: z.enum(["image/png", "image/jpeg", "image/webp"]) })`.
- `GET /v1/users/preSignedUrl?contentType=image/png` → `200 { url, key, publicUrl }`. `key = "<userId>/<uuid>.<png|jpg|webp>"`. Bucket from `S3_BUCKET` (default `decentralized-fiverr-jp`). `publicUrl` is `PUBLIC_IMAGE_BASE_URL + "/" + key`, falling back to `https://<bucket>.s3.<region>.amazonaws.com/<key>`. Missing or unsupported `contentType` → `411`.
- Pinning the content type needs **both** `ContentType` on the `PutObjectCommand` **and** `signableHeaders` on the presign call. With `ContentType` alone the SDK signs only `host`:

```ts
const url = await getSignedUrl(client, new PutObjectCommand({ Bucket, Key, ContentType: contentType }), {
  expiresIn: 3600,
  signableHeaders: new Set(["content-type"]),
});
```

- Both portals read the allowed image hosts from one env variable, `NEXT_PUBLIC_IMAGE_HOSTS`: comma-separated hostnames, default `d3bjd59ge2rr0k.cloudfront.net,decentralized-fiverr-jp.s3.ap-south-1.amazonaws.com`. A newly configured bucket or CDN must be added there or its images will not render.
  - Customer: `lib/image-hosts.ts` exports `imageHosts: string[]` and `imageRemotePatterns`; `next.config.ts` uses `imageRemotePatterns` (drop the `*.cloudfront.net` wildcard); `TaskResults` renders the stored URL as is when its host is allowed, else `"Image unavailable"`. `uploadImage` returns `publicUrl`; delete the CloudFront string surgery in `useTasks` and `formatImageUrl`.
  - Worker: `taskImagePatterns` is built from the same list; `taskImageSource` returns the URL when it is `https`, has no port or credentials, and its host is in the list. Keep the legacy rewrite of the old bucket host to `NEXT_PUBLIC_CDN_HOSTNAME` only when that variable is set, so existing tasks still display.

- [ ] **Step 1: Write the failing tests**

Backend (`users.test.ts`):

```ts
it('GET /users/preSignedUrl — unique keys, right extension, public URL, content type is a signed header', async () => {
  const a = await http.get(`${API_URL}/users/preSignedUrl`, { params: { contentType: 'image/png' }, headers: auth(userToken) });
  const b = await http.get(`${API_URL}/users/preSignedUrl`, { params: { contentType: 'image/webp' }, headers: auth(userToken) });
  expect(a.status).toBe(200);
  expect(a.data.key).toMatch(/^\d+\/[0-9a-f-]{36}\.png$/);
  expect(b.data.key).toMatch(/\.webp$/);
  expect(a.data.key).not.toBe(b.data.key);
  expect(a.data.publicUrl.endsWith(`/${a.data.key}`)).toBe(true);
  expect(new URL(a.data.url).searchParams.get('X-Amz-SignedHeaders')).toBe('content-type;host');
});
it('GET /users/preSignedUrl — unsupported or missing contentType: 411', async () => {
  for (const params of [{ contentType: 'image/gif' }, {}]) {
    expect((await http.get(`${API_URL}/users/preSignedUrl`, { params, headers: auth(userToken) })).status).toBe(411);
  }
});
```

Frontends: with `NEXT_PUBLIC_IMAGE_HOSTS="cdn.example.test"` set before import (`vi.stubEnv` + `vi.resetModules`), an option whose URL is `https://cdn.example.test/7/a.png` renders an `<img>` in both the customer `TaskResults` and the worker `TaskImage`; `https://evil.example/a.png` renders `"Image unavailable"` in both. `uploads.test.tsx`: `getPreSignedUrl` is called with `"image/png"` and the created task's option URLs equal the mocked `publicUrl`.

- [ ] **Step 2: Run to verify failure** — Expected: `key` undefined; the new host shows `"Image unavailable"`.
- [ ] **Step 3: Implement** backend, then both frontends. Update the e2e `preSignedUrl` stub.
- [ ] **Step 4: Run** `npm run gate && npm run build -w user-frontend && npm run build -w workers-frontend` — Expected: PASS.
- [ ] **Step 5: Commit** — `git commit -m "feat(uploads): env-configured bucket and image hosts, unique keys, pinned content type"`

---

## Phase 6 — CI and documentation

### Task 15: Backend job in GitHub Actions

**Model:** implementer `haiku` · reviewer `sonnet`

**Files:**
- Modify: `.github/workflows/frontend.yml` → rename file to `.github/workflows/checks.yml`; add a `backend` job

**Interfaces:**
- Produces: a job that runs `npm run check-types -w backend` and `PG_BIN=/usr/lib/postgresql/16/bin npm run test:backend:isolated -w tests` on `ubuntu-latest` (PostgreSQL 16 binaries are preinstalled on the runner image; if `initdb` is missing, add `sudo apt-get install -y postgresql-16` first).

- [ ] **Step 1: Add the job**

```yaml
  backend:
    runs-on: ubuntu-latest
    timeout-minutes: 15
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with: { node-version: 24, cache: npm }
      - run: npm install --global npm@11.17.0
      - run: npm ci --legacy-peer-deps --ignore-scripts
      - run: npm run check-types -w backend
      - run: ls /usr/lib/postgresql/*/bin/initdb
      - run: PG_BIN=$(dirname $(ls /usr/lib/postgresql/*/bin/initdb | tail -1)) npm run test:backend:isolated -w tests
```

- [ ] **Step 2: Verify** — push a branch and open a PR; expected both jobs green. If the runner lacks PostgreSQL, add the apt step and re-push.
- [ ] **Step 3: Commit** — `git commit -m "ci: run isolated backend tests"`

### Task 15A: OpenAPI spec and Swagger UI for every backend endpoint

**Model:** implementer `sonnet` · reviewer `opus`

**Why here:** every endpoint and wire shape exists by now (Tasks 4–14), so the spec is written once against the final API. A drift test makes sure it cannot go stale afterwards.

**Files:**
- Create: `apps/backend/src/openapi.ts` (registry + `buildOpenApiDocument()`), `apps/tests/backend/openapi.test.ts`
- Modify: `apps/backend/src/app.ts` (mount `GET /openapi.json` and `GET /docs`), `apps/backend/package.json` (+ `@asteasolutions/zod-to-openapi` at the release that supports Zod 3, + `swagger-ui-express` and `@types/swagger-ui-express`), `apps/backend/.env.example` (`API_DOCS=true`), `package-lock.json`

**Interfaces:**
- Produces: `GET /openapi.json` (OpenAPI 3.1 document) and `GET /docs` (Swagger UI). Both are served only when `API_DOCS` is not `false`, and default to on outside `NODE_ENV=production`.
- Consumes: the existing Zod request/response schemas (reuse them with `.openapi()` metadata; do not re-declare shapes by hand), `@repo/types` wire types, and the status-code rules in Global Constraints (411 validation, 409 conflict, 402 unverified payment, 400 nothing to do, 202 payout pending).

- [ ] **Step 1: Write the failing tests** in `openapi.test.ts`:
  1. `GET /openapi.json` returns 200 with `openapi` starting `3.`.
  2. **Drift guard:** walk the Express router stack (`app.router`, recursing into mounted routers with their mount path) and collect every `METHOD /path`; assert each one except `/docs`, `/openapi.json` is a path+method in the document, and that every documented operation maps to a real route. Adding a route without documenting it must fail this test.
  3. Every operation lists its success status and each error status from its Task, and declares the bearer security scheme for the user and worker portals (two schemes, one per secret).
  4. `GET /docs` returns 200 HTML; with `API_DOCS=false` both routes return 404.
- [ ] **Step 2: Run, expect FAIL** (`npm run test:backend:isolated -w tests`).
- [ ] **Step 3: Implement** the registry, the two routes, and the env switch. Group operations by tag (`health`, `users`, `workers`, `payouts`, `config`, `uploads`). Money amounts are documented as decimal strings of lamports.
- [ ] **Step 4: Run the gate.** Expected PASS. Start the backend and open `/docs` once to confirm every endpoint renders (the implementer reports what was seen; no screenshot is required).
- [ ] **Step 5: Commit** — `git commit -m "feat(backend): serve OpenAPI document and Swagger UI"`

### Task 16: Rewrite the docs to match the code

**Model:** implementer `sonnet` · reviewer `opus`

**Files:**
- Modify: `README.md`, `apps/backend/README.md`, `apps/tests/README.md`, `apps/workers-frontend/README.md`, `apps/user-frontend/README.md`

**Interfaces:** none (prose only). Required content:

- `README.md`: replace the "Payments are unfinished" paragraph with an honest status line: *payments work end to end in simulated mode and on devnet; this is not ready for mainnet.* Replace the "Remaining backend work" list with a **Still unfinished** section: uncertain payouts are settled only when the worker asks again or an operator runs `npm run payouts:reconcile -w backend` (no background job); overpaid budgets and division remainders stay in the treasury and are not refundable; the treasury key is a plain env variable; plus the deferred security list. Add a **Modes** table for `PAYMENTS_MODE` (what each value needs, and that each mode needs its own database). Add the **database reset** command from Global Constraints. Add a **Treasury** paragraph: one wallet receives budgets and sends payouts, keep at least 0.01 SOL for fees, payouts fail cleanly with "Treasury balance too low" when it runs dry; update the layout table (no `apps/docs`); update the manual walkthrough: worker signs in with Phantom; task creation in `simulated` mode accepts any unique text such as `manual-test-001`, and each value funds one task; payouts complete immediately in `simulated` mode and show a `simulated-…` signature; a **Devnet walkthrough** for `solana` mode (create the treasury key outside the repo, seed it with `solana airdrop`, set env, use a fresh database, pay from Phantom on devnet).
- `apps/backend/README.md`: full env table; endpoint table with status codes from this plan (point to `/docs` and `/openapi.json` as the source of truth; document `API_DOCS`) (`GET /health`, `GET /v1/users/tasks`, `GET /v1/workers/payouts`, 409/402/400 cases); the database reset policy; `NEXT_PUBLIC_IMAGE_HOSTS`; remove "tsx missing" and "worker signup accepts walletId" sentences.
- `apps/tests/README.md`: list the new test files; describe the `x-simulate-payout` header and its three values (simulated mode only) and the row-lock helpers used by `concurrency.test.ts`; remove the paragraph about `it.todo` characterizations that no longer exist.
- Frontend READMEs: wallet login for workers; the payments mode comes from the backend's `/v1/config`; the pay-and-resume flow for customers; `NEXT_PUBLIC_IMAGE_HOSTS`.
- Add § *Deferred security work* (copy from this plan) to `README.md` so the next iteration has a list.

- [ ] **Step 1: Verify every command in the READMEs by running it** (install, typecheck, both test suites). Expected: every command exits 0.
- [ ] **Step 2: Commit** — `git commit -m "docs: describe the completed backend, modes and test suites"`

---

### Task 17: Devnet end-to-end verification

**Model:** implementer `sonnet` · reviewer `opus`

**Files:**
- Create: `apps/backend/scripts/devnet-check.ts` (runs the Task 9 and Task 12 checks in one go, then the API-level checks below)
- Modify: `apps/backend/package.json` (`"devnet:check": "tsx scripts/devnet-check.ts"`)
- Modify: `README.md` (record the run under the Devnet walkthrough)

**Interfaces:**
- Consumes: `SolanaPayer` (Task 9) and `SolanaFundingVerifier` (Task 12), configured from the backend `.env`.
- Produces: `npm run devnet:check -w backend` prints PASS or FAIL for four checks and exits non-zero on any FAIL. It refuses to run unless `SOLANA_RPC_URL` contains `devnet`.

Public test address (devnet only, safe to commit): the customer Phantom wallet `J196nhhZzTcdTgbpwTBUveFQz8BdaBeTFLjAKcUYX6Rx`, which held 12 devnet SOL on 2026-11-16. The Sepolia address `0xC4FDA63c1Dffd3E89C4d05C021E05dB5fb64F6C3` is an Ethereum address and is **not used**: this project is Solana only.

Wallet roles. An agent can never sign with the Phantom wallet; it has no private key and must not be given one.
- **Customer wallet:** the Phantom account above. You approve its transactions in the browser.
- **Treasury wallet:** one throwaway keypair. Customers pay budgets into it and payouts leave from it, so customer funding replenishes payouts by itself. Create it **outside the repository**: `solana-keygen new --no-bip39-passphrase -o ~/.config/solana/df-treasury.json`. Put its base58 secret in `TREASURY_WALLET_SECRET_KEY` in the untracked `apps/backend/.env`. Seed it once with `solana airdrop 1 <address> --url devnet` (or a transfer from Phantom) so it can pay transaction fees; keep at least 0.01 SOL in it as a fee reserve.
- **Worker:** any wallet that signs in on the worker app. Payouts go to its address.
- Use a **new, empty database** for this task. The ledger guard (Task 12) refuses solana mode on a database with simulated records.

- [ ] **Step 1: Write the check script.** Reuse, do not copy, the check functions exported by `devnet-payer-check.ts` (Task 9) and `devnet-funding-check.ts` (Task 12) so one definition of each check exists. `devnet-check.ts` runs both sets (nine checks), then one API-level check: start `createApp` with the real `SolanaPayer` and `SolanaFundingVerifier`, create a task funded by the customer key's real deposit (`POST /v1/users/task` → `200`), repeat the same request (`200` with `alreadyCreated: true`, no second row), then have a second customer submit the same signature (`409`). Prints PASS or FAIL per check, exits non-zero on any FAIL, and refuses unless `SOLANA_RPC_URL` contains `devnet`.
- [ ] **Step 2: Run it** with `PAYMENTS_MODE=solana npm run devnet:check -w backend`. Expected: every check PASS. (This repeats Tasks 9 and 12 on the finished code, so a later change cannot have broken them.)
- [ ] **Step 3: Manual browser run (you, not an agent).** Start all three apps with `PAYMENTS_MODE=solana`. Create a task as the Phantom customer with a 0.05 SOL budget and approve the prompt, vote as a worker, request a payout, and confirm both signatures on Solana Explorer (devnet). This is the only check of a real customer deposit being verified.
- [ ] **Step 4: Commit.** Add the files by name so no key file can be swept in:

```bash
git add apps/backend/scripts/devnet-check.ts apps/backend/package.json README.md
git commit -m "test: devnet end-to-end verification script"
```

---

## Deferred security work (next iteration, not in this plan)

- Store nonces server-side with expiry; make them single-use (`regressions.test.ts` still has the replay characterization and `it.todo`).
- Bind the JWT to the signed address and shorten expiry; rotate secrets.
- Restrict CORS to the two frontend origins; add rate limiting on `/signup`, `/task`, `/payout`.
- Treasury key handling (KMS or a secret manager instead of an env variable).
- A background job that runs payout reconciliation on a schedule (this plan ships the logic and a manual script).
- Refunds for overpaid budgets and unspent task budgets.
- Server-side upload size limits (S3 POST policy) and orphaned object cleanup.
- Input hardening on image URLs (allowlist the configured image host).

---

## Self-review notes

- **Spec coverage:** audit items 1→Task 3; 2→Task 1; 3→Task 2; 4→Task 4; 5→Task 5; 6→Task 6; 7→Task 7; 8, 9→Task 8; 10→Tasks 9–11; 11→Tasks 12–13; 12→Task 14; 13→Tasks 1–2; 14→Task 15; 15→Task 16; devnet proof→Task 17.
- **Type consistency:** `AppDeps` starts empty in Task 1 and gains `payer` (Task 10) and `fundingVerifier` (Task 12). `lockTask`/`lockWorker` (Task 8) are used by Tasks 10 and 12. `TransferOutcome`/`SimulatedBehavior` (Task 9) are used by Task 10. `PayoutRecord` (Task 10) by Task 11. `CreateTaskResponse.alreadyCreated` and `AppConfigResponse` (Task 12) by Task 13. `PreSignedUrlResponse` (Task 14) by the customer hook.
- **Review Focus:** each of the six lines names its owning task and has a test step there.
- **Revision of 2026-11-16, after an external review.** Changes: payouts distinguish failed from unknown and reconcile (Tasks 9, 10); row locks for every balance and counter change with deterministic concurrency tests (Tasks 8, 10); idempotent task creation and a pay-then-resume flow (Tasks 12, 13); one `PAYMENTS_MODE` and one treasury wallet instead of two independent modes and two wallets, plus a ledger guard (Tasks 1, 9, 12, 17); the test runner pins simulated mode (Task 1); worktree-based cleanup instead of `git clean` (execution section); an explicit database reset policy (Global Constraints); budget rounding and overpayment rules (Tasks 6, 12); `signableHeaders` and shared image hosts (Task 14); complete file scopes and one cross-workspace gate (Tasks 1–3, 6, 10, 12); stronger tests (Tasks 5, 7, 8, 12); a client `Providers` wrapper (Task 3); the treasury key lives outside the repo (Task 17); honest status in the docs (Task 16).
- **Open decision left to the implementer:** the spelling of the row lock in Task 8 (raw lane or the ORM fallback), decided by that task's tests.
