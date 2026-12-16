# 第三方组件与许可证声明（Third-Party Notices）

本项目 **Class Song Request** 采用 **GNU Affero General Public License v3.0 only（AGPL-3.0-only）** 许可，Copyright (C) 2026 Si-Jiu。完整许可证文本见 [LICENSE](LICENSE)。

- 项目源代码：<https://github.com/Si-Jiu/class-song-request>
- 许可证目录：[LICENSES/](LICENSES/)
- 前端分发包内置的完整第三方许可证文本：[frontend/public/THIRD_PARTY_NOTICES.txt](frontend/public/THIRD_PARTY_NOTICES.txt)（构建后位于 `/THIRD_PARTY_NOTICES.txt`）

---

## 1. 移植、修改或参考的开源项目

### 1.1 WXRIW/Lyricify-Lyrics-Helper

- **项目地址**：<https://github.com/WXRIW/Lyricify-Lyrics-Helper>
- **许可证**：Apache License 2.0
- **版权声明**：Copyright 2023 XY Wang, WXRIW
- **许可证副本**：[LICENSES/Apache-2.0.txt](LICENSES/Apache-2.0.txt)
- **涉及文件与修改说明**：
  - [backend/app/lyrics/decrypters.py](backend/app/lyrics/decrypters.py)：移植并改写 QQ 音乐自定义 3DES（QRC）解密算法为纯 Python 实现，补充 QMC1 本地加密解包与统一错误处理。
  - [backend/app/lyrics/parsers.py](backend/app/lyrics/parsers.py)：参考 QRC / KRC / YRC / TTML / Lyricify Syllable 等格式解析规范并以 Python 实现。
  - [backend/app/lyrics/providers/qqmusic.py](backend/app/lyrics/providers/qqmusic.py)：改写 QQ 音乐搜索与 QRC 获取接口调用逻辑，增加多级回退与限流保护。
- 上述文件头部均保留了来源、版权、修改说明与许可证副本指引。

### 1.2 上游致谢项目

- **LyricParser**（MIT License）
- **163MusicLyrics**（Apache License 2.0）

### 1.3 AMLL / Apple Music Like Lyrics

- **项目地址**：<https://github.com/amll-dev/applemusic-like-lyrics>
- **许可证**：AGPL-3.0-only
- **使用包**：
  - `@applemusic-like-lyrics/core` 0.7.2
  - `@applemusic-like-lyrics/react` 0.7.2
  - `@applemusic-like-lyrics/react-full` 0.6.0
- **用途**：独立播放器的逐字歌词舞台、动态背景与 React 组件。
- 许可证全文见 [LICENSE](LICENSE) 与前端分发文件 `/LICENSE.txt`。

---

## 2. 前端运行时依赖

前端完整依赖清单及逐包许可证全文/版权声明见
[frontend/public/THIRD_PARTY_NOTICES.txt](frontend/public/THIRD_PARTY_NOTICES.txt)。主要直接依赖：

| 组件 | 版本 | 许可证 |
| --- | --- | --- |
| @applemusic-like-lyrics/core | 0.7.2 | AGPL-3.0-only |
| @applemusic-like-lyrics/react | 0.7.2 | AGPL-3.0-only |
| @applemusic-like-lyrics/react-full | 0.6.0 | AGPL-3.0-only |
| @fontsource/roboto | 5.x | OFL-1.1 |
| jotai | 2.x | MIT |
| material-icons | 1.13.x | Apache-2.0 |
| mdui | 2.1.x | MIT |
| react / react-dom | 19.x | MIT |

字体与图标资源随前端构建产物分发：

- **Roboto**：Copyright 2011 The Roboto Project Authors，SIL Open Font License 1.1，全文见 [LICENSES/OFL-1.1.txt](LICENSES/OFL-1.1.txt)。
- **Material Icons**：Apache License 2.0，全文见 [LICENSES/Apache-2.0.txt](LICENSES/Apache-2.0.txt)。

> 修改前端依赖后，请在 `frontend/` 目录执行 `npm ci && npm run notices` 重新生成 `frontend/public/THIRD_PARTY_NOTICES.txt`。

---

## 3. 后端运行时依赖

后端 Python 依赖通过 `backend/requirements.txt` 安装，容器镜像内各 Python 包会保留其自身的 `*.dist-info` 许可证元数据。主要直接依赖：

| 组件 | 许可证 | 项目地址 |
| --- | --- | --- |
| FastAPI | MIT | <https://github.com/fastapi/fastapi> |
| Uvicorn | BSD-3-Clause | <https://github.com/encode/uvicorn> |
| yt-dlp | Unlicense | <https://github.com/yt-dlp/yt-dlp> |
| Pydantic | MIT | <https://github.com/pydantic/pydantic> |
| HTTPX | BSD-3-Clause | <https://github.com/encode/httpx> |
| pytest（仅测试） | MIT | <https://github.com/pytest-dev/pytest> |

---

## 4. 容器与系统运行时组件

Docker 镜像中包含的基础镜像与系统工具属于独立程序，各自遵循其原有许可证：

- **Python 3.12**：Python Software Foundation License 等（<https://docs.python.org/3/license.html>）
- **Node.js**：MIT 及其他第三方许可证（<https://github.com/nodejs/node/blob/main/LICENSE>；后端镜像中作为 yt-dlp 的 JS 运行时）
- **FFmpeg**：Debian 打包版本通常采用 GPL-2.0-or-later 等许可，许可证与版权信息位于镜像内 `/usr/share/doc/ffmpeg/copyright`；源码可从 <https://ffmpeg.org/download.html> 或 Debian 源码仓库获取。
- **Nginx**：BSD-2-Clause（<https://nginx.org/LICENSE>）

如分发包含上述组件的 Docker 镜像，请同时遵守对应组件的分发与源码提供要求。

---

## 5. 源代码与 AGPL 合规

- 项目源代码：<https://github.com/Si-Jiu/class-song-request>
- 前端页面底部与播放器界面已提供源代码链接。
- 如果你修改本项目后通过网络向用户提供服务，请遵守 AGPL-3.0 第 13 条，向网络用户提供对应修改版本的完整源代码（包括构建与部署脚本）。
