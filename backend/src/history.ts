import fs from 'node:fs';
import path from 'node:path';
import type { RoomMediaInfo, WatchProgressRecord } from '../../shared/protocol.js';

export class WatchHistoryStore {
  private readonly filePath: string;
  private readonly records = new Map<string, WatchProgressRecord>();
  private dirty = false;
  private flushTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(dataDir?: string) {
    const dir = dataDir || process.env.DATA_DIR || path.resolve(process.cwd(), 'data');
    fs.mkdirSync(dir, { recursive: true });
    this.filePath = path.join(dir, 'history.json');
    this.load();
  }

  private load(): void {
    try {
      if (!fs.existsSync(this.filePath)) return;
      const raw = JSON.parse(fs.readFileSync(this.filePath, 'utf-8')) as WatchProgressRecord[];
      if (Array.isArray(raw)) {
        for (const r of raw) {
          if (r && typeof r.itemId === 'string') {
            this.records.set(r.itemId, r);
          }
        }
      }
    } catch {
      // Ignore corrupt file and start fresh
    }
  }

  recordProgress(
    media: RoomMediaInfo,
    positionSec: number,
    nowMs = Date.now(),
    immediateFlush = false,
  ): WatchProgressRecord | null {
    if (!media?.itemId || !Number.isFinite(positionSec) || positionSec < 0) return null;
    // Ignore tiny accidental < 3s opens unless a record already exists
    const existing = this.records.get(media.itemId);
    if (!existing && positionSec < 3) return null;

    const durationSec = media.durationSec > 0 ? media.durationSec : existing?.durationSec || 0;
    const clampedPos = durationSec > 0 ? Math.min(positionSec, durationSec) : positionSec;
    const percent =
      durationSec > 0 ? Math.min(100, Math.round((clampedPos / durationSec) * 100)) : 0;
    const remaining = durationSec > 0 ? durationSec - clampedPos : Infinity;
    const completed = durationSec > 0 && (percent >= 92 || (durationSec >= 300 && remaining <= 90));

    const entry: WatchProgressRecord = {
      itemId: media.itemId,
      title: media.title,
      seriesName: media.seriesName,
      seasonEpisode: media.seasonEpisode,
      posterUrl: media.posterUrl,
      positionSec: Math.round(clampedPos),
      durationSec: Math.round(durationSec),
      percent,
      completed,
      updatedAtMs: nowMs,
    };

    this.records.set(media.itemId, entry);
    this.dirty = true;

    if (immediateFlush) {
      this.flushNow();
    } else if (!this.flushTimer) {
      this.flushTimer = setTimeout(() => {
        this.flushTimer = null;
        this.flushNow();
      }, 4000);
    }
    return entry;
  }

  get(itemId: string): WatchProgressRecord | undefined {
    return this.records.get(itemId);
  }

  listRecent(limit = 30): WatchProgressRecord[] {
    return Array.from(this.records.values())
      .sort((a, b) => b.updatedAtMs - a.updatedAtMs)
      .slice(0, limit);
  }

  getMap(): Record<string, WatchProgressRecord> {
    const out: Record<string, WatchProgressRecord> = {};
    for (const [k, v] of this.records.entries()) {
      out[k] = v;
    }
    return out;
  }

  remove(itemId: string): void {
    if (this.records.delete(itemId)) {
      this.dirty = true;
      this.flushNow();
    }
  }

  flushNow(): void {
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    if (!this.dirty) return;
    this.dirty = false;
    try {
      const sorted = Array.from(this.records.values()).sort((a, b) => b.updatedAtMs - a.updatedAtMs);
      fs.writeFileSync(this.filePath, JSON.stringify(sorted, null, 2), 'utf-8');
    } catch {
      // Ignore write error in read-only test env
    }
  }
}
