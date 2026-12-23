import http from 'node:http';
import https from 'node:https';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { ConfigStore } from './config.js';

/**
 * Strip api_key from a URL/query string so Jellyfin credentials never leak to the browser,
 * and convert root-absolute Jellyfin paths (/Videos/...) to proxy-relative URLs.
 */
export function sanitizePlaylistUri(uri: string, currentDirPath: string): string {
  const trimmed = uri.trim();
  if (!trimmed) return trimmed;

  // Split path & query
  const qIdx = trimmed.indexOf('?');
  const rawPath = qIdx >= 0 ? trimmed.slice(0, qIdx) : trimmed;
  const rawQuery = qIdx >= 0 ? trimmed.slice(qIdx + 1) : '';

  let cleanQuery = '';
  if (rawQuery) {
    const params = new URLSearchParams(rawQuery);
    params.delete('api_key');
    params.delete('ApiKey');
    cleanQuery = params.toString();
  }

  let outPath = rawPath;
  if (rawPath.startsWith('http://') || rawPath.startsWith('https://')) {
    try {
      const parsed = new URL(rawPath);
      outPath = computeRelativeProxyPath(parsed.pathname, currentDirPath);
    } catch {
      outPath = rawPath;
    }
  } else if (rawPath.startsWith('/')) {
    outPath = computeRelativeProxyPath(rawPath, currentDirPath);
  }

  return cleanQuery ? `${outPath}?${cleanQuery}` : outPath;
}

/**
 * Computes a relative path from the directory of the current proxied Jellyfin resource
 * (e.g., `/Videos/123/` -> `/Videos/123/hls1/main/0.ts` becomes `hls1/main/0.ts`,
 * or `/Other/foo` becomes `../../Other/foo`).
 */
function computeRelativeProxyPath(targetJellyfinPath: string, currentDirPath: string): string {
  const fromParts = currentDirPath.split('/').filter(Boolean);
  const toParts = targetJellyfinPath.split('/').filter(Boolean);

  let common = 0;
  while (common < fromParts.length && common < toParts.length && fromParts[common] === toParts[common]) {
    common++;
  }

  const ups = fromParts.length - common;
  const downs = toParts.slice(common);
  const rel = [...Array(ups).fill('..'), ...downs].join('/');
  return rel || '.';
}

/**
 * Rewrites HLS master & media playlists (.m3u8) so all segment/playlist/init-map URIs
 * stay relative to the proxy path and never expose Jellyfin api_key.
 */
export function rewriteM3u8Content(content: string, jellyfinRequestPath: string): string {
  const slashIdx = jellyfinRequestPath.lastIndexOf('/');
  const currentDir = slashIdx >= 0 ? jellyfinRequestPath.slice(0, slashIdx + 1) : '/';

  return content
    .split('\n')
    .map((rawLine) => {
      const hasCr = rawLine.endsWith('\r');
      const line = hasCr ? rawLine.slice(0, -1) : rawLine;
      const trimmed = line.trim();

      if (!trimmed) return rawLine;

      // Rewrite URI="..." inside tags such as #EXT-X-MAP, #EXT-X-MEDIA, #EXT-X-KEY
      if (trimmed.startsWith('#')) {
        if (!line.includes('URI="')) return rawLine;
        const rewritten = line.replace(/URI="([^"]+)"/g, (_m, uri: string) => {
          return `URI="${sanitizePlaylistUri(uri, currentDir)}"`;
        });
        return hasCr ? `${rewritten}\r` : rewritten;
      }

      const rewritten = sanitizePlaylistUri(trimmed, currentDir);
      return hasCr ? `${rewritten}\r` : rewritten;
    })
    .join('\n');
}

/**
 * Reverse-proxies `/api/jf/raw/<jellyfin-path>` to the internal Jellyfin container.
 * Supports streaming binary HLS segments, Range requests, images, VTT subtitles, and .m3u8 rewriting.
 */
