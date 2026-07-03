/**
 * Polls `fn` until `predicate` returns true or `timeoutMs` elapses.
 * /v1/orders and /v1/orders/{id}/cancel are async (202, settle later), not
 * synchronous 200/201s, so callers need this instead of a single request.
 */
export async function pollUntil<T>(
  fn: () => Promise<T>,
  predicate: (result: T) => boolean,
  opts: { timeoutMs?: number; intervalMs?: number; label?: string } = {},
): Promise<T> {
  const timeoutMs = opts.timeoutMs ?? 20_000;
  const intervalMs = opts.intervalMs ?? 1_500;
  const deadline = Date.now() + timeoutMs;

  let last: T;
  do {
    last = await fn();
    if (predicate(last)) return last;
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  } while (Date.now() < deadline);

  throw new Error(
    `pollUntil timed out after ${timeoutMs}ms${opts.label ? ` waiting for: ${opts.label}` : ''}. Last value: ${JSON.stringify(last!)}`,
  );
}
