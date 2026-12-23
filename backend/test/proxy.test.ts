import { describe, expect, it } from 'vitest';
import { rewriteM3u8Content } from '../src/proxy.js';

describe('HLS .m3u8 relative path & api_key sanitizer', () => {
  it('strips api_key and converts root-absolute URIs to proxy-relative paths', () => {
    const master = [
      '#EXTM3U',
      '#EXT-X-STREAM-INF:BANDWIDTH=15000000,RESOLUTION=3840x2160',
      'main.m3u8?DeviceId=pc-1&PlaySessionId=abc&api_key=SECRET123',
      '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a1",URI="/Videos/item1/audio.m3u8?api_key=SECRET123&idx=1"',
    ].join('\n');

    const out = rewriteM3u8Content(master, '/Videos/item1/master.m3u8');
    expect(out).not.toContain('SECRET123');
    expect(out).toContain('main.m3u8?DeviceId=pc-1&PlaySessionId=abc');
    expect(out).toContain('URI="audio.m3u8?idx=1"');
  });

  it('rewrites #EXT-X-MAP init segment and .m4s segments for HEVC fMP4 playlists', () => {
    const mediaPlaylist = [
      '#EXTM3U',
      '#EXT-X-VERSION:7',
      '#EXT-X-MAP:URI="/Videos/item1/hls1/main/-1.mp4?PlaySessionId=abc&api_key=TOPSECRET"',
      '#EXTINF:3.000,',
      '/Videos/item1/hls1/main/0.mp4?PlaySessionId=abc&api_key=TOPSECRET',
    ].join('\n');

    const out = rewriteM3u8Content(mediaPlaylist, '/Videos/item1/hls1/main/main.m3u8');
    expect(out).not.toContain('TOPSECRET');
    expect(out).toContain('URI="-1.mp4?PlaySessionId=abc"');
    expect(out).toContain('\n0.mp4?PlaySessionId=abc');
  });
});
