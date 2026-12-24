import { createHash, timingSafeEqual } from 'node:crypto';

import { parseWsAuthProtocolHeader } from './core/ws-auth-protocol';

/** Environment variable that holds the shared API/WebSocket token. */
export const API_TOKEN_ENV_VAR = 'SEQUENT_API_TOKEN';

export type AuthDenialCode = 'unauthorized' | 'auth_not_configured';

export type AuthDenial = {
  ok: false;
  status: 401 | 503;
  code: AuthDenialCode;
  message: string;
};

export type AuthResult = { ok: true } | AuthDenial;

/**
 * Reads the configured token at request time. Unset, empty, or whitespace-only
 * values are treated as "not configured" so the caller fails closed.
 */
export function getConfiguredApiToken(): string | null {
  const token = process.env[API_TOKEN_ENV_VAR];
  if (typeof token !== 'string' || token.trim().length === 0) return null;
  return token;
}

/**
 * Compares two secrets in constant time. Both values are hashed with SHA-256
 * first so the comparison length is always 32 bytes and never leaks the
 * configured token's length; `timingSafeEqual` then avoids content timing.
 */
export function constantTimeTokenEquals(provided: string, expected: string): boolean {
  const providedDigest = createHash('sha256').update(provided, 'utf8').digest();
  const expectedDigest = createHash('sha256').update(expected, 'utf8').digest();
  return timingSafeEqual(providedDigest, expectedDigest);
}

/** Extracts the credential from an `Authorization: Bearer <token>` header. */
export function extractBearerToken(headerValue: string | null | undefined): string | null {
  if (typeof headerValue !== 'string') return null;
  const match = /^Bearer[ \t]+(.+)$/i.exec(headerValue.trim());
  if (!match) return null;
  const token = match[1].trim();
  return token.length > 0 ? token : null;
}

type ProtectedScope = 'api' | 'ws' | 'public';

/**
 * Classifies a request path for authentication. `api` covers every `/api/*`
 * route (including unknown ones, so future routes are default-deny), `ws`
 * covers the telemetry socket, and everything else is the static SPA shell.
 *
 * The path is percent-decoded and slash-normalized before matching so encoded
 * separators, duplicate slashes, or mixed case cannot smuggle an API path past
 * the guard. Malformed encodings fail closed (treated as `api`).
 */
export function classifyProtectedScope(pathname: string): ProtectedScope {
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return 'api';
  }
  const normalized = decoded.replace(/\\/g, '/').replace(/\/+/g, '/').toLowerCase();
  if (normalized === '/ws' || normalized.startsWith('/ws/')) return 'ws';
  if (normalized === '/api' || normalized.startsWith('/api/')) return 'api';
  return 'public';
}

function deny(code: AuthDenialCode): AuthDenial {
  if (code === 'auth_not_configured') {
    return {
      ok: false,
      status: 503,
      code,
      message: `API authentication is not configured (${API_TOKEN_ENV_VAR} is unset)`,
    };
  }
  return { ok: false, status: 401, code, message: 'Unauthorized' };
}

/**
 * Default-deny request guard. Everything under `/api/*` requires a valid
 * `Authorization: Bearer` token; `/ws` accepts the same header (for non-browser
 * clients) or the `sequent.auth.<base64url(token)>` WebSocket subprotocol used
 * by the browser UI. Static assets and the SPA shell stay public so the token
 * prompt can load; they contain no secrets.
 */
export function authorizeRequest(request: Request): AuthResult {
  let url: URL;
  try {
    url = new URL(request.url);
  } catch {
    return deny('unauthorized');
  }

  const scope = classifyProtectedScope(url.pathname);
  if (scope === 'public') return { ok: true };

  const expected = getConfiguredApiToken();
  if (!expected) return deny('auth_not_configured');

  const bearer = extractBearerToken(request.headers.get('authorization'));
  const provided =
    scope === 'ws'
      ? (bearer ??
        parseWsAuthProtocolHeader(request.headers.get('sec-websocket-protocol'))?.token ??
        null)
      : bearer;

  if (!provided || !constantTimeTokenEquals(provided, expected)) return deny('unauthorized');
  return { ok: true };
}
