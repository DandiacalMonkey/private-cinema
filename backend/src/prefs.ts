import fs from 'node:fs';
import path from 'node:path';
import type { SeriesPreferences } from '../../shared/protocol.js';

export class SeriesPrefsStore {
  private readonly filePath: string;
  private readonly map = new Map<string, SeriesPreferences>();

  constructor(dataDir?: string) {
    const dir = dataDir || process.env.DATA_DIR || path.resolve(process.cwd(), 'data');
    fs.mkdirSync(dir, { recursive: true });
    this.filePath = path.join(dir, 'series-prefs.json');
    this.load();
  }

  private load(): void {
    try {
      if (!fs.existsSync(this.filePath)) return;
      const raw = JSON.parse(fs.readFileSync(this.filePath, 'utf-8')) as SeriesPreferences[];
      if (Array.isArray(raw)) {
        for (const item of raw) {
          if (item && typeof item.seriesKey === 'string') {
            this.map.set(item.seriesKey, item);
          }
        }
      }
    } catch {
      // Start fresh on parse error
    }
  }

  private persist(): void {
    try {
      const list = Array.from(this.map.values()).sort((a, b) => b.updatedAtMs - a.updatedAtMs);
      fs.writeFileSync(this.filePath, JSON.stringify(list, null, 2), 'utf-8');
    } catch {
      // Ignore in read-only test env
    }
  }

  get(seriesKey: string): SeriesPreferences | undefined {
    const found = this.map.get(seriesKey);
    return found ? { ...found } : undefined;
  }

  getAll(): Record<string, SeriesPreferences> {
    const out: Record<string, SeriesPreferences> = {};
    for (const [k, v] of this.map.entries()) {
      out[k] = { ...v };
    }
    return out;
  }

  update(
    seriesKey: string,
    patch: Partial<Omit<SeriesPreferences, 'seriesKey' | 'updatedAtMs'>>,
    nowMs = Date.now(),
  ): SeriesPreferences {
    const prev = this.map.get(seriesKey);
    const next: SeriesPreferences = {
      ...(prev || { seriesKey, updatedAtMs: nowMs }),
      ...patch,
      seriesKey,
      updatedAtMs: nowMs,
    };
    this.map.set(seriesKey, next);
    this.persist();
    return { ...next };
  }
}
