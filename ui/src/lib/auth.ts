import { encodeWsAuthProtocol } from '@core/ws-auth-protocol';

export const API_TOKEN_STORAGE_KEY = 'sequent.apiToken';

/** Dispatched on `window` when the API rejects the stored token. */
export const AUTH_FAILURE_EVENT = 'sequent:auth-failure';

export type AuthFailureReason = 'unauthorized' | 'not_configured';

export interface AuthFailureDetail {
  reason: AuthFailureReason;
}

/**
 * The token is entered by the operator at runtime and kept in this browser's
 * localStorage. It is never embedded in the HTML/JS bundle and is only ever
 * sent to this origin (Authorization header for API calls, subprotocol for WS).
 */
export function getStoredApiToken(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    const value = window.localStorage.getItem(API_TOKEN_STORAGE_KEY);
    return value && value.trim().length > 0 ? value : null;
  } catch {
    return null;
  }
}

export function storeApiToken(token: string): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(API_TOKEN_STORAGE_KEY, token);
  } catch {
    // Storage can be unavailable (private mode); the in-memory session still works.
  }
}

export function clearStoredApiToken(): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(API_TOKEN_STORAGE_KEY);
  } catch {
    // Ignore storage failures.
  }
}

export function notifyAuthFailure(reason: AuthFailureReason): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(
    new CustomEvent<AuthFailureDetail>(AUTH_FAILURE_EVENT, { detail: { reason } })
  );
}

/**
 * `fetch` wrapper that attaches the stored bearer token and reports auth
 * failures (401, or 503 when the server has no token configured) so the app
 * can drop back to the token gate.
 */
export async function apiFetch(
  input: RequestInfo | URL,
  init: RequestInit = {}
): Promise<Response> {
  const headers = new Headers(init.headers);
  const token = getStoredApiToken();
  if (token && !headers.has('authorization')) headers.set('Authorization', `Bearer ${token}`);

  const response = await fetch(input, { ...init, headers });

  if (response.status === 401) {
    notifyAuthFailure('unauthorized');
  } else if (response.status === 503) {
    try {
      const payload = await response.clone().json();
      if (payload?.code === 'auth_not_configured') notifyAuthFailure('not_configured');
    } catch {
      // Not an auth configuration error; leave it to the caller.
    }
  }

  return response;
}

/** WebSocket subprotocols for an authenticated socket (never a URL query token). */
export function wsAuthProtocols(): string[] {
  const token = getStoredApiToken();
  return token ? [encodeWsAuthProtocol(token)] : [];
}

export type TokenVerification = { ok: true } | { ok: false; message: string };

/** Checks a candidate token against a protected endpoint before the app mounts. */
export async function verifyApiToken(token: string): Promise<TokenVerification> {
  try {
    const response = await fetch('/api/stats', {
      headers: { Authorization: `Bearer ${token}` },
      cache: 'no-store',
    });
    if (response.ok) return { ok: true };

    let code: string | undefined;
    try {
      code = (await response.json())?.code;
    } catch {
      // Ignore non-JSON error bodies.
    }

    if (response.status === 503 && code === 'auth_not_configured') {
      return {
        ok: false,
        message:
          'The server has no SEQUENT_API_TOKEN configured yet. Ask the operator to set it, then try again.',
      };
    }
    if (response.status === 401) {
      return {
        ok: false,
        message: 'Invalid access token. Check the token configured on the server and try again.',
      };
    }
    return { ok: false, message: `Could not verify the access token (HTTP ${response.status}).` };
  } catch {
    return {
      ok: false,
      message: 'Could not reach the Sequent API. Check that the server is running and try again.',
    };
  }
}
