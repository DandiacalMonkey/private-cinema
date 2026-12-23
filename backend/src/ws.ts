import type { IncomingMessage, Server as HttpServer } from 'node:http';
import { WebSocketServer, WebSocket } from 'ws';
import type { ClientMessage, ServerMessage } from '../../shared/protocol.js';
import type { RoomManager } from './room.js';

export function attachWebSocketServer(
  server: HttpServer,
  rooms: RoomManager,
  authorize?: (req: IncomingMessage) => boolean,
): WebSocketServer {
  const wss = new WebSocketServer({ noServer: true });

  server.on('upgrade', (req, socket, head) => {
    const urlStr = req.url || '/';
    const parsed = new URL(urlStr, 'http://localhost');
    // Match `/ws` or `<any-proxy-prefix>/ws`
    if (!parsed.pathname.endsWith('/ws')) {
      socket.destroy();
      return;
    }
    if (authorize && !authorize(req)) {
      socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      wss.emit('connection', ws, req);
    });
  });

  wss.on('connection', (ws: WebSocket) => {
    let joinedRoomId: string | null = null;
    let joinedClientId: string | null = null;
    let isAlive = true;

    const send = (msg: ServerMessage) => {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify(msg));
      }
    };

    ws.on('pong', () => {
      isAlive = true;
    });

    const pingInterval = setInterval(() => {
      if (!isAlive) {
        ws.terminate();
        return;
      }
      isAlive = false;
      if (ws.readyState === WebSocket.OPEN) {
        ws.ping();
      }
    }, 25_000);

    ws.on('message', (raw) => {
      let msg: ClientMessage;
      try {
        msg = JSON.parse(raw.toString('utf-8')) as ClientMessage;
      } catch {
        send({ type: 'ERROR', message: 'Invalid JSON message' });
        return;
      }

      if (msg.type === 'PING') {
        send({ type: 'PONG', clientSendMs: msg.clientSendMs, serverTsMs: Date.now() });
        return;
      }

      if (msg.type === 'JOIN') {
        if (joinedRoomId && joinedClientId && joinedRoomId !== msg.roomId) {
          rooms.leave(joinedRoomId, joinedClientId, true);
        }
        joinedRoomId = msg.roomId || 'main';
        joinedClientId = msg.clientId;
        rooms.join(joinedRoomId, { clientId: joinedClientId, send }, msg.nickname, msg.quality);
        return;
      }

      if (!joinedRoomId || !joinedClientId) {
        send({ type: 'ERROR', message: '请先加入房间 (JOIN)' });
        return;
      }

      rooms.handleMessage(joinedRoomId, joinedClientId, msg);
    });

    const cleanup = () => {
      clearInterval(pingInterval);
      if (joinedRoomId && joinedClientId) {
        rooms.leave(joinedRoomId, joinedClientId, false);
      }
    };

    ws.on('close', cleanup);
    ws.on('error', cleanup);
  });

  return wss;
}
