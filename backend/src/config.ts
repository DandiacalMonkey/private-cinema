import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export interface AppConfig {
  jellyfinUrl: string;
  jellyfinApiKey: string;
  jellyfinUserId: string;
  jellyfinUsername: string;
  roomPasscode: string;
  sessionSecret: string;
}

export class ConfigStore {
  private readonly filePath: string;
  private config: AppConfig;

  constructor(dataDir?: string) {
    const dir = dataDir || process.env.DATA_DIR || path.resolve(process.cwd(), 'data');
    fs.mkdirSync(dir, { recursive: true });
    this.filePath = path.join(dir, 'config.json');
    this.config = this.load();
  }

  private load(): AppConfig {
    let saved: Partial<AppConfig> = {};
    try {
      if (fs.existsSync(this.filePath)) {
        saved = JSON.parse(fs.readFileSync(this.filePath, 'utf-8')) as Partial<AppConfig>;
      }
    } catch {
      saved = {};
    }

    const loaded: AppConfig = {
      jellyfinUrl: (
        process.env.JELLYFIN_URL ||
        saved.jellyfinUrl ||
        'http://cinema-jellyfin:8096'
      ).replace(/\/+$/, ''),
      jellyfinApiKey: process.env.JELLYFIN_API_KEY || saved.jellyfinApiKey || '',
      jellyfinUserId: process.env.JELLYFIN_USER_ID || saved.jellyfinUserId || '',
      jellyfinUsername: saved.jellyfinUsername || '',
      roomPasscode: process.env.ROOM_PASSCODE ?? saved.roomPasscode ?? '',
      sessionSecret: saved.sessionSecret || crypto.randomBytes(32).toString('hex'),
    };
    if (!saved.sessionSecret) {
      try {
        fs.writeFileSync(this.filePath, JSON.stringify(loaded, null, 2), 'utf-8');
      } catch {
        // Ignore if read-only test dir
      }
    }
    return loaded;
  }

  get(): AppConfig {
    return { ...this.config };
  }

  isConfigured(): boolean {
    return Boolean(this.config.jellyfinUrl && this.config.jellyfinApiKey && this.config.jellyfinUserId);
  }

  update(patch: Partial<AppConfig>): AppConfig {
    this.config = {
      ...this.config,
      ...patch,
      jellyfinUrl: (patch.jellyfinUrl ?? this.config.jellyfinUrl).replace(/\/+$/, ''),
    };
    fs.writeFileSync(this.filePath, JSON.stringify(this.config, null, 2), 'utf-8');
    return this.get();
  }
}
