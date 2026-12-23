import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ConfigStore } from '../src/config.js';
import {
  JellyfinClient,
  cleanFolderTitle,
  groupFlattenedShowItems,
  type LibraryCardItem,
} from '../src/jellyfin.js';

describe('Jellyfin smart TV grouping & 10.10.x path scanning', () => {
  it('cleans common Chinese/PT torrent folder names into readable show titles', () => {
    expect(cleanFolderTitle('[bdys.me]The.Double.2024.EP01-40.HD1080P.X264.AAC')).toBe('The Double 2024');
    expect(
      cleanFolderTitle(
        '【高清剧集发布 example.com】示例剧集[60帧率版本][全30集][国语配音+中文字幕].2026.2160p.WEB-DL.H265.HDR.60fps.AAC-Demo',
      ),
    ).toBe('示例剧集');
    expect(cleanFolderTitle('示例剧集')).toBe('示例剧集');
  });

  it('groups flattened episode files by subfolder with natural numeric sorting while preserving single movies', () => {
    const mkCard = (id: string, name: string, type = 'Video'): LibraryCardItem => ({
      id,
      name,
      type,
      durationSec: 2700,
    });

    const { items, folderEpisodeMap } = groupFlattenedShowItems([
      { card: mkCard('ep10', '第10集'), filePath: '/media/vol1-media/示例剧集/示例剧集_第10集.mp4' },
      { card: mkCard('ep2', '第2集'), filePath: '/media/vol1-media/示例剧集/示例剧集_第2集.mp4' },
      { card: mkCard('ep1', '第1集'), filePath: '/media/vol1-media/示例剧集/示例剧集_第1集.mp4' },
      {
        card: mkCard('mov1', '奇异博士2', 'Movie'),
        filePath: '/media/vol1-media/Doctor.Strange.2160p/movie.mkv',
      },
      { card: mkCard('ser1', '进击的巨人', 'Series'), filePath: '/media/vol1-media/AOT' },
    ]);

    // 1 FolderSeries + 1 single Movie + 1 native Series = 3 cards (NOT 5!)
    expect(items).toHaveLength(3);

    const grouped = items.find((i) => i.type === 'FolderSeries');
    expect(grouped).toBeDefined();
    expect(grouped!.name).toBe('示例剧集');
    expect(grouped!.episodeCount).toBe(3);

    const eps = folderEpisodeMap.get(grouped!.id)!;
    expect(eps.map((e) => e.id)).toEqual(['ep1', 'ep2', 'ep10']);
    expect(eps.map((e) => e.episodeNumber)).toEqual([1, 2, 3]);
  });

  it('counts video files in listMediaFolders and sends Jellyfin 10.10.x PathInfo payload in addLibraryPath', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'jf-scan-test-'));
    const showDir = path.join(tmp, 'vol1-media', '示例剧集');
    fs.mkdirSync(showDir, { recursive: true });
    fs.writeFileSync(path.join(showDir, '01.mp4'), 'fake');
    fs.writeFileSync(path.join(showDir, '02.mkv'), 'fake');
    fs.writeFileSync(path.join(showDir, 'seed.torrent'), 'not-a-video');

    let capturedUrl = '';
    let capturedBody: any = null;
    const mockServer = http.createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(Buffer.from(c));
      const bodyStr = Buffer.concat(chunks).toString('utf-8');

      if (req.url?.includes('/Views')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ Items: [{ Id: 'lib1', Name: '私人影院片库', CollectionType: 'mixed' }] }));
        return;
      }
      if (req.url?.startsWith('/Library/VirtualFolders/Paths') && req.method === 'POST') {
        capturedUrl = req.url;
        capturedBody = JSON.parse(bodyStr);
        res.writeHead(204);
        res.end();
        return;
      }
      if (req.url?.startsWith('/Library/VirtualFolders')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify([{ ItemId: 'lib1', Name: '私人影院片库', Locations: [] }]));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('{}');
    });

    await new Promise<void>((r) => mockServer.listen(0, '127.0.0.1', r));
    const port = (mockServer.address() as { port: number }).port;

    try {
      const store = new ConfigStore(path.join(tmp, 'cfg'));
      store.update({
        jellyfinUrl: `http://127.0.0.1:${port}`,
        jellyfinApiKey: 'key',
        jellyfinUserId: 'u1',
      });
      const jf = new JellyfinClient(store, tmp);

      const list = jf.listMediaFolders(path.join(tmp, 'vol1-media'));
      expect(list.entries).toHaveLength(1);
      expect(list.entries[0].name).toBe('示例剧集');
      expect(list.entries[0].videoCount).toBe(2);

      await jf.addLibraryPath('私人影院片库', showDir, 'mixed');
      expect(capturedUrl).toContain('name=');
      expect(capturedUrl).toContain('refreshLibrary=true');
      expect(capturedBody?.PathInfo?.Path).toBe(showDir);
    } finally {
      await new Promise<void>((r) => mockServer.close(() => r()));
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
