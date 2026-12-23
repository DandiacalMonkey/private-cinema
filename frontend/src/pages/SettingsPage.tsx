import { useEffect, useState } from 'react';
import {
  ArrowLeft,
  CheckCircle2,
  ChevronRight,
  Cpu,
  Folder,
  FolderPlus,
  Loader2,
  Lock,
  RefreshCw,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import {
  api,
  type EncodingSummary,
  type FolderBrowseResponse,
  type LibrarySummary,
  type ScanStatusResponse,
} from '../api/client';

interface SettingsPageProps {
  onBack: () => void;
  onReconfigureJellyfin: () => void;
}

export function SettingsPage({ onBack, onReconfigureJellyfin }: SettingsPageProps) {
  const [encoding, setEncoding] = useState<EncodingSummary | null>(null);
  const [libraries, setLibraries] = useState<LibrarySummary[]>([]);
  const [folderTree, setFolderTree] = useState<FolderBrowseResponse | null>(null);
  const [scanStatus, setScanStatus] = useState<ScanStatusResponse | null>(null);
  const [targetLibraryName, setTargetLibraryName] = useState<string>('私人影院片库');
  const [collectionType, setCollectionType] = useState<'mixed' | 'tvshows' | 'movies'>('mixed');
  const [passcode, setPasscode] = useState('');
  const [busy, setBusy] = useState<string>('');
  const [notice, setNotice] = useState<string>('');
  const [error, setError] = useState<string>('');

  const loadAll = async () => {
    setError('');
    try {
      const [enc, libs, folders, scan] = await Promise.all([
        api.getEncoding().catch(() => null),
        api.getLibraries().catch(() => ({ libraries: [] })),
        api.browseFolders().catch(() => null),
        api.getScanStatus().catch(() => null),
      ]);
      setEncoding(enc);
      setLibraries(libs.libraries || []);
      if (libs.libraries?.length) {
        setTargetLibraryName(libs.libraries[0].name);
      }
      setFolderTree(folders);
      setScanStatus(scan);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : '加载设置失败');
    }
  };

  useEffect(() => {
    void loadAll();
  }, []);

  useEffect(() => {
    if (!scanStatus?.running) return;
    const t = setInterval(() => {
      void api.getScanStatus().then(setScanStatus).catch(() => {});
    }, 2500);
    return () => clearInterval(t);
  }, [scanStatus?.running]);

  const browseTo = async (p?: string) => {
    setError('');
    try {
      const data = await api.browseFolders(p);
      setFolderTree(data);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : '无法读取该目录');
    }
  };

  const handleApplyN6005 = async () => {
    setBusy('n6005');
    setError('');
    setNotice('');
    try {
      const resp = await api.applyN6005Preset();
      setEncoding(resp.encoding);
      setNotice('已一键写入 N6005 Intel QSV + VPP HDR 色调映射 + 低功耗硬编 + Noto 中文字体配置！');
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : '写入转码配置失败（需要管理员权限）');
    } finally {
      setBusy('');
    }
  };

  const handleAddFolder = async (folderPath: string) => {
    setBusy(folderPath);
    setError('');
    setNotice('');
    try {
      await api.addLibraryPath(targetLibraryName.trim() || '私人影院片库', folderPath, collectionType);
      const [libs, scan] = await Promise.all([
        api.getLibraries(),
        api.getScanStatus().catch(() => null),
      ]);
      setLibraries(libs.libraries || []);
      setScanStatus(scan);
      setNotice(`已将只读目录 ${folderPath} 加入「${targetLibraryName}」并触发扫描`);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : '添加目录失败');
    } finally {
      setBusy('');
    }
  };

  const handleRemoveFolder = async (libName: string, folderPath: string) => {
    setBusy(`rm:${folderPath}`);
    setError('');
    setNotice('');
    try {
      await api.removeLibraryPath(libName, folderPath);
      const libs = await api.getLibraries();
      setLibraries(libs.libraries || []);
      setNotice(`已从「${libName}」移除目录 ${folderPath}（不会删除任何影片文件）`);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : '移除目录失败');
    } finally {
      setBusy('');
    }
  };

  const handleRefreshScan = async () => {
    setBusy('scan');
    setNotice('');
    setError('');
    try {
      await api.refreshLibrary();
      setScanStatus({ running: true, progressPercent: 1 });
      setNotice('已触发 Jellyfin 后台扫描刮削，下方会实时显示扫描进度');
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : '触发扫描失败');
    } finally {
      setBusy('');
    }
  };

  const handleSavePasscode = async () => {
    setBusy('passcode');
    setNotice('');
    setError('');
    try {
      await api.setPasscode(passcode);
      setNotice(passcode.trim() ? '房间访问口令已更新' : '已关闭房间访问口令');
      setPasscode('');
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : '保存口令失败');
    } finally {
      setBusy('');
    }
  };

  const qsvOptimal =
    encoding &&
    encoding.hardwareAccelerationType === 'qsv' &&
    encoding.enableOpenClTonemapping &&
    !encoding.enableVppTonemapping &&
    encoding.enableLowPowerH264 &&
    encoding.enableFallbackFont;

  return (
    <div className="min-h-[100dvh] bg-[#090b10] safe-pt safe-pb safe-px">
      <div className="mx-auto max-w-4xl py-4 space-y-6">
        {/* Header */}
        <div className="flex items-center justify-between gap-3">
          <button
            type="button"
            onClick={onBack}
            className="flex items-center gap-1.5 rounded-xl bg-zinc-900 border border-white/10 px-3.5 py-2 text-xs sm:text-sm text-zinc-200 hover:bg-zinc-800"
          >
            <ArrowLeft className="h-4 w-4" />
            <span>返回</span>
          </button>
          <h1 className="text-lg font-bold text-white">影院与硬件设置</h1>
          <button
            type="button"
            onClick={onReconfigureJellyfin}
            className="rounded-xl bg-zinc-900 border border-white/10 px-3 py-2 text-xs text-zinc-400 hover:text-white"
          >
            更换 Jellyfin 授权
          </button>
        </div>

        {notice && (
          <div className="rounded-2xl bg-emerald-500/15 border border-emerald-500/30 px-4 py-3 text-xs sm:text-sm text-emerald-300 flex items-center gap-2">
            <CheckCircle2 className="h-4 w-4 shrink-0" />
            <span>{notice}</span>
          </div>
        )}
        {error && (
          <div className="rounded-2xl bg-rose-500/15 border border-rose-500/30 px-4 py-3 text-xs sm:text-sm text-rose-300">
            {error}
          </div>
        )}

        {/* 1. Intel N6005 QSV Hardware Acceleration Card */}
        <section className="rounded-3xl bg-zinc-900/80 border border-white/10 p-5 sm:p-6 space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-amber-400/15 text-amber-400">
                <Cpu className="h-5 w-5" />
              </div>
              <div>
                <h2 className="text-base font-bold text-white">Intel 核显 (QSV / N6005 等) 硬解配置</h2>
                <p className="text-xs text-zinc-400">
                  自动配置 QSV + OpenCL HDR 色调映射 + Low-Power 硬编 + Noto 中文字体
                </p>
              </div>
            </div>

            <button
              type="button"
              disabled={busy === 'n6005'}
              onClick={() => void handleApplyN6005()}
              className="flex items-center gap-2 rounded-xl bg-amber-400 px-4 py-2 text-xs font-bold text-black hover:bg-amber-300 disabled:opacity-50 transition"
            >
              {busy === 'n6005' && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              <span>{qsvOptimal ? '重新应用 N6005 最优配置' : '一键启用 N6005 最优硬解'}</span>
            </button>
          </div>

          {encoding && (
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-xs">
              <div className="rounded-xl bg-black/40 border border-white/10 p-3">
                <div className="text-zinc-500">加速引擎</div>
                <div className={`mt-1 font-semibold ${encoding.hardwareAccelerationType === 'qsv' ? 'text-emerald-400' : 'text-amber-300'}`}>
                  {encoding.hardwareAccelerationType.toUpperCase()}
                </div>
              </div>
              <div className="rounded-xl bg-black/40 border border-white/10 p-3">
                <div className="text-zinc-500">HDR 色调映射</div>
                <div
                  className={`mt-1 font-semibold ${
                    encoding.enableOpenClTonemapping && !encoding.enableVppTonemapping
                      ? 'text-emerald-400'
                      : 'text-amber-300'
                  }`}
                >
                  {encoding.enableOpenClTonemapping && !encoding.enableVppTonemapping
                    ? 'OpenCL 已开启'
                    : encoding.enableVppTonemapping
                      ? '需切换 OpenCL'
                      : '未开启'}
                </div>
              </div>
              <div className="rounded-xl bg-black/40 border border-white/10 p-3">
                <div className="text-zinc-500">Low-Power 硬编</div>
                <div className={`mt-1 font-semibold ${encoding.enableLowPowerH264 ? 'text-emerald-400' : 'text-zinc-400'}`}>
                  {encoding.enableLowPowerH264 ? 'H264/HEVC 已开' : '未开启'}
                </div>
              </div>
              <div className="rounded-xl bg-black/40 border border-white/10 p-3">
                <div className="text-zinc-500">中文字幕防方块</div>
                <div className={`mt-1 font-semibold ${encoding.enableFallbackFont ? 'text-emerald-400' : 'text-zinc-400'}`}>
                  {encoding.enableFallbackFont ? 'Noto CJK 已启用' : '未启用'}
                </div>
              </div>
            </div>
          )}
        </section>

        {/* 2. Read-only Media Folder Picker */}
        <section className="rounded-3xl bg-zinc-900/80 border border-white/10 p-5 sm:p-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-emerald-500/15 text-emerald-400">
                <ShieldCheck className="h-5 w-5" />
              </div>
              <div>
                <h2 className="text-base font-bold text-white">媒体库只读目录管理（:ro 隔离）</h2>
                <p className="text-xs text-zinc-400">
                  所有目录均以只读方式挂载，可随时自由勾选/取消 Jellyfin 扫描路径
                </p>
              </div>
            </div>

            <button
              type="button"
              disabled={busy === 'scan'}
              onClick={() => void handleRefreshScan()}
              className="flex items-center gap-1.5 rounded-xl bg-white/10 px-3.5 py-2 text-xs text-zinc-100 hover:bg-white/20"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${busy === 'scan' ? 'animate-spin' : ''}`} />
              <span>立即扫描片库</span>
            </button>
          </div>

          {/* Live Scan Progress Indicator */}
          {scanStatus?.running && (
            <div className="rounded-xl bg-amber-500/10 border border-amber-400/30 px-3.5 py-2.5 text-xs text-amber-200 flex items-center justify-between gap-3">
              <span className="flex items-center gap-2">
                <Loader2 className="h-3.5 w-3.5 animate-spin text-amber-400" />
                <span>Jellyfin 正在后台扫描刮削片库...</span>
              </span>
              <span className="font-mono font-semibold">{scanStatus.progressPercent}%</span>
            </div>
          )}

          {/* Current Jellyfin Libraries */}
          <div className="space-y-2.5">
            <div className="text-xs font-medium text-zinc-400">当前已挂载到 Jellyfin 的片库目录</div>
            {libraries.length === 0 ? (
              <div className="rounded-xl bg-black/40 border border-white/10 p-3 text-xs text-zinc-500">
                暂无媒体库，请从下方只读目录树中勾选目录添加
              </div>
            ) : (
              libraries.map((lib) => (
                <div key={lib.id} className="rounded-2xl bg-black/40 border border-white/10 p-3.5 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-sm font-semibold text-white">{lib.name}</span>
                    <span className="rounded-md bg-white/10 px-2 py-0.5 text-[10px] text-zinc-400">
                      {lib.collectionType === 'tvshows'
                        ? '电视剧库（仅认子目录+季集命名）'
                        : lib.collectionType === 'movies'
                          ? '电影库'
                          : '混合片库（不挑命名，推荐）'}
                    </span>
                  </div>
                  {lib.locations.length === 0 ? (
                    <div className="text-xs text-zinc-500">未关联路径</div>
                  ) : (
                    <div className="space-y-1.5">
                      {lib.locations.map((loc) => (
                        <div
                          key={loc}
                          className="flex items-center justify-between gap-2 rounded-lg bg-white/5 px-3 py-1.5 text-xs"
                        >
                          <span className="truncate font-mono text-zinc-300">{loc}</span>
                          <button
                            type="button"
                            disabled={busy === `rm:${loc}`}
                            onClick={() => void handleRemoveFolder(lib.name, loc)}
                            className="shrink-0 text-zinc-400 hover:text-rose-400 p-1"
                            title="从扫描列表移除"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              ))
            )}
          </div>

          {/* Interactive Read-Only Folder Tree Browser */}
          {folderTree && (
            <div className="rounded-2xl bg-black/45 border border-white/10 p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <span className="text-zinc-400">添加到片库：</span>
                  <input
                    type="text"
                    value={targetLibraryName}
                    onChange={(e) => setTargetLibraryName(e.target.value)}
                    className="rounded-lg bg-zinc-900 border border-white/15 px-2.5 py-1 text-xs text-white focus:outline-none focus:border-amber-400"
                    placeholder="片库名称"
                  />
                  <select
                    value={collectionType}
                    onChange={(e) => setCollectionType(e.target.value as 'mixed' | 'tvshows' | 'movies')}
                    className="rounded-lg bg-zinc-900 border border-white/15 px-2 py-1 text-xs text-zinc-200 focus:outline-none focus:border-amber-400"
                  >
                    <option value="mixed">混合片库（推荐，单部剧目录也能扫）</option>
                    <option value="tvshows">仅电视剧（需挂上一级总目录）</option>
                    <option value="movies">仅电影</option>
                  </select>
                </div>
                <div className="flex items-center gap-2 text-xs font-mono text-zinc-400">
                  {folderTree.parentPath && (
                    <button
                      type="button"
                      onClick={() => void browseTo(folderTree.parentPath!)}
                      className="rounded-lg bg-white/10 px-2.5 py-1 text-zinc-200 hover:bg-white/20"
                    >
                      上一级
                    </button>
                  )}
                  <span className="truncate max-w-[220px]">{folderTree.currentPath}</span>
                </div>
              </div>

              <div className="rounded-lg bg-white/5 px-3 py-2 text-[11px] text-zinc-400">
                扫描小贴士：如果单独挂载某一部剧（如 <code className="text-amber-300">某部电视剧</code>），请选用「混合片库」；若添加到「电视剧库」，请直接挂上一级总目录（如 <code className="text-amber-300">/media/vol1-media</code>），否则 Jellyfin 电视剧扫描器会忽略根目录里的裸文件。
              </div>

              <div className="max-h-64 overflow-y-auto divide-y divide-white/5">
                {folderTree.entries.length === 0 ? (
                  <div className="py-6 text-center text-xs text-zinc-500">该目录下无子文件夹</div>
                ) : (
                  folderTree.entries.map((entry) => (
                    <div
                      key={entry.fullPath}
                      className="flex items-center justify-between gap-2 py-2 text-xs"
                    >
                      <button
                        type="button"
                        onClick={() => entry.hasChildren && void browseTo(entry.fullPath)}
                        className="flex items-center gap-2 min-w-0 text-left text-zinc-200 hover:text-amber-300"
                      >
                        <Folder className="h-4 w-4 shrink-0 text-amber-400/80" />
                        <span className="truncate">{entry.name}</span>
                        {entry.videoCount > 0 && (
                          <span className="shrink-0 rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] text-emerald-300">
                            {entry.videoCount} 个视频
                          </span>
                        )}
                        {entry.hasChildren && <ChevronRight className="h-3.5 w-3.5 text-zinc-500 shrink-0" />}
                      </button>

                      <button
                        type="button"
                        disabled={busy === entry.fullPath}
                        onClick={() => void handleAddFolder(entry.fullPath)}
                        className="shrink-0 flex items-center gap-1 rounded-lg bg-amber-400/15 border border-amber-400/35 px-2.5 py-1 text-[11px] text-amber-300 hover:bg-amber-400/25"
                      >
                        {busy === entry.fullPath ? (
                          <Loader2 className="h-3 w-3 animate-spin" />
                        ) : (
                          <FolderPlus className="h-3 w-3" />
                        )}
                        <span>加入片库</span>
                      </button>
                    </div>
                  ))
                )}
              </div>
            </div>
          )}
        </section>

        {/* 3. Optional Room Passcode */}
        <section className="rounded-3xl bg-zinc-900/80 border border-white/10 p-5 sm:p-6 space-y-3">
          <div className="flex items-center gap-2 text-sm font-bold text-white">
            <Lock className="h-4 w-4 text-amber-400" />
            <span>可选：房间访问口令（防外网陌生人误入）</span>
          </div>
          <div className="flex flex-wrap gap-2">
            <input
              type="text"
              value={passcode}
              onChange={(e) => setPasscode(e.target.value)}
              placeholder="输入新口令（留空并保存即取消口令）"
              className="flex-1 min-w-[200px] rounded-xl bg-black/50 border border-white/10 px-3.5 py-2 text-xs sm:text-sm text-white focus:outline-none focus:border-amber-400"
            />
            <button
              type="button"
              disabled={busy === 'passcode'}
              onClick={() => void handleSavePasscode()}
              className="rounded-xl bg-white/10 px-4 py-2 text-xs font-medium text-white hover:bg-white/20"
            >
              保存口令
            </button>
          </div>
        </section>
      </div>
    </div>
  );
}
