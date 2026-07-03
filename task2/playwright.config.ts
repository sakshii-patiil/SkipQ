import { randomUUID } from 'crypto';
import { defineConfig } from '@playwright/test';
import * as dotenv from 'dotenv';

dotenv.config();

const API_KEY = process.env.SKIPQ_API_KEY;
const RAW_CUSTOMER_REF = process.env.SKIPQ_CUSTOMER_REF;

if (!API_KEY || !RAW_CUSTOMER_REF) {
  throw new Error(
    'Missing required env vars. Copy .env.example to .env and set SKIPQ_API_KEY and SKIPQ_CUSTOMER_REF.',
  );
}

// Needs a trailing slash — Playwright resolves a leading '/' in a request path as
// root-relative and drops the '/distributor' segment otherwise. Paths in tests are
// written without a leading slash ('v1/cart', not '/v1/cart') to match.
export const BASE_URL = 'https://api.skiptq.com/distributor/';

// The sandbox cart is a singleton per x-customer-ref and locks for good after one order
// (CART_ALREADY_ORDERED on a second attempt, even post-cleanup). Suffixing the ref per
// run gives each test run its own tenant so the suite can be re-run instead of only
// working once. ':' is in the header's allowed charset.
export const CUSTOMER_REF = `${RAW_CUSTOMER_REF}:${randomUUID().slice(0, 8)}`;

export default defineConfig({
  testDir: './tests',
  // Order/cancellation settle time varies (~30-50s observed); default timeout was too tight.
  timeout: 210_000,
  // One active cart per tenant, so tests share state — keep them sequential.
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [['list']],
  use: {
    baseURL: BASE_URL,
    extraHTTPHeaders: {
      'x-api-key': API_KEY,
      'x-customer-ref': CUSTOMER_REF,
      'content-type': 'application/json',
    },
  },
});
