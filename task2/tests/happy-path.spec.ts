import { randomUUID } from 'crypto';
import { expect, test } from '@playwright/test';
import { pollUntil } from '../src/polling';

/**
 * Core journey: search -> add to cart -> place order -> cancel order.
 * Every id used downstream (offerId, cartId, cart item id, orderId, cancellationId)
 * comes from the previous response — nothing is hard-coded.
 */
test('search, add to cart, place order, then cancel it end-to-end', async ({ request }) => {
  // 0. No bulk-clear endpoint, so leftover items from previous runs can sit in the cart.
  // Placing an order requires checkout details for every item in it, so a stray item
  // would break this. Clear it first.
  const existingCart = await (await request.get('v1/cart')).json();
  for (const item of existingCart.data?.items ?? []) {
    await request.delete(`v1/cart/items/${item.id}`);
  }

  // 1. Search for an eSIM offer.
  const searchRes = await request.get('v1/inventory/search', { params: { vertical: 'esim' } });
  expect(searchRes.status(), 'search should return 200').toBe(200);
  const searchBody = await searchRes.json();
  expect(Array.isArray(searchBody.data?.items), 'search response should contain data.items[]').toBe(true);

  const offer = searchBody.data.items.find((item: any) => item.offerId);
  expect(offer, 'expected at least one search result with an offerId').toBeTruthy();

  // 2. Add the offer to the cart.
  const addRes = await request.post('v1/cart/items', {
    data: {
      offerId: offer.offerId,
      passengerBreakdown: { adults: 1, children: 0, infants: 0 },
    },
  });
  expect(addRes.status(), 'add to cart should return 201').toBe(201);
  const cartBody = await addRes.json();
  expect(cartBody.data.itemCount, 'cart item count should reflect the added item').toBeGreaterThan(0);
  expect(cartBody.data.totalPrice, 'cart total should be non-zero after adding a priced item').toBeGreaterThan(0);

  // The cart item's offerId doesn't match what we sent (the API mints a new one per
  // add), so match by position — the cart's empty after step 0, so this is the only item.
  const cartItem = cartBody.data.items.at(-1);
  expect(cartItem, 'the offer we added should be present in the cart response').toBeTruthy();
  expect(cartItem.name, 'newly added cart item should match the offer we searched for').toBe(offer.name);

  // 3. Place the order against the cart.
  const orderRes = await request.post('v1/orders', {
    data: {
      cartId: cartBody.data.id,
      idempotencyKey: `order-${randomUUID()}`,
      itemDetails: {
        [cartItem.id]: {
          passengers: [
            {
              type: 'adult',
              firstName: 'Jane',
              lastName: 'Doe',
              email: 'jane.doe@example.com',
              phoneCode: '+1',
              phoneNumber: '5551234567',
            },
          ],
        },
      },
    },
  });
  expect(orderRes.status(), 'place order should return 202 (async — spec says poll for settled state)').toBe(202);
  const orderCreateBody = await orderRes.json();
  expect(orderCreateBody.data.id, 'order creation response should include an order id').toBeTruthy();

  const orderId = orderCreateBody.data.id;

  // Cancellation is only allowed once the order reaches CONFIRMED (earlier states -> 409 per spec).
  const settledOrder = await pollUntil(
    async () => {
      const res = await request.get(`v1/orders/${orderId}`);
      expect(res.status()).toBe(200);
      return (await res.json()).data.order;
    },
    (order) => order.status === 'CONFIRMED' || order.status === 'FAILED',
    // BOOKING_IN_PROGRESS -> CONFIRMED took 30-50s across sandbox runs, past the 20s default.
    { label: 'order to settle to CONFIRMED or FAILED', timeoutMs: 90_000 },
  );
  expect(settledOrder.status, 'order should settle to CONFIRMED for this happy path').toBe('CONFIRMED');

  // 4. Cancel the confirmed order.
  const cancelRes = await request.post(`v1/orders/${orderId}/cancel`, {
    headers: { 'Idempotency-Key': `cancel-${randomUUID()}` },
    data: {},
  });
  expect(cancelRes.status(), 'cancel should be accepted (202, async)').toBe(202);
  const cancelBody = await cancelRes.json();
  expect(cancelBody.data.cancellationId, 'cancel response should include a cancellationId').toBeTruthy();
  expect(['PENDING', 'COMPLETED']).toContain(cancelBody.data.status);

  const completedCancellation = await pollUntil(
    async () => {
      const res = await request.get(`v1/orders/${orderId}/cancellations/${cancelBody.data.cancellationId}`);
      expect(res.status()).toBe(200);
      return (await res.json()).data;
    },
    (cancellation) => cancellation.status === 'COMPLETED' || cancellation.status === 'FAILED',
    { label: 'cancellation to reach a terminal state', timeoutMs: 90_000 },
  );
  expect(completedCancellation.status, 'cancellation should complete successfully').toBe('COMPLETED');

  // Order state must reflect the cancellation once settled.
  const finalOrderRes = await request.get(`v1/orders/${orderId}`);
  const finalOrder = (await finalOrderRes.json()).data.order;
  expect(['CANCELLED', 'PARTIALLY_CANCELLED'], "order status should reflect the cancellation").toContain(
    finalOrder.status,
  );
});
