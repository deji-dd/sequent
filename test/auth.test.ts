import { afterAll, beforeAll, describe, expect, it } from 'bun:test';

import { telemetryBroadcaster } from '../src/core/telemetry';
import {
  decodeWsAuthProtocol,
  encodeWsAuthProtocol,
  parseWsAuthProtocolHeader,
  WS_AUTH_PROTOCOL_PREFIX,
} from '../src/core/ws-auth-protocol';
import { app, ready } from '../src/index';
import { getTestApiToken, waitFor } from './support/helpers';

const TEST_TOKEN = getTestApiToken();
const BASE_URL = 'http://localhost:3003';

let wsPort = 0;

function apiRequest(pathname: string, init: RequestInit = {}) {
  return app.handle(new Request(`${BASE_URL}${pathname}`, init));
}

function bearer(token = TEST_TOKEN): Record<string, string> {
  return { Authorization: `Bearer ${token}` };
}

async function withTemporaryToken<T>(value: string | undefined, fn: () => Promise<T>): Promise<T> {
  const previous = process.env.SEQUENT_API_TOKEN;
  if (value === undefined) delete process.env.SEQUENT_API_TOKEN;
  else process.env.SEQUENT_API_TOKEN = value;
  try {
    return await fn();
  } finally {
    if (previous === undefined) delete process.env.SEQUENT_API_TOKEN;
    else process.env.SEQUENT_API_TOKEN = previous;
  }
}

interface TestWsClient {
  ws: WebSocket;
  messages: any[];
}

function wsUrl(): string {
  return `ws://127.0.0.1:${wsPort}/ws`;
}

function connectWs(protocols?: string[]): Promise<TestWsClient> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl(), protocols);
    const messages: any[] = [];
    const timer = setTimeout(() => {
      try {
        ws.close();
      } catch {
        // ignore
      }
      reject(new Error('WebSocket connection timed out'));
    }, 5000);

    ws.onmessage = (event) => {
      try {
        messages.push(JSON.parse(String(event.data)));
      } catch {
        messages.push(String(event.data));
      }
    };
    ws.onopen = () => {
      clearTimeout(timer);
      resolve({ ws, messages });
    };
    ws.onerror = () => {
      clearTimeout(timer);
      reject(new Error('WebSocket connection failed'));
    };
    ws.onclose = () => clearTimeout(timer);
  });
}

/** Resolves only when the handshake is refused and the socket never opens. */
function expectWsRejected(protocols?: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl(), protocols);
    let opened = false;
    const timer = setTimeout(() => {
      try {
        ws.close();
      } catch {
        // ignore
      }
      reject(new Error('WebSocket handshake was not rejected in time'));
    }, 5000);

    ws.onopen = () => {
      opened = true;
      clearTimeout(timer);
      try {
        ws.close();
      } catch {
        // ignore
      }
      reject(new Error('WebSocket unexpectedly opened with invalid credentials'));
    };
    ws.onerror = () => {
      clearTimeout(timer);
      resolve();
    };
    ws.onclose = () => {
      clearTimeout(timer);
      if (!opened) resolve();
    };
  });
}

