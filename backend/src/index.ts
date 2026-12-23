import fs from 'node:fs';
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PasscodeAuth } from './auth.js';
import { ConfigStore } from './config.js';
import { WatchHistoryStore } from './history.js';
import { JellyfinClient } from './jellyfin.js';
import { SeriesPrefsStore } from './prefs.js';
import { proxyJellyfinRequest } from './proxy.js';
import { RoomManager } from './room.js';
import { attachWebSocketServer } from './ws.js';
import { QUALITY_OPTIONS, type ClientMessage, type QualityPreset, type ServerMessage } from '../../shared/protocol.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.webmanifest': 'application/manifest+json',
};

async function readJsonBody<T>(req: IncomingMessage): Promise<T> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
    total += buf.length;
    if (total > 1_000_000) {
      throw new Error('Request body too large');
    }
    chunks.push(buf);
  }
  const str = Buffer.concat(chunks).toString('utf-8').trim();
  return (str ? JSON.parse(str) : {}) as T;
}

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': String(Buffer.byteLength(body)),
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

export interface CreateServerOptions {
  dataDir?: string;
  mediaRoot?: string;
  staticDir?: string;
  bufferingTimeoutMs?: number;
  disconnectGraceMs?: number;
}

export function createAppServer(opts: CreateServerOptions = {}) {
  const configStore = new ConfigStore(opts.dataDir);
  const auth = new PasscodeAuth(configStore);
  const history = new WatchHistoryStore(opts.dataDir);
  const prefs = new SeriesPrefsStore(opts.dataDir);
  const jellyfin = new JellyfinClient(configStore, opts.mediaRoot);
  const rooms = new RoomManager(jellyfin, {
    bufferingTimeoutMs: opts.bufferingTimeoutMs,
    disconnectGraceMs: opts.disconnectGraceMs,
    history,
    prefs,
  });

  // Resolve frontend build directory (supports dev & Docker runtime layouts)
  const staticCandidates = [
    opts.staticDir,
    process.env.STATIC_DIR,
    path.resolve(__dirname, '../../../frontend/dist'),
    path.resolve(__dirname, '../../../../frontend/dist'),
    path.resolve(process.cwd(), 'public'),
  ].filter((p): p is string => Boolean(p));
  const staticDir = staticCandidates.find((d) => fs.existsSync(path.join(d, 'index.html'))) || '';

  const server = http.createServer(async (req, res) => {
    try {
      const parsedUrl = new URL(req.url || '/', 'http://localhost');
      const pathname = parsedUrl.pathname;
      const method = req.method || 'GET';

      // Strip any proxy subpath prefix before `/api/`
      const apiIdx = pathname.indexOf('/api/');
      const apiPath = apiIdx >= 0 ? pathname.slice(apiIdx) : pathname;

      // 1. Health & status
      if (apiPath === '/api/health' && method === 'GET') {
        sendJson(res, 200, { ok: true, serverTsMs: Date.now() });
        return;
      }

      if (apiPath === '/api/status' && method === 'GET') {
        const cfg = configStore.get();
        const authenticated = auth.isAuthorized(req);
        let jellyfinReachable = false;
        let jellyfinVersion = '';
        if (authenticated) {
          try {
            const info = await jellyfin.getPublicInfo();
            jellyfinReachable = true;
            jellyfinVersion = info.Version || '';
          } catch {
            jellyfinReachable = false;
          }
        }
        sendJson(res, 200, {
          configured: configStore.isConfigured(),
          authenticated,
          jellyfinUrl: authenticated ? cfg.jellyfinUrl : '',
          jellyfinUsername: authenticated ? cfg.jellyfinUsername : '',
          jellyfinReachable,
          jellyfinVersion,
          hasPasscode: Boolean(cfg.roomPasscode),
          qualities: QUALITY_OPTIONS,
          serverTsMs: Date.now(),
        });
        return;
      }

      if ((apiPath === '/api/auth/login' || apiPath === '/api/auth/verify-passcode') && method === 'POST') {
        const body = await readJsonBody<{ passcode?: string }>(req);
        const result = auth.verifyAndIssueCookie(req, res, body.passcode || '');
        sendJson(res, result.status, { ok: result.ok, error: result.error });
        return;
      }

      if (apiPath === '/api/auth/logout' && method === 'POST') {
        auth.clearSessionCookie(res);
        sendJson(res, 200, { ok: true });
        return;
      }

      // Server-side authentication gate for ALL protected API routes when passcode is enabled
      if (apiPath.startsWith('/api/') && !auth.isAuthorized(req)) {
        sendJson(res, 401, { error: '需要输入私人影院访问口令' });
        return;
      }

      // 2. Setup / Auth with Jellyfin
      if (apiPath === '/api/setup/login' && method === 'POST') {
        const body = await readJsonBody<{
          username: string;
          password: string;
          jellyfinUrl?: string;
        }>(req);
        const result = await jellyfin.loginWithPassword(
          body.username || '',
          body.password || '',
          body.jellyfinUrl,
        );
        sendJson(res, 200, { ok: true, ...result });
        return;
      }

      if (apiPath === '/api/setup/apikey' && method === 'POST') {
        const body = await readJsonBody<{ apiKey: string; jellyfinUrl?: string }>(req);
        const result = await jellyfin.connectWithApiKey(body.apiKey || '', body.jellyfinUrl);
        sendJson(res, 200, { ok: true, ...result });
        return;
      }

      if (apiPath === '/api/setup/passcode' && method === 'POST') {
        const body = await readJsonBody<{ passcode: string }>(req);
        configStore.update({ roomPasscode: (body.passcode || '').trim() });
        auth.setSessionCookie(req, res);
        sendJson(res, 200, { ok: true });
        return;
      }

      // 3. Raw Jellyfin streaming proxy (images, subtitles, HLS master.m3u8 & segments)
      if (apiPath.startsWith('/api/jf/raw/')) {
        const jfPath = apiPath.slice('/api/jf/raw'.length) + parsedUrl.search;
        proxyJellyfinRequest(req, res, jfPath, configStore);
        return;
      }

      // 4. Jellyfin library & media APIs
      if (apiPath === '/api/jf/libraries' && method === 'GET') {
        const libraries = await jellyfin.getLibraries();
        sendJson(res, 200, { libraries });
        return;
      }

      if (apiPath === '/api/jf/items' && method === 'GET') {
        const viewParam = parsedUrl.searchParams.get('view');
        const data = await jellyfin.getItems({
          parentId: parsedUrl.searchParams.get('parentId') || undefined,
          searchTerm: parsedUrl.searchParams.get('search') || undefined,
          includeTypes: parsedUrl.searchParams.get('types') || undefined,
          limit: Number(parsedUrl.searchParams.get('limit') || 500),
          startIndex: Number(parsedUrl.searchParams.get('startIndex') || 0),
          viewMode: viewParam === 'folders' ? 'folders' : 'grouped',
        });
        sendJson(res, 200, data);
        return;
      }

      const folderSeriesMatch = apiPath.match(/^\/api\/jf\/folder-series\/([^/]+)\/episodes$/);
      if (folderSeriesMatch && method === 'GET') {
        const folderId = decodeURIComponent(folderSeriesMatch[1]);
        const episodes = jellyfin.getFolderSeriesEpisodes(folderId);
        sendJson(res, 200, { seasons: [], episodes });
        return;
      }

      const seriesMatch = apiPath.match(/^\/api\/jf\/series\/([^/]+)\/episodes$/);
      if (seriesMatch && method === 'GET') {
        const data = await jellyfin.getSeriesEpisodes(decodeURIComponent(seriesMatch[1]));
        sendJson(res, 200, data);
        return;
      }

      const mediaInfoMatch = apiPath.match(/^\/api\/jf\/items\/([^/]+)\/media-info$/);
      if (mediaInfoMatch && method === 'GET') {
        const media = await jellyfin.getRoomMediaInfo(decodeURIComponent(mediaInfoMatch[1]));
        sendJson(res, 200, { media });
        return;
      }

      if (apiPath === '/api/jf/stream-session' && method === 'POST') {
        const body = await readJsonBody<{
          roomId: string;
          clientId: string;
          itemId: string;
          mediaSourceId: string;
          quality: QualityPreset;
          supportsHevc: boolean;
          audioStreamIndex?: number;
          subtitleStreamIndex?: number | null;
          subtitleIsText?: boolean;
          sourceVideoCodec?: string;
          sourceBitrate?: number;
          sourceAudioCodec?: string;
          sourceAudioChannels?: number;
        }>(req);

        // Build candidate spec first to compute profileKey; if another viewer in the same room
        // already runs an identical transcode job, share that single FFmpeg session (50% less GPU load!)
        const draft = jellyfin.buildHlsStreamSpec({
          itemId: body.itemId,
          mediaSourceId: body.mediaSourceId,
          clientId: body.clientId,
          quality: body.quality,
          supportsHevc: Boolean(body.supportsHevc),
          audioStreamIndex: body.audioStreamIndex,
          subtitleStreamIndex: body.subtitleStreamIndex,
          subtitleIsText: body.subtitleIsText,
          sourceVideoCodec: body.sourceVideoCodec,
          sourceBitrate: body.sourceBitrate,
          sourceAudioCodec: body.sourceAudioCodec,
          sourceAudioChannels: body.sourceAudioChannels,
        });

        const shared =
          body.roomId && !draft.isDirectRemux
            ? rooms.findSharedSession(body.roomId, draft.profileKey)
            : null;

        const spec = shared
          ? jellyfin.buildHlsStreamSpec({
              itemId: body.itemId,
              mediaSourceId: body.mediaSourceId,
              clientId: body.clientId,
              quality: body.quality,
              supportsHevc: Boolean(body.supportsHevc),
              audioStreamIndex: body.audioStreamIndex,
              subtitleStreamIndex: body.subtitleStreamIndex,
              subtitleIsText: body.subtitleIsText,
              sourceVideoCodec: body.sourceVideoCodec,
              sourceBitrate: body.sourceBitrate,
              sourceAudioCodec: body.sourceAudioCodec,
              sourceAudioChannels: body.sourceAudioChannels,
              reuseSession: shared,
            })
          : draft;

        // Register immediately so previous FFmpeg transcode for this client is released (ref-counted)
        if (body.roomId && body.clientId) {
          rooms.registerSession(
            body.roomId,
            body.clientId,
            spec.deviceId,
            spec.playSessionId,
            spec.profileKey,
          );
        }

        console.log(
          `[stream] room=${body.roomId} client=${body.clientId} quality=${body.quality} codec=${spec.codec} remux=${spec.isDirectRemux} shared=${Boolean(shared)} ps=${spec.playSessionId.slice(0, 8)}`,
        );

        sendJson(res, 200, spec);
        return;
      }

      if (apiPath === '/api/jf/stop-session' && method === 'POST') {
        const body = await readJsonBody<{
          roomId?: string;
          clientId?: string;
          deviceId: string;
          playSessionId: string;
        }>(req);
        if (body.roomId && body.clientId) {
          rooms.releaseSessionForClient(body.roomId, body.clientId);
        } else {
          await jellyfin.stopEncoding(body.deviceId, body.playSessionId);
        }
        sendJson(res, 200, { ok: true });
        return;
      }

      // 5. Settings: Read-only folder tree & Jellyfin VirtualFolder management + N6005 QSV preset
      if (apiPath === '/api/settings/folders' && method === 'GET') {
        const target = parsedUrl.searchParams.get('path') || undefined;
        const tree = jellyfin.listMediaFolders(target);
        sendJson(res, 200, tree);
        return;
      }

      if (apiPath === '/api/settings/library-paths' && method === 'POST') {
        const body = await readJsonBody<{
          libraryName: string;
          folderPath: string;
          collectionType?: string;
        }>(req);
        await jellyfin.addLibraryPath(
          body.libraryName || '私人影院片库',
          body.folderPath,
          body.collectionType || 'mixed',
        );
        sendJson(res, 200, { ok: true });
        return;
      }

      if (apiPath === '/api/settings/library-paths' && method === 'DELETE') {
        const body = await readJsonBody<{ libraryName: string; folderPath: string }>(req);
        await jellyfin.removeLibraryPath(body.libraryName, body.folderPath);
        sendJson(res, 200, { ok: true });
        return;
      }

      if (apiPath === '/api/settings/library-refresh' && method === 'POST') {
        await jellyfin.refreshLibrary();
        sendJson(res, 200, { ok: true });
        return;
      }

      if (apiPath === '/api/settings/scan-status' && method === 'GET') {
        const scan = await jellyfin.getScanStatus();
        sendJson(res, 200, scan);
        return;
      }

      if (apiPath === '/api/settings/encoding' && method === 'GET') {
        const summary = await jellyfin.getEncodingSummary();
        sendJson(res, 200, summary);
        return;
      }

      if (apiPath === '/api/settings/encoding/apply-n6005' && method === 'POST') {
        await jellyfin.applyN6005QsvPreset();
        const summary = await jellyfin.getEncodingSummary();
        sendJson(res, 200, { ok: true, encoding: summary });
        return;
      }

      // 6. Watch History, Per-Series Prefs & Rooms
      if (apiPath === '/api/series-prefs' && method === 'GET') {
        const key = parsedUrl.searchParams.get('seriesKey');
        if (key) {
          sendJson(res, 200, { pref: prefs.get(key) || null });
        } else {
          sendJson(res, 200, { map: prefs.getAll() });
        }
        return;
      }

      if (apiPath === '/api/series-prefs' && method === 'PUT') {
        const body = await readJsonBody<{
          seriesKey: string;
          playbackRate?: number;
          subtitleMode?: 'off' | 'track';
          subtitleLang?: string;
          subtitleTitle?: string;
          audioLang?: string;
          audioTitle?: string;
        }>(req);
        if (!body.seriesKey) {
          sendJson(res, 400, { error: 'Missing seriesKey' });
          return;
        }
        const saved = prefs.update(body.seriesKey, {
          ...(body.playbackRate !== undefined ? { playbackRate: body.playbackRate } : {}),
          ...(body.subtitleMode !== undefined ? { subtitleMode: body.subtitleMode } : {}),
          ...(body.subtitleLang !== undefined ? { subtitleLang: body.subtitleLang } : {}),
          ...(body.subtitleTitle !== undefined ? { subtitleTitle: body.subtitleTitle } : {}),
          ...(body.audioLang !== undefined ? { audioLang: body.audioLang } : {}),
          ...(body.audioTitle !== undefined ? { audioTitle: body.audioTitle } : {}),
        });
        sendJson(res, 200, { ok: true, pref: saved });
        return;
      }

      if (apiPath === '/api/history' && method === 'GET') {
        sendJson(res, 200, {
          items: history.listRecent(30),
          map: history.getMap(),
        });
        return;
      }

      const historyDeleteMatch = apiPath.match(/^\/api\/history\/([^/]+)$/);
      if (historyDeleteMatch && method === 'DELETE') {
        history.remove(decodeURIComponent(historyDeleteMatch[1]));
        sendJson(res, 200, { ok: true });
        return;
      }

      if (apiPath === '/api/rooms' && method === 'GET') {
        sendJson(res, 200, { rooms: rooms.listRooms() });
        return;
      }

      const sseMatch = apiPath.match(/^\/api\/rooms\/([^/]+)\/events$/);
      if (sseMatch && method === 'GET') {
        const roomId = decodeURIComponent(sseMatch[1]);
        const clientId = parsedUrl.searchParams.get('clientId') || `sse-${Date.now()}`;
        const nickname = parsedUrl.searchParams.get('nickname') || '观影成员';
        const quality = (parsedUrl.searchParams.get('quality') || '4k-15m') as QualityPreset;

        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
          Connection: 'keep-alive',
          'X-Accel-Buffering': 'no',
        });
        res.flushHeaders();

        const send = (msg: ServerMessage) => {
          res.write(`data: ${JSON.stringify(msg)}\n\n`);
        };
        rooms.join(roomId, { clientId, send }, nickname, quality);

        const hb = setInterval(() => {
          res.write(`: heartbeat ${Date.now()}\n\n`);
        }, 20_000);

        req.on('close', () => {
          clearInterval(hb);
          rooms.leave(roomId, clientId, false);
        });
        return;
      }

      const actionMatch = apiPath.match(/^\/api\/rooms\/([^/]+)\/action$/);
      if (actionMatch && method === 'POST') {
        const roomId = decodeURIComponent(actionMatch[1]);
        const body = await readJsonBody<{ clientId: string; message: ClientMessage }>(req);
        if (body.message.type === 'PING') {
          sendJson(res, 200, {
            type: 'PONG',
            clientSendMs: body.message.clientSendMs,
            serverTsMs: Date.now(),
          });
          return;
        }
        rooms.handleMessage(roomId, body.clientId, body.message);
        sendJson(res, 200, { ok: true, state: rooms.getRoomSnapshot(roomId), serverTsMs: Date.now() });
        return;
      }

      // 7. Static SPA serving (supports relative assets under any subpath, GET & HEAD)
      if (staticDir && (method === 'GET' || method === 'HEAD')) {
        const relPath = pathname.replace(/^\/+/, '');
        const candidate = path.resolve(staticDir, relPath || 'index.html');
        if (
          candidate.startsWith(staticDir) &&
          fs.existsSync(candidate) &&
          fs.statSync(candidate).isFile()
        ) {
          const ext = path.extname(candidate).toLowerCase();
          const mime = MIME_TYPES[ext] || 'application/octet-stream';
          const cacheHeader =
            ext === '.html' || path.basename(candidate) === 'manifest.json'
              ? 'no-cache'
              : 'public, max-age=31536000, immutable';
          const size = fs.statSync(candidate).size;
          res.writeHead(200, {
            'Content-Type': mime,
            'Content-Length': String(size),
            'Cache-Control': cacheHeader,
          });
          if (method === 'HEAD') {
            res.end();
          } else {
            fs.createReadStream(candidate).pipe(res);
          }
          return;
        }

        // SPA fallback to index.html
        const indexHtml = path.join(staticDir, 'index.html');
        if (fs.existsSync(indexHtml)) {
          const size = fs.statSync(indexHtml).size;
          res.writeHead(200, {
            'Content-Type': 'text/html; charset=utf-8',
            'Content-Length': String(size),
            'Cache-Control': 'no-cache',
          });
          if (method === 'HEAD') {
            res.end();
          } else {
            fs.createReadStream(indexHtml).pipe(res);
          }
          return;
        }
      }

      sendJson(res, 404, { error: 'Not Found' });
    } catch (err: any) {
      const msg = err instanceof Error ? err.message : String(err);
      if (!res.headersSent) {
        sendJson(res, 500, { error: msg });
      } else {
        res.end();
      }
    }
  });

  const wss = attachWebSocketServer(server, rooms, (req) => auth.isAuthorized(req));

  return { server, wss, rooms, jellyfin, configStore };
}

// Start server when executed directly
const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const port = Number(process.env.PORT || 8088);
  const host = process.env.HOST || '0.0.0.0';
  const app = createAppServer();

  app.server.listen(port, host, () => {
    console.log(`[private-cinema] listening on http://${host}:${port}`);
  });

  const gracefulShutdown = async (sig: string) => {
    console.log(`[private-cinema] received ${sig}, cleaning up active Jellyfin transcode sessions...`);
    await app.rooms.shutdown();
    app.wss.close();
    app.server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 5000).unref();
  };

  process.on('SIGINT', () => void gracefulShutdown('SIGINT'));
  process.on('SIGTERM', () => void gracefulShutdown('SIGTERM'));
}
