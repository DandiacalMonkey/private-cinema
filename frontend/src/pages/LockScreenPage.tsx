import { useState } from 'react';
import { Clapperboard, Loader2, Lock } from 'lucide-react';
import { api } from '../api/client';

interface LockScreenPageProps {
  onUnlocked: () => void;
}

export function LockScreenPage({ onUnlocked }: LockScreenPageProps) {
  const [passcode, setPasscode] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      await api.verifyPasscode(passcode);
      onUnlocked();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : '口令验证失败');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-[100dvh] flex items-center justify-center p-4 safe-pt safe-pb bg-[radial-gradient(ellipse_at_top,_rgba(245,158,11,0.14),_transparent_55%)]">
      <div className="w-full max-w-sm rounded-3xl bg-zinc-900/85 border border-white/10 p-6 sm:p-8 shadow-2xl backdrop-blur-xl">
        <div className="flex flex-col items-center text-center mb-6">
          <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-amber-400/15 border border-amber-400/35 text-amber-400 mb-3">
            <Clapperboard className="h-7 w-7" />
          </div>
          <h1 className="text-xl font-bold text-white">私人电影院</h1>
          <p className="mt-1 text-xs text-zinc-400">已开启服务端门禁保护，请输入访问口令</p>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="relative">
            <Lock className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-zinc-500" />
            <input
              type="password"
              value={passcode}
              onChange={(e) => setPasscode(e.target.value)}
              placeholder="输入私人影院访问口令"
              autoFocus
              required
              className="w-full rounded-xl bg-black/50 border border-white/10 pl-10 pr-3.5 py-3 text-sm text-white focus:outline-none focus:border-amber-400"
            />
          </div>

          {error && (
            <div className="rounded-xl bg-rose-500/15 border border-rose-500/30 px-3.5 py-2.5 text-xs text-rose-300">
              {error}
            </div>
          )}

          <button
            type="submit"
            disabled={loading}
            className="w-full flex items-center justify-center gap-2 rounded-xl bg-amber-400 py-3 text-sm font-bold text-black hover:bg-amber-300 active:scale-[0.99] disabled:opacity-50 transition"
          >
            {loading && <Loader2 className="h-4 w-4 animate-spin" />}
            <span>验证并进入</span>
          </button>
        </form>

        <p className="mt-4 text-center text-[11px] text-zinc-500">
          验证通过后本机 30 天免重复输入（HttpOnly 加密会话）
        </p>
      </div>
    </div>
  );
}
