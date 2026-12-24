/**
 * Polls until the predicate is true. Prefer this over fixed sleeps so tests are
 * fast when the engine is quick and reliable under CI load.
 */
export async function waitFor(
  predicate: () => Promise<boolean> | boolean,
  timeoutMs = 8000,
  intervalMs = 25
): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  throw new Error(`waitFor timed out after ${timeoutMs}ms`);
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Token configured for the test process (set in test/support/preload.ts). */
export function getTestApiToken(): string {
  const token = process.env.SEQUENT_API_TOKEN;
  if (!token) {
    throw new Error('SEQUENT_API_TOKEN must be set for tests (see test/support/preload.ts)');
  }
  return token;
}

export function authHeaders(): Record<string, string> {
  return { Authorization: `Bearer ${getTestApiToken()}` };
}

/**
 * Builds a request that carries the shared Bearer token, mirroring a real API
 * client. `init.headers` are preserved.
 */
export function authedRequest(
  pathname: string,
  init: RequestInit = {},
  baseUrl = 'http://localhost:3003'
): Request {
  const headers = new Headers(init.headers);
  headers.set('Authorization', `Bearer ${getTestApiToken()}`);
  return new Request(`${baseUrl}${pathname}`, { ...init, headers });
}
