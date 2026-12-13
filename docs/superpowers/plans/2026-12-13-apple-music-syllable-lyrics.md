# Apple Music 风格逐字歌词系统 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 为「班级点歌台」实现全栈逐字歌词系统：在 `8080` 管理后台集中提供多源逐字歌词检索（QQ QRC / 网易云 YRC / 酷狗 KRC / LRCLIB）、候选预览、本地导入（含加密 `.krc`/`.qrc`）与偏移微调并持久化到 SQLite；在 `8081` 独立纯播放器中保持严格只读并实现 Apple Music 风格沉浸式双栏逐字歌词舞台。

**Architecture:** 后端在 `backend/app/lyrics/` 独立模块中移植 `WXRIW/Lyricify-Lyrics-Helper` 核心管线（标题清洗、候选评分、纯 Python QRC 定制 3DES + KRC XOR 解密、YRC/QRC/KRC/TTML/Lyricify Syllable/LRC/纯文本解析、异步多源查询与 SQLite `song_lyrics` 缓存），仅向播放端开放本地只读 `GET /api/songs/{id}/lyrics`，全部写/搜/预览操作走 `require_admin` 保护的 `/api/admin/songs/{id}/lyrics*` 并通过 SSE `song_lyrics_updated` 推送实时刷新。前端在 `frontend/src/lyrics/` 构建纯函数同步引擎与 60fps `rAF` 逐字渲染舞台（动态双层模糊封面流光背景、双栏布局、景深分层、阻尼居中滚动、对唱/和声/间奏/译文/罗马音），在 `frontend/src/views/adminLyricsDialog.js` 提供后台歌词管理弹窗。

**Tech Stack:** Python 3.12+ / FastAPI / SQLite / `httpx`（零新增编译型加密依赖），Vanilla ES Modules / MDUI v2 (`^2.1.4`) / Vite 6（零新增运行时 npm 依赖），Nginx Alpine。

**Spec:** `docs/superpowers/specs/2026-12-13-apple-music-syllable-lyrics-design.md`

## Global Constraints

- **8081 端口严格只读**：`frontend/nginx.conf` 81 端口只将现有只读正则扩展为 `^/api/songs(/[0-9]+(/file|/lyrics)?)?$`（保持 `limit_except GET { deny all; }`），绝不放行 `/api/admin/*` 或任何写/搜词接口。
- **播放端零外网搜词**：`GET /api/songs/{song_id}/lyrics` 只能读取本地 SQLite，无缓存时直接返回 HTTP 200 `{ "lyrics": { "song_id": ..., "status": "none", "lines": [] ... } }`，绝不发起外部 HTTP 请求；独立播放器界面不含任何搜词/修改入口。
- **管理后台全权寻词与管理**：搜索候选、片段预览、一键自动匹配、应用候选、本地文件导入、偏移微调、清除歌词全部放在 `/api/admin/songs/{song_id}/lyrics*` 且受 `Depends(require_admin)` 保护。
- **依赖极简**：后端不新增 C 扩展加密库（QQ QRC 定制 3DES 与 QMC1、酷狗 KRC XOR+zlib 全用纯 Python + 标准库）；前端零新增运行时 npm 依赖。
- **偏移量符号约定**：`effective_ms = media.currentTime * 1000 + offset_ms`（`offset_ms > 0` 歌词提前，`offset_ms < 0` 歌词延后），范围限制 `[-30000, 30000]`。
- **封面零 CORS 污染**：动态流光背景使用双层模糊缩放 `<img>`（带 `referrerpolicy="no-referrer"`）+ GPU 合成层漂移与暗色遮罩，禁止用 Canvas `getImageData` 读取第三方封面像素。
- **安全渲染**：所有歌词正文、音节、译文、罗马音、和声及候选列表字段必须使用 `textContent` 或 `escapeHtml()`，严禁未转义 HTML 注入。
- **离线可测**：前后端单元测试必须离线通过（Mock/Fixture，不依赖真实外网）。

## Review Focus

1. **损坏/截断/错误密钥的二进制 `.krc`/`.qrc` 上传或畸形 XML/TTML**：`decrypters.py` / `parsers.py` 必须抛出 `LyricsParseError`（API 返回 HTTP `422`），绝不触发未捕获 `zlib.error` / `ET.ParseError` / `IndexError`（HTTP `500`）→ Task 3 & Task 5 测试覆盖。
2. **重叠对唱行、乱序/零时长音节（`end_ms <= start_ms`）与空歌词行**：`normalize_lyrics()` 和 `lyricsSync.js` 必须无 `NaN`/`Infinity` 除零异常，支持同一时刻多行对唱同时活跃，进度严格钳制在 `[0, 1]` → Task 2 & Task 6 测试覆盖。
3. **不存在的 `song_id`、删除歌曲级联清理与无歌词曲目只读回退**：`GET /api/songs/99999/lyrics` 返回 `404`；`DELETE /api/admin/songs/{id}` 同时清除 `song_lyrics`；未配歌词的歌曲调 `GET /api/songs/{id}/lyrics` 返回 `200` + `status: "none"` 且零外网调用 → Task 5 测试覆盖。
4. **播放器快速切歌竞态**：从歌曲 A 快速切到歌曲 B 时，若 `/api/songs/A/lyrics` 晚于 B 返回，必须被序号/ID 守卫丢弃，绝不能把 A 的歌词渲染到 B 上 → Task 7 实现并检查。
5. **不受信任歌词内容中的 XSS 载荷**（如 `<img src=x onerror=alert(1)>`、`</script>`）：前后端渲染与候选列表均安全转义 → Task 3、Task 7、Task 8 覆盖。