describe('API and WebSocket shared-token auth', () => {
  beforeAll(async () => {
    await ready;
    app.listen(0);
    const port = app.server?.port;
    if (!port) throw new Error('Test server did not expose a listening port');
    wsPort = port;
  });

  afterAll(async () => {
    await app.stop();
  });

  it('rejects every protected API route without a token or with a wrong token', async () => {
    const routes: Array<{ method: string; path: string; body?: string }> = [
      { method: 'GET', path: '/api/health' },
      { method: 'GET', path: '/api/stats' },
      { method: 'GET', path: '/api/workflows' },
      { method: 'GET', path: '/api/workflows/fencing_zombie_demo' },
      { method: 'GET', path: '/api/executions?limit=1' },
      { method: 'GET', path: '/api/executions/does-not-exist' },
      { method: 'GET', path: '/api/poison-pill' },
      { method: 'GET', path: '/api/does-not-exist' },
      {
        method: 'POST',
        path: '/api/workflows',
        body: JSON.stringify({ id: 'x', name: 'x', nodes: [], edges: [] }),
      },
      { method: 'POST', path: '/api/workflows/does-not-exist/trigger', body: '{}' },
      { method: 'POST', path: '/api/executions/x/simulate-zombie', body: '{"nodeId":"n"}' },
      { method: 'POST', path: '/api/executions/x/simulate-crash' },
      { method: 'POST', path: '/api/poison-pill/x/resolve', body: '{"action":"RESOLVED"}' },
    ];

    for (const route of routes) {
      const init: RequestInit = {
        method: route.method,
        headers: route.body ? { 'Content-Type': 'application/json' } : undefined,
        body: route.body,
      };

      const noAuth = await apiRequest(route.path, init);
      expect(noAuth.status).toBe(401);
      expect((await noAuth.json()).code).toBe('unauthorized');

      const wrongToken = await apiRequest(route.path, {
        ...init,
        headers: { ...(init.headers as Record<string, string>), ...bearer('definitely-wrong') },
      });
      expect(wrongToken.status).toBe(401);
      expect((await wrongToken.json()).code).toBe('unauthorized');
    }
  });

  it('rejects malformed Authorization headers and query-string tokens', async () => {
    const headers: Array<Record<string, string>> = [
      { Authorization: 'Bearer' },
      { Authorization: 'Bearer ' },
      { Authorization: `Basic ${btoa(`user:${TEST_TOKEN}`)}` },
      { Authorization: `Token ${TEST_TOKEN}` },
      { Authorization: `${TEST_TOKEN}` },
      { 'X-API-Key': TEST_TOKEN },
    ];

    for (const header of headers) {
      const res = await apiRequest('/api/stats', { headers: header });
      expect(res.status).toBe(401);
    }

    // The token is intentionally never accepted from a URL query parameter.
    const queryRes = await apiRequest(`/api/stats?token=${encodeURIComponent(TEST_TOKEN)}`);
    expect(queryRes.status).toBe(401);
    const wsQueryRes = await apiRequest(`/ws?token=${encodeURIComponent(TEST_TOKEN)}`);
    expect(wsQueryRes.status).toBe(401);
  });

  it('rejects encoded or normalized API path variants (no guard bypass)', async () => {
    const variants = [
      '/api%2Fworkflows',
      '//api/workflows',
      '/API/workflows',
      '/api/./workflows',
      '/api/../api/workflows',
      '/api/workflows/',
    ];

    for (const path of variants) {
      const res = await apiRequest(path);
      expect(res.status).toBe(401);
    }
  });

  it('accepts a valid Bearer token and leaves route semantics unchanged', async () => {
    const health = await apiRequest('/api/health', { headers: bearer() });
    expect(health.status).toBe(200);
    expect((await health.json()).service).toBe('sequent');

    const workflows = await apiRequest('/api/workflows', { headers: bearer() });
    expect(workflows.status).toBe(200);
    expect((await workflows.json()).length).toBeGreaterThanOrEqual(3);

    const missing = await apiRequest('/api/does-not-exist', { headers: bearer() });
    expect(missing.status).toBe(404);
  });

  it('does not persist writes from unauthorized requests', async () => {
    const probeId = `auth_probe_${Date.now()}`;
    const denied = await apiRequest('/api/workflows', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: probeId,
        name: 'Unauthorized probe',
        version: 1,
        nodes: [],
        edges: [],
      }),
    });
    expect(denied.status).toBe(401);

    const listRes = await apiRequest('/api/workflows', { headers: bearer() });
    const list = (await listRes.json()) as Array<{ id: string }>;
    expect(list.some((workflow) => workflow.id === probeId)).toBe(false);
  });

  it('fails closed when SEQUENT_API_TOKEN is unset or blank', async () => {
    await withTemporaryToken(undefined, async () => {
      const noAuth = await apiRequest('/api/workflows');
      expect(noAuth.status).toBe(503);
      const body = await noAuth.json();
      expect(body.code).toBe('auth_not_configured');

      // Even a previously valid token cannot unlock an unconfigured server.
      const withToken = await apiRequest('/api/workflows', { headers: bearer() });
      expect(withToken.status).toBe(503);

      // WebSocket upgrades are refused while auth is unconfigured.
      await expectWsRejected([encodeWsAuthProtocol(TEST_TOKEN)]);
    });

    await withTemporaryToken('   ', async () => {
      const blank = await apiRequest('/api/stats');
      expect(blank.status).toBe(503);
      expect((await blank.json()).code).toBe('auth_not_configured');
    });

    // Restoring the token restores access.
    const restored = await apiRequest('/api/stats', { headers: bearer() });
    expect(restored.status).toBe(200);
  });

  it('rejects WebSocket upgrades with no token, a wrong token, or a malformed protocol', async () => {
    const socketsBefore = telemetryBroadcaster.getSocketCount();

    await expectWsRejected();
    await expectWsRejected(['chat']);
    await expectWsRejected([encodeWsAuthProtocol('definitely-wrong')]);
    await expectWsRejected(['sequent.auth.']);
    await expectWsRejected(['chat', 'sequent.auth.A']);

    // Rejected handshakes must never reach the broadcaster / subscribe.
    expect(telemetryBroadcaster.getSocketCount()).toBe(socketsBefore);
  });

  it('accepts an authenticated WebSocket via the auth subprotocol and echoes it', async () => {
    const protocol = encodeWsAuthProtocol(TEST_TOKEN);
    const client = await connectWs([protocol]);
    try {
      expect(client.ws.protocol).toBe(protocol);

      await waitFor(() => client.messages.length > 0);
      const connected = client.messages.shift();
      expect(connected.type).toBe('CONNECTED');
      expect(connected.data.service).toBe('sequent');

      client.ws.send(JSON.stringify({ type: 'PING' }));
      // Recovered workflows can broadcast EVENT_RECORD frames concurrently, so
      // wait for the PONG instead of assuming the next message is a reply.
      await waitFor(() => client.messages.some((message) => message.type === 'PONG'));
      expect(client.messages.some((message) => message.type === 'PONG')).toBe(true);
      expect(telemetryBroadcaster.getSocketCount()).toBeGreaterThan(0);
    } finally {
      client.ws.close();
      await waitFor(() => telemetryBroadcaster.getSocketCount() === 0);
    }
  });
});

