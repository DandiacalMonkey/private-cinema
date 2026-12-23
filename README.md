<div align="center">

# 🎬 Private Cinema · NAS 私人电影院

**面向自建 NAS / Docker 的双人及多人同步 4K 观影应用**

局域网 Wi-Fi 原画零转码直连 · 异地外网按需核显转码 · 统一时间轴 Ready 缓冲门控 · 平板/手机 PWA 全屏影院

![TypeScript](https://img.shields.io/badge/TypeScript-5.7-3178C6?logo=typescript&logoColor=white)
![React](https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=black)
![Node.js](https://img.shields.io/badge/Node.js-22-339933?logo=node.js&logoColor=white)
![Docker](https://img.shields.io/badge/Docker-Compose-2496ED?logo=docker&logoColor=white)
![Jellyfin](https://img.shields.io/badge/Media-Jellyfin%2010.10-00A4DC?logo=jellyfin&logoColor=white)

</div>

---

## ✨ 项目简介

**Private Cinema** 专为「**家里局域网一台设备 + 异地外网一台设备**」同步看电影/追剧场景设计。它不依赖任何特定 NAS 厂商的私有接口或套件，**100% 通用开源方案**，只要有 Docker 即可在绿联 UGOS Pro、群晖、威联通、飞牛 fnOS、极空间、Unraid、PVE 或任意 Debian/Ubuntu 主机上运行。

底层通过 **Jellyfin + 宿主机核显直通（`/dev/dri`）+ 本地影视目录只读挂载（`:ro`）** 完成刮削、字幕音轨解析与按需硬解转码；上层通过轻量 **Node.js 单端口代理与房间同步状态机 + React/HLS PWA 前端** 提供接近原生 App 的影院级同步观影体验。

---

## 📸 界面预览

### 1. 同步影院播放器（支持不对称画质、手势控制与放映室状态 HUD）
![同步影院播放器](docs/screenshots/player.png)

### 2. 智能分剧海报墙 & 最近播放续播
![智能分剧海报墙与最近播放](docs/screenshots/library.png)

### 3. 放映室大厅（实时房间状态 & 独立画质预设）
![放映室大厅](docs/screenshots/lobby.png)

### 4. Intel 核显硬解一键优化 & 只读目录可视化管理
![核显硬解与只读目录管理](docs/screenshots/settings.png)

---

## 🚀 核心功能一览

### 1. 权威时钟同步 + Ready 缓冲门控
- **防抢跑 Ready 门控**：任意一方换片或拖动进度条时，房间进入 `BUFFERING` 状态，等待局域网端与异地转码端**全部缓冲就绪**后再按未来统一时间戳齐步起播。
- **NTP 最小 RTT 校时 + 无感追帧**：双人观影时自动平滑微调倍速收敛微小漂移，避免频繁硬 Seek 造成画面卡顿；单人观影自动关闭漂移干预，保持 60fps 丝滑解码。
- **放映室同步倍速**：支持 `0.5x ~ 2.0x` 全局同步倍速切换，服务端无跳变重新锚定时间轴，并按剧集自动记忆。
- **WebSocket + SSE 自动兜底**：优先 WebSocket 毫秒级通信，遇到部分反代不支持 Upgrade 时自动降级至 SSE + HTTP 控制通道。

### 2. 不对称画质 + 智能零转码直通（Smart Remux）
- **双端独立选档，互不影响**：家里 Wi-Fi 选「原画直通（0% GPU、0 公网上行）」，异地端按家宽上行自由选择 `4K 25M / 4K 15M / 1080P 8M / 720P 4M`。
- **码率优先零转码直通**：当片源本身码率低于所选档位且客户端支持对应编码（HEVC / H.264）时，自动走 Remux 直通，不触发核显重编码，大幅降低 NAS 负载。
- **同房间共享转码池**：多人选择相同画质与音轨参数时自动复用同一条 Jellyfin 转码会话，引用计数归零后自动回收 FFmpeg 进程，拒绝僵尸转码占满 CPU/内存。
- **跨端编码自适应**：iPad / iOS 自动走原生 HLS + HEVC 10bit 硬解；安卓平板/手机/桌面端走 `hls.js`（90–150s 提前预缓冲抗 5G 抖动），自动探测硬件 HEVC MSE，遇异常无缝回退 H.264。

### 3. 影院级移动端 / 平板播放器交互
- **手势全覆盖（兼容「一键 90° 强制横屏」模式）**：
  - **左右滑动**：全屏实时预览目标时间与差值，松手统一提交一次同步跳转；
  - **左半屏上下滑动**：软件暗化层调节观影亮度（25%～100%，深夜观影护眼）；
  - **右半屏上下滑动**：平滑调节播放器音量（iOS 端自动提示使用机身音量键）；
  - **双击操作**：左 1/3 快退 10 秒，右 1/3 快进 10 秒，中间暂停/继续。
- **实用观影工具**：
  - 拖动进度条时菜单锁定不隐藏，窄屏下底部工具栏支持横向滑动不裁切；
  - **一键 90° 强制横屏**：无需关闭手机/平板系统竖屏锁即可横屏全屏看片；
  - **锁屏防误触**：躺卧持握时一键锁屏屏蔽误触；
  - **画面比例切换**：`适应` / `铺满（去宽银幕黑边）` / `拉伸` 一键循环；
  - **播放器内「下一集」与「选集」抽屉**：不退全屏直接切集，并实时展示每集观看进度；
  - **外挂 WebVTT 字幕自定义**：支持无感切换不重启视频流，支持 `小 / 中 / 大` 字号与 `±0.5s` 时间偏移微调。

### 4. 智能片库、进度记录与安全隔离
- **智能剧集分组**：自动识别并清洗常见中文/资源命名格式，将平铺的剧集视频文件按目录聚合为剧集卡片并自然数字排序；同时保留「文件夹视图」按目录浏览。
- **跨端观看记录 & 按剧集记忆偏好**：服务端持久化每一集的播放进度（支持断点续播、「从头播放」与「最近播放」快捷栏），按剧集自动记住倍速、音轨与字幕偏好。
- **单端口反代 + 访问口令保护**：页面、API、WebSocket 与 HLS 分片全部收敛在单一端口（默认 `8088`），支持服务端 `HttpOnly` HMAC-SHA256 Cookie 口令鉴权与防爆破限流。
- **严格只读挂载（`:ro`）**：宿主机影视目录一律只读挂载，杜绝任何误删或修改原始片库文件的风险。

---

## 🏗️ 系统架构

```mermaid
flowchart LR
    subgraph Clients["观影终端（PWA / 浏览器）"]
        LAN["家里 iPad / 平板 (Wi-Fi)<br/>原画 Remux · 0% GPU"]
        WAN["异地平板 / 手机 (5G / 外网)<br/>4K 15M / 1080P 8M 按需硬解"]
    end

    subgraph Docker["NAS Docker Compose"]
        PC["private-cinema (:8088)<br/>Node.js 单端口反代 + WebSocket 房间同步<br/>播放记录 / 剧集偏好 / 口令鉴权"]
        JF["cinema-jellyfin (:8096)<br/>海报刮削 / 字幕音轨 / Intel QSV+OpenCL 硬解"]
        GPU["/dev/dri 核显直通"]
        MEDIA["宿主机影视目录 (:ro 只读挂载)"]
    end

    LAN <-->|"内网直连 WS + HLS"| PC
    WAN <-->|"IPv6 DDNS / 反代 / 组网 / 快捷访问"| PC
    PC <-->|"内部网络 API + HLS 代理与重写"| JF
    JF --- GPU
    JF -.->|":ro 只读"| MEDIA
    PC -.->|":ro 目录浏览"| MEDIA
```

---

## ⌨️ 手势与快捷键速查

| 操作场景 | 手势 / 快捷键 | 效果 |
| --- | --- | --- |
| 画面任意位置左右滑动 | 触摸横向拖动 | 实时预览进度，松手同步跳转 |
| 左半屏上下滑动 | 触摸纵向拖动 | 调节观影亮度（25%～100%） |
| 右半屏上下滑动 | 触摸纵向拖动 | 调节播放器音量（安卓/桌面端） |
| 画面左 / 中 / 右双击 | 双击 | 快退 10s / 播放暂停 / 快进 10s |
| 键盘播放控制 | `Space` / `K` | 同步播放 / 暂停 |
| 键盘快进快退 | `←` / `→` | 同步快退 / 快进 10 秒 |
| 键盘音量控制 | `↑` / `↓` / `M` | 音量 ±10% / 静音切换 |
| 键盘全屏与退出 | `F` / `Esc` | 切换全屏 / 关闭面板或退出全屏 |

---

## 📦 快速部署（Docker Compose）

### 1. 克隆仓库并准备环境变量

```bash
git clone https://github.com/DandiacalMonkey/private-cinema.git
cd private-cinema/deploy
cp .env.example .env
```

编辑 `deploy/.env`，按你的 NAS 实际路径与核显组 ID 修改：

```env
DATA_ROOT=/volume1/docker/private-cinema
MEDIA_DIR_1=/volume1/video
MEDIA_DIR_2=/volume1/downloads

# Intel 核显渲染组 ID（在 NAS 宿主机执行 stat -c '%g' /dev/dri/renderD128 查看）
RENDER_GID=105
VIDEO_GID=44

CINEMA_PORT=8088
JELLYFIN_PORT=8096
```

> 如需无核显（纯软解）或使用 NVIDIA/AMD 显卡，可直接调整 `deploy/docker-compose.yml` 中的 `devices` 与 `group_add` 配置。

### 2. 构建并启动容器

```bash
docker compose up -d --build
```

启动完成后会运行两个核心容器：
- `private-cinema`（端口 `8088`）：对外唯一需要暴露的访问入口；
- `cinema-jellyfin`（端口 `8096`）：底层媒体与硬解底座（如需首次初始化 Jellyfin 管理员账号可先访问 `:8096`）。

### 3. 首次使用引导

1. 浏览器打开 `http://<NAS-IP>:8088`，按向导输入 Jellyfin 管理员账号或 API Key 完成绑定；
2. 点击右上角 **设置**：
   - 在「核显硬解配置」中一键应用 Intel QSV + OpenCL HDR 色调映射预设（或前往 Jellyfin 后台自定义）；
   - 在「媒体库只读目录管理」中可视化勾选挂载的影视文件夹并点击扫描；
   - 设置「房间访问口令」以保护外网暴露时的访问安全。
3. 平板/手机浏览器打开页面后，点击浏览器菜单 **「添加到主屏幕」**，即可获得独立桌面图标与全屏 PWA 体验。

### 4. 异地外网访问方案（任选其一）

本应用所有 HTTP、HLS 与 WebSocket 流量均通过 `8088` 单端口通信，可无缝对接任意外网方式：
- **IPv6 + DDNS + 反向代理**（推荐，Nginx / Caddy 开启 WebSocket Upgrade 即可直连满速）；
- **P2P 组网**（Tailscale / EasyTier / ZeroTier，无需公网 IP）；
- **内网穿透 / NAS 快捷访问**（Cloudflare Tunnel / FRP / 绿联云或群晖自带反代通道）。

---

## 🛠️ 目录结构与本地开发

```text
.
├── backend/        # Node.js 22 + TypeScript 服务端（房间状态机、单端口反代、历史与偏好持久化）
├── frontend/       # React 19 + Vite + Tailwind CSS v4 + hls.js 前端 PWA
├── shared/         # 前后端共享的同步协议、画质预设与类型定义
├── deploy/         # Docker Compose 编排文件与 .env.example 模板
├── docs/           # 界面截图与文档资源
└── Dockerfile      # 前后端多阶段精简构建镜像
```

### 本地构建与测试

```bash
# 安装依赖
npm --prefix backend install && npm --prefix frontend install

# 构建前端与后端
npm run build

# 运行全量自动化测试（房间同步状态机、双 WebSocket 联调、口令鉴权、智能分剧、进度与偏好持久化、手势坐标映射）
npm test
```

---

## 🧰 技术栈

- **前端**：React 19 · TypeScript · Vite 6 · Tailwind CSS v4 · `hls.js` · Lucide Icons · PWA Manifest
- **后端**：Node.js 22 · Native `http` · `ws` · TypeScript · Zero-DB JSON 原子持久化
- **媒体底座**：`nyanmisaka/jellyfin` · Intel QSV / VAAPI · OpenCL BT.2390 HDR Tone Mapping · Noto CJK 字体
- **测试**：Vitest（后端 + 前端 19 项自动化用例）
