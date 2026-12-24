/**
 * Shared helper for authenticating WebSocket upgrades without putting the API
 * token in the URL (and therefore in access logs / browser history).
 *
 * Browsers cannot attach an `Authorization` header to a WebSocket handshake,
 * but they can request a subprotocol. We encode the token as a single
 * base64url value inside a subprotocol name: `sequent.auth.<base64url(token)>`.
 * The server validates it during `onRequest` and echoes the selected
 * subprotocol on the 101 response (as required by RFC 6455).
 *
 * This module is intentionally dependency-free so both the Bun server and the
 * browser bundle can import it.
 */

export const WS_AUTH_PROTOCOL_PREFIX = 'sequent.auth.';

function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(encoded: string): Uint8Array | null {
  if (encoded.length === 0 || !/^[A-Za-z0-9_-]+$/.test(encoded)) return null;
  const padded = encoded
    .replace(/-/g, '+')
    .replace(/_/g, '/')
    .padEnd(Math.ceil(encoded.length / 4) * 4, '=');
  try {
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes;
  } catch {
    return null;
  }
}

/** Encodes an API token as the WebSocket subprotocol value the browser sends. */
export function encodeWsAuthProtocol(token: string): string {
  return `${WS_AUTH_PROTOCOL_PREFIX}${toBase64Url(new TextEncoder().encode(token))}`;
}

/** Decodes a single `sequent.auth.*` subprotocol back to the token, or null if malformed. */
export function decodeWsAuthProtocol(protocol: string): string | null {
  if (!protocol.startsWith(WS_AUTH_PROTOCOL_PREFIX)) return null;
  const encoded = protocol.slice(WS_AUTH_PROTOCOL_PREFIX.length);
  const bytes = fromBase64Url(encoded);
  if (!bytes || bytes.length === 0) return null;
  try {
    const token = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    return token.length > 0 ? token : null;
  } catch {
    return null;
  }
}

/**
 * Picks the first valid Sequent auth entry from a `Sec-WebSocket-Protocol`
 * header. Returns both the exact protocol value to echo and the token to check.
 */
export function parseWsAuthProtocolHeader(
  headerValue: string | null | undefined
): { protocol: string; token: string } | null {
  if (!headerValue) return null;
  for (const candidate of headerValue.split(',')) {
    const protocol = candidate.trim();
    if (!protocol.startsWith(WS_AUTH_PROTOCOL_PREFIX)) continue;
    const token = decodeWsAuthProtocol(protocol);
    if (token) return { protocol, token };
  }
  return null;
}