describe('WebSocket auth subprotocol encoding', () => {
  it('round-trips tokens including URL-unsafe and non-ASCII characters', () => {
    const tokens = ['simple-token', 'a+b/c=d', 'token with spaces', 'tökén-✓', 'x'.repeat(256)];

    for (const token of tokens) {
      const protocol = encodeWsAuthProtocol(token);
      expect(protocol.startsWith(WS_AUTH_PROTOCOL_PREFIX)).toBe(true);
      expect(protocol).toMatch(/^[A-Za-z0-9._-]+$/);
      expect(decodeWsAuthProtocol(protocol)).toBe(token);
    }
  });

  it('rejects malformed or unrelated protocols', () => {
    expect(decodeWsAuthProtocol('other.protocol')).toBeNull();
    expect(decodeWsAuthProtocol('sequent.auth.')).toBeNull();
    expect(decodeWsAuthProtocol('sequent.auth.@@@')).toBeNull();
    expect(decodeWsAuthProtocol('sequent.auth.A')).toBeNull();
    expect(parseWsAuthProtocolHeader(null)).toBeNull();
    expect(parseWsAuthProtocolHeader('chat, sequent.auth.@@@')).toBeNull();
  });

  it('selects the first valid auth protocol from a list', () => {
    const protocol = encodeWsAuthProtocol('picked-token');
    expect(parseWsAuthProtocolHeader(`chat, ${protocol}, other`)).toEqual({
      protocol,
      token: 'picked-token',
    });
  });
});
