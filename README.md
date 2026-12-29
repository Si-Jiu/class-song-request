# 班级点歌台（Class Song Request）

面向班级多媒体一体机与校园内网的点歌系统：同学提交歌曲/视频链接，班委（IT Helper）在审核后台确认后，后端自动调用 `yt-dlp` + `ffmpeg` 下载并转码到班级曲库；搭配可在管理员后台本地化搜索、解密与导入的 **Apple Music 风格逐字歌词引擎**，以及独立只读的教室纯播放器。

- **前端**：Vanilla JS + Vite + MDUI v2（Material Design 3 / Material You，动态取色 + 浅/深色自适应）
- **后端**：Python FastAPI + SQLite（WAL）+ `yt-dlp` + `ffmpeg` + SSE 实时进度与歌词同步推送
- **部署**：Docker Compose 一键启动（主站/管理后台 `8080` 与纯播放器 `8081` 端口隔离）

---

## 核心功能（Features）

### 1. 点歌台与审核管理（`8080` 端口）
- **多平台投稿与安全校验**：支持同学提交歌曲/视频链接，内置 URL 合法性与 SSRF 防护、重复曲目过滤与同 IP 提交频率限制（10 分钟窗口）。
- **自动化媒体流水线**：班委审核通过后，后端并发调用 `yt-dlp` + `ffmpeg` 自动下载与转码，并通过 SSE 实时同步任务队列与下载进度；支持一键驳回、删除与失败重试。
- **精细化系统设置**：支持自定义班级名称、控制公开试听与下载权限（`public_preview`）、开关自动匹配歌词（`auto_fetch_lyrics`），并支持挂载 `./cookies/cookies.txt` 以适配需登录 Cookie 的站源。

### 2. 本地化歌词管理面板（`8080` 管理员后台）
- **管理端检索、本地持久化**：所有外部歌词请求均严格收口在管理员后台触发，解析后的歌词结构持久化存储在本地 SQLite 中。
- **多源聚合与智能打分匹配**：内置 QQ 音乐（QRC 逐字）、网易云音乐（YRC 逐字 / LRC 逐行）、酷狗音乐（KRC 逐字 / LRC 逐行）与 LRCLIB 四大音源，自动清洗 B 站/YouTube 噪声标题并智能区分「逐字 / 逐行 / 纯文本 / 待检测」。
- **可视化校对与手动导入**：
  - 支持搜索结果片段预览、毫秒级时间轴偏移校准（`offset_ms`，保存后通过 SSE 实时同步给所有在线播放器）与手动覆盖保护。
  - 支持直接上传歌词文件或粘贴纯文本导入，覆盖 `.qrc`（含十六进制与 QMC1 本地加密）、`.krc`（含 `krc1` 二进制加密与内嵌翻译/音译）、`.yrc`、`.lrc`（含增强逐字 `<mm:ss.xx>`）、`.ttml`（Apple Music / AMLL，含双人合唱与背景人声）、Lyricify Syllable 与纯文本。

### 3. 教室纯播放器（`8081` 端口，严格只读）
- **端口级安全只读隔离**：Nginx 在 `8081` 端口仅放行 `GET` 曲库、媒体流、本地缓存歌词与 SSE 推送，屏蔽所有写接口与管理接口，且播放端绝不发起外部歌词网络请求。
- **Apple Music 风格沉浸式逐字歌词舞台（`G` 键切换）**：
  - **动态流体背景**：双层封面高斯模糊漂移背景，贴合曲目视觉色调。
  - **60fps 逐字动效**：平滑渐变扫光、逐字随唱上浮（完成保持不回落）、长音发光强调与周围行渐进景深模糊（鼠标悬停或浏览时自动清晰）。
  - **交互与排布细节**：防打扰平滑居中滚动（手动滚轮/触摸浏览锁定 3.5 秒并显示「回到当前句」按钮）、点击任意行跳转对应时间点、间奏/前奏白色三点平滑展开与呼吸波浪动效、双人合唱左右对齐、背景和声渲染，以及译文（「译」）与音译/罗马音（「音」）独立开关。
