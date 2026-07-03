# SkipQ Distributor API — Automated Suite (Task 2)

Automated API tests for the SkipQ Distributor API sandbox, built with
[Playwright Test](https://playwright.dev/docs/api-testing) (TypeScript). Playwright's
built-in `APIRequestContext` was chosen because the API is documented as asynchronous
(`POST /orders` and `POST /orders/{id}/cancel` both return `202` and settle via polling),
and Playwright's test runner/fixtures make that easy to express without extra libraries.

> **Status: verified against the live sandbox.** All 6 tests pass, twice in a row, with a
> real key. Getting there surfaced a few real findings worth flagging to SkipQ — see
> "Findings from getting this running" below; they're not test bugs, they're sandbox
> behavior worth knowing before you rely on this suite (or build against this API).

## Install & run

```bash
npm install
cp .env.example .env   # then fill in real values (see below)
npm test
```

That's it — one install, one env file, one command (`npm test` → `playwright test`).
No browsers are installed/launched; this suite only uses Playwright's HTTP request
context, not a browser. A full run takes 40s–1.5min, mostly spent polling for the order
and cancellation to settle (see below) — sandbox settle time is variable.

## Credentials

Set these in `.env` (gitignored — never commit real secrets):

| Var | Meaning |
|---|---|
| `SKIPQ_API_KEY` | Sandbox `x-api-key` for the Distributor API. |
| `SKIPQ_CUSTOMER_REF` | Base `x-customer-ref` — your email with `@` replaced by `.` (e.g. `you@example.com` → `you.example.com`). The suite appends a random per-run suffix on top of this (see finding #3 below); it does not send this value verbatim. |

Both are required; `playwright.config.ts` fails fast with a clear error if either is
missing, rather than letting tests fail one-by-one with confusing auth errors.

## What each test asserts

**`tests/happy-path.spec.ts`**
- `search, add to cart, place order, then cancel it end-to-end` — walks the full
  journey (search → cart → order → cancel), chaining every id from the previous
  response (no hard-coded `offerId`/`cartId`/`orderId`/`cancellationId`). Clears any
  pre-existing cart items first (see finding #2), polls the order until `CONFIRMED`
  (cancellation is only valid on a `CONFIRMED` order per the spec), and polls the
  cancellation until it reaches a terminal state, asserting the order's final status
  reflects the cancellation.

**`tests/negative.spec.ts`** (4 cases, picked from the task's list of 6 — see rationale below)
- `missing x-api-key -> auth error, not a 500 or success` — omitting the key entirely
  should be rejected, not silently authorized.
- `invalid x-api-key -> auth error, not a 500 or success` — a garbage key should be
  rejected the same way, not crash the gateway.
- `missing x-customer-ref -> clear client error, not a 401/500` — the tenant-identifying
  header is required; its absence shouldn't be conflated with an auth failure.
- `malformed add-to-cart body (missing required offerId) -> 400, not a crash` — a
  required field missing from the request body should be caught by validation, not
  cause a server error.
- `cancel a non-existent order -> 404, not a false success` — cancelling a random UUID
  that was never a real order must fail clearly, not silently "succeed."

Every negative test asserts **both** the HTTP status code and that the JSON error body
carries a `code`/`message` — so a `500` wearing a `400`'s clothes (or vice versa) can't
pass silently.

**Why these 4:** they span the four failure categories most likely to hurt a real
partner integration — auth, tenant identification, request validation, and referencing
a resource that doesn't exist — without needing extra setup (e.g. an already-cancelled
order) beyond what the happy path already establishes conceptually. Deep pagination and
a malformed place-order body were left out to keep the suite tight; see below.

## Findings from getting this running

These were discovered while making the suite pass against a live key, not from reading
the spec. Flagging them because a partner integrator would hit the same surprises.

1. **A trailing slash on `baseURL` matters more than it looks.** Playwright's request
   context (and the underlying WHATWG URL resolution) treats a request path starting
   with `/` as root-relative to the *origin*, not the base path — so
   `baseURL: 'https://api.skiptq.com/distributor'` combined with a request path of
   `/v1/inventory/search` silently resolves to `https://api.skiptq.com/v1/inventory/search`,
   dropping `/distributor` entirely. That URL isn't a valid route, and API Gateway
   returns a generic `403 Forbidden` (not a `404`) — which looks exactly like an auth
   failure and sent the initial debugging down the wrong path. Fixed by giving
   `BASE_URL` a trailing slash and writing every request path *without* a leading slash
   (`'v1/cart'`, not `'/v1/cart'`).
2. **The cart doesn't echo back the `offerId` you send it.** `POST /v1/cart/items` mints
   a fresh `offerId` on the returned cart item — confirmed by adding the same search
   `offerId` twice and getting two different cart-item `offerId`s back. Matching the
   newly-added item by `item.offerId === offer.offerId` (the natural first instinct)
   silently fails. The suite matches by position instead (the added item is the last one
   in the response array) after clearing the cart first.
3. **The cart is a per-tenant singleton that locks forever after one order.** There's no
   bulk-clear endpoint (only `DELETE /v1/cart/items/{itemId}`), and once an order has
   been placed against a given `x-customer-ref`'s cart, placing a second order against
   that same cart — even after deleting and re-adding items — fails with
   `409 CONFLICT / CART_ALREADY_ORDERED`. So reusing one fixed `x-customer-ref` across
   runs would make the suite pass exactly once, then fail on every subsequent run,
   which would look like a regression when it isn't. Worked around by appending a random
   per-run suffix to `SKIPQ_CUSTOMER_REF` in `playwright.config.ts` (`:` is within the
   header's allowed charset), giving every `npm test` invocation its own isolated
   tenant/cart. Confirmed by running the suite twice in a row, both green.
4. **`BOOKING_IN_PROGRESS` → `CONFIRMED` takes 30–50+s in the sandbox and varies run to
   run**, well past the polling helper's 20s default — early runs timed out mid-poll, not
   because anything failed, just because they hadn't finished yet. Bumped both poll
   timeouts to 90s and the overall Playwright test timeout to 210s to give real margin.

None of these are bugs in the request/response *shapes* the OpenAPI spec describes —
the spec's schemas were accurate. They're operational behaviors (URL resolution, cart
lifecycle, settle latency) that only show up once you actually run the flow end-to-end,
which is exactly why this task asks for a runnable suite and not just a written plan.

## What I'd add with more time

- **Malformed `place-order` body** (missing `cartId`/`itemDetails`) — same shape as the
  add-to-cart validation test, skipped here only for time, not because it's low-value.
- **Idempotency-Key replay test** — re-send the same cancel request with the same
  `Idempotency-Key` and assert the wallet/cancellation isn't double-processed. This is
  the single highest-value test in the whole assessment (the spec explicitly calls out
  "replaying the same key must not double-refund"), and now that the happy path is
  confirmed working end-to-end, it's the natural next test to add.
- **Wallet balance assertions** around the cancel flow (`GET /v1/wallet/balance` before/
  after, asserting the delta equals `totalRefundAmount`) — deliberately scoped out of
  Task 2 since Task 1's test plan covers this in depth, but cheap to add now.
- **Deep pagination on search** (`page` far beyond `totalPages`) — asserting it returns
  an empty `items[]` with `hasNextPage: false` rather than an error or wraparound.
- **Cancel an already-cancelled order** — chain a second cancel call after the happy
  path's cancel completes, expecting `409`.
- Report finding #2 (`offerId` not echoed back) upstream as a possible contract-drift
  bug against `minimal-openapi.json`'s `CartItem` schema, and confirm whether finding #3
  (cart singleton lock) is intended sandbox behavior or a gap in the trimmed spec.
