import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { createAppServer } from '../src/index.js';
import type { ServerMessage } from '../../shared/protocol.js';

function waitForMessage(
  ws: WebSocket,
  predicate: (m: ServerMessage) => boolean,
  timeoutMs = 3000,
): Promise<ServerMessage> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Timed out waiting for WS message')), timeoutMs);
    const handler = (raw: WebSocket.RawData) => {
      const msg = JSON.parse(raw.toString('utf-8')) as ServerMessage;
      if (predicate(msg)) {
        clearTimeout(timer);
        ws.off('message', handler);
        resolve(msg);
      }
    };
    ws.on('message', handler);
  });
}

describe('Dual WebSocket Integration + Mock Jellyfin Session Cleanup', () => {
  let mockJfServer: http.Server;
  let appServer: ReturnType<typeof createAppServer>;
  let appPort = 0;
  let tmpDir = '';
  const stoppedSessions: string[] = [];

  beforeAll(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cinema-test-'));

    // Start a tiny mock Jellyfin HTTP server
    mockJfServer = http.createServer((req, res) => {
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      if (url.pathname === '/Videos/ActiveEncodings' && req.method === 'DELETE') {
        stoppedSessions.push(`${url.searchParams.get('deviceId')}:${url.searchParams.get('playSessionId')}`);
        res.writeHead(204);
        res.end();
        return;
      }
      if (url.pathname === '/Sessions/Playing/Stopped' && req.method === 'POST') {
        res.writeHead(204);
        res.end();
        return;
      }
      if (url.pathname === '/System/Info/Public') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ Version: '10.10.7', StartupWizardCompleted: true }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({}));
    });

    await new Promise<void>((resolve) => mockJfServer.listen(0, '127.0.0.1', resolve));
    const jfAddr = mockJfServer.address() as { port: number };

    appServer = createAppServer({
      dataDir: tmpDir,
      mediaRoot: tmpDir,
      disconnectGraceMs: 200,
    });
    appServer.configStore.update({
      jellyfinUrl: `http://127.0.0.1:${jfAddr.port}`,
      jellyfinApiKey: 'mock-key',
      jellyfinUserId: 'mock-user',
    });

    await new Promise<void>((resolve) => appServer.server.listen(0, '127.0.0.1', resolve));
    appPort = (appServer.server.address() as { port: number }).port;
  });

  afterAll(async () => {
    await appServer.rooms.shutdown();
    appServer.wss.close();
    await new Promise<void>((resolve) => appServer.server.close(() => resolve()));
    await new Promise<void>((resolve) => mockJfServer.close(() => resolve()));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('synchronizes two live WebSocket clients and cleans up Jellyfin FFmpeg sessions', async () => {
    const ws1 = new WebSocket(`ws://127.0.0.1:${appPort}/ws`);
    const ws2 = new WebSocket(`ws://127.0.0.1:${appPort}/ws`);

    await Promise.all([
      new Promise<void>((r) => ws1.once('open', r)),
      new Promise<void>((r) => ws2.once('open', r)),
    ]);

    const joinedP = waitForMessage(
      ws1,
      (m) => m.type === 'ROOM_STATE' && m.state.participants.length === 2,
    );
    ws1.send(JSON.stringify({ type: 'JOIN', roomId: 'demo', clientId: 'c1', nickname: 'LAN', quality: 'remux' }));
    ws2.send(JSON.stringify({ type: 'JOIN', roomId: 'demo', clientId: 'c2', nickname: 'WAN', quality: '4k-15m' }));
    await joinedP;

    // Create two stream sessions for c2 -> first must be automatically stopped on mock Jellyfin
    const s1 = await fetch(`http://127.0.0.1:${appPort}/api/jf/stream-session`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        roomId: 'demo',
        clientId: 'c2',
        itemId: 'm1',
        mediaSourceId: 'ms1',
        quality: '4k-15m',
        supportsHevc: true,
      }),
    }).then((r) => r.json() as Promise<{ deviceId: string; playSessionId: string }>);

    const s2 = await fetch(`http://127.0.0.1:${appPort}/api/jf/stream-session`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        roomId: 'demo',
        clientId: 'c2',
        itemId: 'm1',
        mediaSourceId: 'ms1',
        quality: '1080p-8m',
        supportsHevc: false,
      }),
    }).then((r) => r.json() as Promise<{ deviceId: string; playSessionId: string }>);

    // Give async DELETE a moment
    await new Promise((r) => setTimeout(r, 80));
    expect(stoppedSessions).toContain(`${s1.deviceId}:${s1.playSessionId}`);

    // Disconnect c2 -> s2 must be stopped after 200ms disconnect grace
    ws2.close();
    await new Promise((r) => setTimeout(r, 350));
    expect(stoppedSessions).toContain(`${s2.deviceId}:${s2.playSessionId}`);

    ws1.close();
  });

  it('enforces server-side passcode auth on HTTP APIs and WebSocket upgrade', async () => {
    appServer.configStore.update({ roomPasscode: 'cinema-2026' });

    // 1. Unauthenticated API request must return 401
    const unauthApi = await fetch(`http://127.0.0.1:${appPort}/api/rooms`);
    expect(unauthApi.status).toBe(401);

    // 2. Unauthenticated status hides internal Jellyfin details
    const unauthStatus = (await fetch(`http://127.0.0.1:${appPort}/api/status`).then((r) =>
      r.json(),
    )) as { authenticated: boolean; jellyfinUrl: string };
    expect(unauthStatus.authenticated).toBe(false);
    expect(unauthStatus.jellyfinUrl).toBe('');

    // 3. Unauthenticated WebSocket upgrade must be rejected
    const wsRejectCode = await new Promise<number>((resolve) => {
      const wsBad = new WebSocket(`ws://127.0.0.1:${appPort}/ws`);
      wsBad.on('unexpected-response', (_req, res) => resolve(res.statusCode || 0));
      wsBad.on('error', () => {});
    });
    expect(wsRejectCode).toBe(401);

    // 4. Wrong passcode returns 403
    const badLogin = await fetch(`http://127.0.0.1:${appPort}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ passcode: 'wrong' }),
    });
    expect(badLogin.status).toBe(403);

    // 5. Correct passcode issues HttpOnly pc_session cookie
    const goodLogin = await fetch(`http://127.0.0.1:${appPort}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ passcode: 'cinema-2026' }),
    });
    expect(goodLogin.status).toBe(200);
    const setCookie = goodLogin.headers.get('set-cookie') || '';
    expect(setCookie).toContain('pc_session=');
    expect(setCookie).toContain('HttpOnly');
    const cookieHeader = setCookie.split(';')[0];

    // 6. Authenticated API & WebSocket succeed with cookie
    const authRooms = await fetch(`http://127.0.0.1:${appPort}/api/rooms`, {
      headers: { Cookie: cookieHeader },
    });
    expect(authRooms.status).toBe(200);

    const wsGood = new WebSocket(`ws://127.0.0.1:${appPort}/ws`, {
      headers: { Cookie: cookieHeader },
    });
    await new Promise<void>((r) => wsGood.once('open', r));
    wsGood.close();

    // Reset passcode for cleanliness
    appServer.configStore.update({ roomPasscode: '' });
  });
});
