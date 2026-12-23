# Private Cinema (NAS 私人电影院)

面向 NAS（如绿联 UGOS Pro / 群晖 / Debian Docker）部署的双人及多人同步观影应用，基于 **Jellyfin 核显硬解 + Node.js 单端口代理/房间状态机 + React/HLS PWA 播放器**，支持「家里 Wi-Fi 原画直连 + 异地外网按需硬解转码」不对称画质同步观看 4K 影片与电视剧。

## 核心特性

- **统一时间轴 + Ready 缓冲门控**：服务端维护权威时钟与 NTP 校时，任意一方拖动进度条时等待双方缓冲就绪再齐步起播；支持放映室同步倍速。
- **不对称独立画质 + 智能零转码直通（Smart Remux）**：
  - 局域网端优先原画直通（0% GPU 消耗），异地端可独立选择 4K 15Mbps / 1080P 8Mbps / 720P 4Mbps；
  - 片源码率低于所选档位且终端支持对应编码时自动走零转码 Remux；
  - 同一房间相同转码参数自动复用转码池，避免重复吃满 NAS 核显。
- **单端口反代 + 服务端访问口令**：所有页面、API、WebSocket（含 SSE 兜底）和 HLS 视频流全部走单一端口（默认 `8088`），支持 `HttpOnly` HMAC Cookie 房间口令鉴权。
- **只读挂载与可视化目录管理**：影视目录强制 `:ro` 只读挂载，应用内可浏览目录并一键添加至 Jellyfin 媒体库，支持电视剧智能按文件夹分剧、播放进度记录（续播）与按剧集记忆倍速/音轨/字幕偏好。
- **移动端/平板影院级播放体验**：
  - 支持 iPad（原生 HEVC HLS）、安卓平板/手机（`hls.js` + HEVC 自动探测与 H.264 降级）及桌面浏览器；
  - 支持左右滑动调进度、左屏亮度、右屏音量、双击快进/快退、一键 90° 强制横屏、锁屏防误触、画面比例切换（适应/铺满/拉伸）、播放器内选集抽屉与字幕字号/偏移微调。

## 目录结构

```text
.
├── backend/        # Node.js 22 + TypeScript 服务端（房间同步、单端口代理、播放记录与偏好）
├── frontend/       # React 19 + Vite + Tailwind v4 + hls.js 前端 PWA
├── shared/         # 前后端共享的房间同步协议与类型定义
├── deploy/         # Docker Compose 编排与 .env.example 模板
└── Dockerfile      # 多阶段构建镜像
```

## 快速部署（Docker Compose）

1. 复制并修改环境变量文件：
   ```bash
   cd deploy
   cp .env.example .env
   ```
   按需填写 `DATA_ROOT`（持久化数据目录）、`MEDIA_DIR_1` / `MEDIA_DIR_2`（宿主机影视目录，容器内只读挂载）以及 Intel 核显的 `RENDER_GID` / `VIDEO_GID`（可在宿主机通过 `stat -c '%g' /dev/dri/renderD128` 查看）。

2. 启动服务：
   ```bash
   docker compose up -d --build
   ```

3. 打开 `http://<NAS-IP>:8088`，按页面引导绑定 Jellyfin（`http://cinema-jellyfin:8096`），即可在设置页配置媒体目录、N6005/Intel QSV 硬解预设及访问口令。

## 本地开发与测试

```bash
# 安装依赖
npm --prefix backend install && npm --prefix frontend install

# 构建前后端
npm run build

# 运行全部自动化测试（后端 + 前端）
npm test
```
