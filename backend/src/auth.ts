import crypto from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { ConfigStore } from './config.js';

const COOKIE_NAME = 'pc_session';
const MAX_ATTEMPTS = 10;
const WINDOW_MS = 15 * 60 * 1000;

export class PasscodeAuth {
  private readonly failedAttempts = new Map<string, { count: number; resetAt: number }>();

  constructor(private readonly store: ConfigStore) {}

  private expectedToken(): string {
    const cfg = this.store.get();
    return crypto
      .createHmac('sha256', cfg.sessionSecret)
      .update(`passcode:${cfg.roomPasscode}`)
      .digest('hex');
  }

  private parseCookie(req: IncomingMessage, name: string): string {
    const raw = req.headers.cookie;
    if (!raw) return '';
    for (const part of raw.split(';')) {
      const idx = part.indexOf('=');
      if (idx < 0) continue;
      const k = part.slice(0, idx).trim();
      if (k === name) {
        return decodeURIComponent(part.slice(idx + 1).trim());
      }
    }
    return '';
  }

  isAuthorized(req: IncomingMessage): boolean {
    const cfg = this.store.get();
    if (!cfg.roomPasscode) return true;
    const token = this.parseCookie(req, COOKIE_NAME);
    if (!token) return false;
    const expected = this.expectedToken();
    const a = Buffer.from(token);
    const b = Buffer.from(expected);
    if (a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
  }

  getClientIp(req: IncomingMessage): string {
    const fwd = req.headers['x-forwarded-for'];
    if (typeof fwd === 'string' && fwd.trim()) {
      return fwd.split(',')[0].trim();
    }
    return req.socket.remoteAddress || 'unknown';
  }

  verifyAndIssueCookie(
    req: IncomingMessage,
    res: ServerResponse,
    passcodeInput: string,
  ): { ok: boolean; status: number; error?: string } {
    const cfg = this.store.get();
    if (!cfg.roomPasscode) {
      return { ok: true, status: 200 };
    }

    const ip = this.getClientIp(req);
    const now = Date.now();
    const rec = this.failedAttempts.get(ip);
    if (rec && rec.resetAt > now && rec.count >= MAX_ATTEMPTS) {
      const waitMin = Math.ceil((rec.resetAt - now) / 60_000);
      return { ok: false, status: 429, error: `尝试次数过多，请 ${waitMin} 分钟后再试` };
    }

    const a = Buffer.from((passcodeInput || '').trim());
    const b = Buffer.from(cfg.roomPasscode);
    const matches = a.length === b.length && crypto.timingSafeEqual(a, b);

    if (!matches) {
      const nextCount = rec && rec.resetAt > now ? rec.count + 1 : 1;
      this.failedAttempts.set(ip, { count: nextCount, resetAt: now + WINDOW_MS });
      return { ok: false, status: 403, error: '访问口令不正确' };
    }

    this.failedAttempts.delete(ip);
    this.setSessionCookie(req, res);
    return { ok: true, status: 200 };
  }

  setSessionCookie(req: IncomingMessage, res: ServerResponse): void {
    const cfg = this.store.get();
    if (!cfg.roomPasscode) {
      this.clearSessionCookie(res);
      return;
    }
    const isHttps =
      req.headers['x-forwarded-proto'] === 'https' || Boolean((req.socket as any).encrypted);
    const parts = [
      `${COOKIE_NAME}=${this.expectedToken()}`,
      'Path=/',
      'HttpOnly',
      'SameSite=Lax',
      `Max-Age=${30 * 24 * 3600}`,
    ];
    if (isHttps) parts.push('Secure');
    res.setHeader('Set-Cookie', parts.join('; '));
  }

  clearSessionCookie(res: ServerResponse): void {
    res.setHeader('Set-Cookie', `${COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`);
  }
}