- **流畅媒体体验与快捷键**：支持音/视频无缝切换（视频伴随歌词、画中画、全屏）、列表循环/单曲循环/随机播放、倍速与音量记忆、响应式播放列表抽屉（搜索/音视频筛选/排序）及完整快捷键控制（`Space`/`K`、`←`/`→`、`P`/`N`、`↑`/`↓`、`M`、`L`、`F`、`G`、`Q`）。

---

## 快速启动

1. **配置环境变量（推荐修改管理员密码）**

   ```bash
   cp .env.example .env
   # 编辑 .env，将 ADMIN_PASSWORD 修改为你的管理密码
   ```

2. **拉取镜像并启动服务**

   ```bash
   docker compose pull
   docker compose up -d
   ```

3. **访问系统**
   - 同学点歌页 / 管理员审核后台：`http://<服务器IP>:8080`
   - 教室纯播放器页面（独立端口）：`http://<服务器IP>:8081`
   - 点击右上角「管理后台」或左侧/底部导航「审核管理」即可使用管理员密码登录（默认密码为 `admin123`）。

### 使用预构建镜像（GHCR）

每个 `vX.Y.Z` 版本标签推送后，GitHub Actions 会自动构建多架构镜像（`linux/amd64`、`linux/arm64`）至 GitHub Container Registry 并发布 GitHub Release（附带 `docker-compose.release.yml`）：

```bash
docker pull ghcr.io/si-jiu/class-song-request/backend:latest
docker pull ghcr.io/si-jiu/class-song-request/frontend:latest

# 或下载 Release 中的 docker-compose.release.yml 后直接启动
docker compose -f docker-compose.release.yml up -d
```

发布新版本标签示例：
```bash
git tag v1.0.0
git push origin v1.0.0
```

---

## 目录说明

- `./downloads/`：审核通过并自动下载完成后的歌曲文件目录（可直接从宿主机拷走或用班级播放器播放，也可在网页「已下载」页面直接试听或下载）。
- `./data/`：SQLite 数据库与自动生成的签名密钥。
- `./cookies/`：可选。若需下载 Bilibili 高画质、YouTube 会员/防风控视频，可将浏览器导出的 Netscape 格式 Cookie 保存为 `./cookies/cookies.txt`。

---

## 常见问题

### 1. 如何更新镜像或升级 `yt-dlp` 到最新版本？
```bash
docker compose pull
docker compose up -d
```

### 2. 常见环境变量
| 变量名 | 默认值 | 说明 |
| --- | --- | --- |
| `IMAGE_TAG` | `latest` | GHCR 预构建镜像标签（可设为具体版本如 `v1.0.0`） |
| `APP_PORT` | `8080` | Web 主站访问端口（点歌台与审核后台） |
| `PLAYER_PORT` | `8081` | 纯播放器独立访问端口 |
| `ADMIN_PASSWORD` | `admin123` | 管理员登录密码 |
| `MAX_CONCURRENT_DOWNLOADS` | `2` | 最大并发下载数 |
| `MAX_FILESIZE_MB` | `150` | 单文件最大体积限制（MB） |
| `RATE_LIMIT_PER_10MIN` | `15` | 单 IP 每 10 分钟提交次数上限 |

### 3. 运行测试
```bash
# 后端测试（本地，需 Python 3.12+ 与 ffmpeg；pytest 已拆分至 requirements-dev.txt）
pip install -r backend/requirements-dev.txt
DATA_DIR=/tmp/csr-test-data DOWNLOAD_DIR=/tmp/csr-test-dl PYTHONPATH=backend pytest backend/tests -v

# 前端单元测试
node --test frontend/tests/*.test.mjs
```
> 生产镜像不再内置 `pytest`。如需在容器内运行后端测试，请先执行：
> `docker compose exec backend sh -c "pip install -r requirements-dev.txt && pytest -v"`

---

## 致谢与开源参考（Acknowledgements）

本项目的歌词系统设计与核心组件实现参考并受益于以下优秀开源项目，在此深表感谢：

