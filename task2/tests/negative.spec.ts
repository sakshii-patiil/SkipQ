import { randomUUID } from 'crypto';
import { expect, test } from '@playwright/test';
import { BASE_URL, CUSTOMER_REF } from '../playwright.config';

/**
 * Each case checks the status code AND the error body, so a 500 dressed up as
 * a handled error can't slip through.
 *
 * 4 of the 6 listed cases, covering auth, tenant identification, request
 * validation, and a missing resource — see README for why these four.
 */

test.describe('auth: missing/invalid x-api-key', () => {
  for (const scenario of [
    { name: 'missing x-api-key', headers: { 'x-customer-ref': CUSTOMER_REF } },
    { name: 'invalid x-api-key', headers: { 'x-api-key': 'not-a-real-key', 'x-customer-ref': CUSTOMER_REF } },
  ]) {
    test(`${scenario.name} -> auth error, not a 500 or success`, async ({ playwright }) => {
      const ctx = await playwright.request.newContext({ baseURL: BASE_URL, extraHTTPHeaders: scenario.headers });
      const res = await ctx.get('v1/wallet/balance');
      expect([401, 403], `${scenario.name} should be rejected as an auth error`).toContain(res.status());

      const body = await res.json();
      expect(body.code, 'error body should carry a machine-readable code').toBeTruthy();
      expect(body.message, 'error body should carry a human-readable message').toBeTruthy();

      await ctx.dispose();
    });
  }
});

test('missing x-customer-ref -> clear client error, not a 401/500', async ({ playwright }) => {
  const ctx = await playwright.request.newContext({
    baseURL: BASE_URL,
    extraHTTPHeaders: { 'x-api-key': process.env.SKIPQ_API_KEY! },
  });
  const res = await ctx.get('v1/cart');
  expect(res.status(), 'missing required x-customer-ref should be a 400').toBe(400);

  const body = await res.json();
  expect(body.code).toBeTruthy();
  expect(body.message).toBeTruthy();

  await ctx.dispose();
});

test('malformed add-to-cart body (missing required offerId) -> 400, not a crash', async ({ request }) => {
  const res = await request.post('v1/cart/items', {
    data: { passengerBreakdown: { adults: 1, children: 0, infants: 0 } },
  });
  expect(res.status(), 'missing required offerId should be rejected client-side').toBe(400);

  const body = await res.json();
  expect(body.code).toBeTruthy();
  expect(body.message).toBeTruthy();
});

test('cancel a non-existent order -> 404, not a false success', async ({ request }) => {
  const res = await request.post('v1/orders/00000000-0000-0000-0000-000000000000/cancel', {
    headers: { 'Idempotency-Key': `cancel-${randomUUID()}` },
    data: {},
  });
  expect(res.status(), 'cancelling an order that does not exist should 404').toBe(404);

  const body = await res.json();
  expect(body.code).toBeTruthy();
  expect(body.message).toBeTruthy();
});
