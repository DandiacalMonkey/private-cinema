import { useState } from 'react';
import { Clapperboard, KeyRound, Loader2, UserCheck } from 'lucide-react';
import { api, type AppStatus } from '../api/client';

interface SetupPageProps {
  status: AppStatus;
  onConfigured: () => void;
}

export function SetupPage({ status, onConfigured }: SetupPageProps) {
  const [mode, setMode] = useState<'login' | 'apikey'>('login');
  const [jellyfinUrl, setJellyfinUrl] = useState(status.jellyfinUrl || 'http://cinema-jellyfin:8096');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      if (mode === 'login') {
        await api.loginJellyfin({ username: username.trim(), password, jellyfinUrl: jellyfinUrl.trim() });
      } else {
        await api.connectApiKey({ apiKey: apiKey.trim(), jellyfinUrl: jellyfinUrl.trim() });
      }
      onConfigured();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : '连接 Jellyfin 失败');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-[100dvh] flex items-center justify-center p-4 safe-pt safe-pb bg-[radial-gradient(ellipse_at_top,_rgba(245,158,11,0.14),_transparent_55%)]">
      <div className="w-full max-w-md rounded-3xl bg-zinc-900/85 border border-white/10 p-6 sm:p-8 shadow-2xl backdrop-blur-xl">
        <div className="flex items-center gap-3 mb-6">
          <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-amber-400/15 border border-amber-400/30 text-amber-400">
            <Clapperboard className="h-6 w-6" />
          </div>
          <div>
            <h1 className="text-xl font-bold text-white">首次连接私人影院</h1>
            <p className="text-xs text-zinc-400">
              {status.jellyfinReachable
                ? `已探测到内网 Jellyfin v${status.jellyfinVersion}`
                : '请输入 NAS 内部 Jellyfin 地址并授权'}
            </p>
          </div>
        </div>

        {/* Mode Toggle */}
        <div className="grid grid-cols-2 gap-1.5 rounded-xl bg-black/40 p-1 mb-5">
          <button
            type="button"
            onClick={() => setMode('login')}
            className={`flex items-center justify-center gap-1.5 rounded-lg py-2 text-xs font-medium transition ${
              mode === 'login' ? 'bg-amber-400 text-black' : 'text-zinc-400 hover:text-zinc-200'
            }`}
          >
            <UserCheck className="h-3.5 w-3.5" />
            账号密码一键连
          </button>
          <button
            type="button"
            onClick={() => setMode('apikey')}
            className={`flex items-center justify-center gap-1.5 rounded-lg py-2 text-xs font-medium transition ${
              mode === 'apikey' ? 'bg-amber-400 text-black' : 'text-zinc-400 hover:text-zinc-200'
            }`}
          >
            <KeyRound className="h-3.5 w-3.5" />
            粘贴 API 密钥
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label className="block text-xs text-zinc-400 mb-1.5">Jellyfin 内部地址</label>
            <input
              type="text"
              value={jellyfinUrl}
              onChange={(e) => setJellyfinUrl(e.target.value)}
              className="w-full rounded-xl bg-black/50 border border-white/10 px-3.5 py-2.5 text-sm text-zinc-100 focus:outline-none focus:border-amber-400"
              placeholder="http://cinema-jellyfin:8096"
              required
            />
          </div>

          {mode === 'login' ? (
            <>
              <div>
                <label className="block text-xs text-zinc-400 mb-1.5">Jellyfin 管理员用户名</label>
                <input
                  type="text"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  className="w-full rounded-xl bg-black/50 border border-white/10 px-3.5 py-2.5 text-sm text-zinc-100 focus:outline-none focus:border-amber-400"
                  placeholder="刚刚在 Jellyfin 创建的用户名"
                  autoComplete="username"
                  required
                />
              </div>
              <div>
                <label className="block text-xs text-zinc-400 mb-1.5">密码</label>
                <input
                  type="password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className="w-full rounded-xl bg-black/50 border border-white/10 px-3.5 py-2.5 text-sm text-zinc-100 focus:outline-none focus:border-amber-400"
                  placeholder="Jellyfin 登录密码"
                  autoComplete="current-password"
                />
              </div>
            </>
          ) : (
            <div>
              <label className="block text-xs text-zinc-400 mb-1.5">Jellyfin API 密钥</label>
              <input
                type="text"
                value={apiKey}
                onChange={(e) => setApiKey(e.target.value)}
                className="w-full rounded-xl bg-black/50 border border-white/10 px-3.5 py-2.5 text-sm font-mono text-zinc-100 focus:outline-none focus:border-amber-400"
                placeholder="粘贴 32 位 API Key"
                required
              />
            </div>
          )}

          {error && (
            <div className="rounded-xl bg-rose-500/15 border border-rose-500/30 px-3.5 py-2.5 text-xs text-rose-300">
              {error}
            </div>
          )}

          <button
            type="submit"
            disabled={loading}
            className="w-full flex items-center justify-center gap-2 rounded-xl bg-amber-400 py-3 text-sm font-semibold text-black hover:bg-amber-300 active:scale-[0.99] disabled:opacity-50 transition"
          >
            {loading && <Loader2 className="h-4 w-4 animate-spin" />}
            <span>{mode === 'login' ? '登录并自动生成 API 密钥' : '保存并连接'}</span>
          </button>
        </form>

        <p className="mt-4 text-center text-[11px] text-zinc-500">
          凭证仅保存在 NAS 本地 `/volume1/docker/private-cinema/app-data/`，不对外暴露
        </p>
      </div>
    </div>
  );
}