---

### Task 1: 保存设计文档与实施计划
- [x] **Step 1:** 写入 `docs/superpowers/specs/2026-12-13-apple-music-syllable-lyrics-design.md` 与 `docs/superpowers/plans/2026-12-13-apple-music-syllable-lyrics.md`
- [ ] **Step 2:** 提交文档

### Task 2: 后端歌词数据模型、标题清洗与智能评分匹配器
- [ ] **Step 1:** 编写 `backend/tests/test_lyrics_core.py` 失败测试
- [ ] **Step 2:** 运行 `unittest` 确认 FAIL
- [ ] **Step 3:** 实现 `backend/app/lyrics/{__init__,models,cleaner,matcher}.py`
- [ ] **Step 4:** 运行 `unittest` 确认 PASS
- [ ] **Step 5:** 提交

### Task 3: 后端解密器与全格式解析器（QRC / KRC / YRC / TTML / Lyricify Syllable / LRC / 纯文本）
- [ ] **Step 1:** 在 `backend/tests/test_lyrics_core.py` 追加失败测试
- [ ] **Step 2:** 运行 `unittest` 确认 FAIL
- [ ] **Step 3:** 实现 `backend/app/lyrics/{decrypters,parsers}.py`
- [ ] **Step 4:** 运行 `unittest` 确认 PASS
- [ ] **Step 5:** 提交

### Task 4: 多词源 Provider 与 `LyricsService` 编排层
- [ ] **Step 1:** 在 `backend/tests/test_lyrics_core.py` 追加 `LyricsService` 失败测试
- [ ] **Step 2:** 运行 `unittest` 确认 FAIL
- [ ] **Step 3:** 实现 `backend/app/lyrics/providers/{__init__,base,netease,qqmusic,kugou,lrclib}.py` 与 `service.py`
- [ ] **Step 4:** 运行 `unittest` 确认 PASS
- [ ] **Step 5:** 提交

### Task 5: 数据库持久化、REST API、下载完成后台预取与 Nginx 81 端口只读路由
- [ ] **Step 1:** 添加数据库测试与 `backend/tests/test_lyrics_api.py`
- [ ] **Step 2:** 修改 `backend/app/{database,models,downloader,main}.py` 与 `frontend/nginx.conf`
- [ ] **Step 3:** 运行后端测试确认 PASS
- [ ] **Step 4:** 提交

### Task 6: 前端纯函数歌词同步引擎与单元测试
- [ ] **Step 1:** 编写 `frontend/tests/lyricsSync.test.mjs` 失败测试
- [ ] **Step 2:** 运行 `node --test` 确认 FAIL
- [ ] **Step 3:** 实现 `frontend/src/lyrics/lyricsSync.js`
- [ ] **Step 4:** 运行 `node --test` 确认 PASS
- [ ] **Step 5:** 提交

### Task 7: 独立播放器 Apple Music 沉浸式逐字歌词舞台（`8081`）
- [ ] **Step 1:** 实现 `frontend/src/lyrics/{lyricsBackdrop,lyricsStage}.js` 与 `frontend/src/styles/lyrics.css`
- [ ] **Step 2:** 更新 `frontend/player.html`、`frontend/src/playerApi.js`、`frontend/src/player.js`、`frontend/src/styles/player.css`
- [ ] **Step 3:** 运行 JS 语法检查与前端单测
- [ ] **Step 4:** 提交

### Task 8: 管理后台歌词管理与系统设置开关（`8080`）
- [ ] **Step 1:** 更新 `frontend/src/api.js`
- [ ] **Step 2:** 实现 `frontend/src/views/adminLyricsDialog.js` 并接入 `index.html`、`main.js`、`adminView.js`、`styles/main.css`
- [ ] **Step 3:** 运行 JS 语法检查与前端单测
- [ ] **Step 4:** 提交

### Task 9: 端到端构建与全量验证
- [ ] **Step 1:** 跑通后端全量测试（`unittest` + `pytest`）
- [ ] **Step 2:** 跑通前端全量单测与 `vite build`
- [ ] **Step 3:** 核查 `git status` 与 `nginx.conf` 安全边界并汇报