- **[WXRIW/Lyricify-Lyrics-Helper](https://github.com/WXRIW/Lyricify-Lyrics-Helper)**（**Apache License 2.0**，Copyright 2023 XY Wang, WXRIW）
  - 特别感谢该项目在多平台逐字歌词领域的开源探索与清晰实现。本项目后端（[decrypters.py](backend/app/lyrics/decrypters.py)、[qqmusic.py](backend/app/lyrics/providers/qqmusic.py)、[parsers.py](backend/app/lyrics/parsers.py) 等）参考了其 QQ 音乐移动端搜索与 QRC 歌词获取接口调用方式，完整移植了其 QQ 音乐自定义 3DES（`Decrypter/Qrc/DESHelper.cs`）解密算法的 Python 实现，并参考了 QRC / KRC / YRC / TTML / Lyricify Syllable 多格式歌词的解析规范与视觉体验思路。
  - 同时一并致谢其上游致谢项目：**LyricParser**（MIT）与 **163MusicLyrics**（Apache-2.0）。
- **[AMLL / Apple Music Like Lyrics](https://github.com/amll-dev/applemusic-like-lyrics)**（**AGPL-3.0-only**）
  - 独立播放器前端使用其 `@applemusic-like-lyrics/core`、`@applemusic-like-lyrics/react` 与 `@applemusic-like-lyrics/react-full` 组件实现逐字歌词舞台、动态背景与播放器界面。

| 项目 | 用途说明 | 开源许可证 |
| --- | --- | --- |
| [Lyricify-Lyrics-Helper](https://github.com/WXRIW/Lyricify-Lyrics-Helper) | QQ 音乐自定义 3DES 解密算法、多源搜索与歌词解析参考 | Apache-2.0 |
| [AMLL / Apple Music Like Lyrics](https://github.com/amll-dev/applemusic-like-lyrics) | 播放器逐字歌词舞台、背景渲染与 React 组件 | AGPL-3.0-only |
| [LRCLIB](https://github.com/tranxuanthang/lrclib) | 开放歌词数据源接口参考与服务接入 | MIT |
| [MDUI](https://github.com/zdhxiong/mdui) | 前端 Material Design 3 / Material You 组件库 | MIT |
| [Material Icons](https://marella.github.io/material-icons/demo/) | 界面图标字体资源 | Apache-2.0 |
| [Fontsource Roboto](https://fontsource.org/fonts/roboto) | Roboto 字体资源 | OFL-1.1 |
| [FastAPI](https://github.com/fastapi/fastapi) | 后端异步 Web API 框架 | MIT |
| [yt-dlp](https://github.com/yt-dlp/yt-dlp) | 多平台音视频信息解析与媒体下载引擎 | Unlicense |
| [Uvicorn](https://uvicorn.dev/) / [HTTPX](https://github.com/encode/httpx) | ASGI 服务器与异步 HTTP 客户端 | BSD-3-Clause |
| [FFmpeg](https://ffmpeg.org/) | 音频/视频转码与封装处理 | LGPL-2.1+ / GPL（容器运行时工具） |

---

## 开源许可说明（License）

本项目采用 **GNU Affero General Public License v3.0 only（AGPL-3.0-only）** 许可，Copyright (C) 2026 Si-Jiu。完整许可证文本见 [LICENSE](LICENSE)。

- **项目源代码**：<https://github.com/Si-Jiu/class-song-request>
- **第三方组件、修改说明与许可证**：见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)
- **后端移植代码**：`decrypters.py`、`parsers.py`、`providers/qqmusic.py` 等文件移植并修改自 Apache-2.0 许可的 [WXRIW/Lyricify-Lyrics-Helper](https://github.com/WXRIW/Lyricify-Lyrics-Helper)（Copyright 2023 XY Wang, WXRIW），已按 Apache-2.0 要求保留来源、修改说明及许可证副本（见 [LICENSES/Apache-2.0.txt](LICENSES/Apache-2.0.txt)）。
- **前端第三方组件**：完整许可证与版权声明随 Web 构建产物一同分发，构建后可在 `/LICENSE.txt` 与 `/THIRD_PARTY_NOTICES.txt` 查看（源文件位于 [frontend/public/](frontend/public/)）。

> 如你修改本项目后通过网络向用户提供服务，请遵守 AGPL-3.0 第 13 条的要求，在页面显著位置提供对应修改版本的源代码获取方式。