export function proxyJellyfinRequest(
  req: IncomingMessage,
  res: ServerResponse,
  jellyfinRawPathAndQuery: string,
  store: ConfigStore,
): void {
  const cfg = store.get();
  if (!cfg.jellyfinUrl || !cfg.jellyfinApiKey) {
    res.writeHead(503, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Jellyfin 未配置' }));
    return;
  }

  const normalized = jellyfinRawPathAndQuery.startsWith('/')
    ? jellyfinRawPathAndQuery
    : `/${jellyfinRawPathAndQuery}`;
  const targetUrl = new URL(normalized, cfg.jellyfinUrl);
  const isM3u8Path = targetUrl.pathname.toLowerCase().endsWith('.m3u8');

  const forwardHeaders: Record<string, string | string[]> = {
    'X-Emby-Token': cfg.jellyfinApiKey,
    Authorization: `MediaBrowser Client="PrivateCinema", Device="NAS-Server", DeviceId="private-cinema-server", Version="1.0.0", Token="${cfg.jellyfinApiKey}"`,
  };
  if (req.headers.range) forwardHeaders.range = req.headers.range;
  if (req.headers['if-none-match']) forwardHeaders['if-none-match'] = req.headers['if-none-match'];
  if (req.headers['if-modified-since']) forwardHeaders['if-modified-since'] = req.headers['if-modified-since'];
  if (req.headers.accept) forwardHeaders.accept = req.headers.accept;
  // Ask upstream for uncompressed playlist so we can rewrite cleanly
  if (isM3u8Path) {
    forwardHeaders['accept-encoding'] = 'identity';
  }

  const transport = targetUrl.protocol === 'https:' ? https : http;
  const upstreamReq = transport.request(
    {
      protocol: targetUrl.protocol,
      hostname: targetUrl.hostname,
      port: targetUrl.port || (targetUrl.protocol === 'https:' ? 443 : 80),
      path: `${targetUrl.pathname}${targetUrl.search}`,
      method: req.method || 'GET',
      headers: forwardHeaders,
    },
    (upstreamRes) => {
      const status = upstreamRes.statusCode || 502;
      const contentType = String(upstreamRes.headers['content-type'] || '');
      const isM3u8 =
        isM3u8Path ||
        contentType.includes('application/vnd.apple.mpegurl') ||
        contentType.includes('application/x-mpegurl');

      if (isM3u8 && status >= 200 && status < 300) {
        const chunks: Buffer[] = [];
        upstreamRes.on('data', (c: Buffer) => chunks.push(c));
        upstreamRes.on('end', () => {
          const original = Buffer.concat(chunks).toString('utf-8');
          const rewritten = rewriteM3u8Content(original, targetUrl.pathname);
          const buf = Buffer.from(rewritten, 'utf-8');
          res.writeHead(status, {
            'Content-Type': 'application/vnd.apple.mpegurl; charset=utf-8',
            'Content-Length': String(buf.byteLength),
            'Cache-Control': 'no-cache, no-store, must-revalidate',
          });
          res.end(buf);
        });
        return;
      }

      const outHeaders: Record<string, string | string[]> = {};
      const passList = [
        'content-type',
        'content-length',
        'content-range',
        'accept-ranges',
        'etag',
        'last-modified',
        'cache-control',
      ];
      for (const h of passList) {
        const val = upstreamRes.headers[h];
        if (val !== undefined) outHeaders[h] = val;
      }
      res.writeHead(status, outHeaders);
      res.flushHeaders();
      upstreamRes.pipe(res);
    },
  );

  upstreamReq.on('error', (err) => {
    if (!res.headersSent) {
      res.writeHead(502, { 'Content-Type': 'application/json' });
    }
    res.end(JSON.stringify({ error: `上游 Jellyfin 代理失败: ${err.message}` }));
  });

  req.on('close', () => {
    if (!upstreamReq.destroyed) {
      upstreamReq.destroy();
    }
  });

  upstreamReq.end();
}
