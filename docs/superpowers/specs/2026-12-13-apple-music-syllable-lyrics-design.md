# 设计文档：班级点歌台 Apple Music 风格逐字歌词系统

## 1. 意图与背景
班级点歌台通过 `8080` 端口提供点歌与管理员审核后台（`frontend/index.html`），通过 `8081` 端口提供教室独立纯播放器（`frontend/player.html`）。目前全栈无歌词能力，播放器为单栏卡片布局。

本次优化参考 `WXRIW/Lyricify-Lyrics-Helper` 的多词源解析与逐字数据模型，在**管理后台**集中完成多源逐字歌词检索、预览、本地导入与偏移校准，并将结构化歌词持久化至本地 SQLite；**独立播放器**仅从本地读取已保存歌词，以 Apple Music 风格沉浸式双栏与 60fps 逐字动效呈现。

## 2. 目标、非目标与反目标

### 目标 (Goals)
1. **后端多源逐字歌词引擎与本地缓存（`backend/app/lyrics/` + SQLite `song_lyrics`）**
   - 自动清洗 B 站 / YouTube 等杂乱标题（去除 `【4K】`、`[Official MV]`、`纯享版`、`feat.` 等噪音并拆分 `歌手 - 歌名`）；若歌曲原链接为网易云或 QQ 音乐，直接提取原生 ID 优先匹配。
   - 移植 `Lyricify-Lyrics-Helper` 核心词源与解密/解析能力：
     - 词源：**QQ 音乐（QRC，纯 Python 定制 3DES + zlib 解密，含翻译）**、**网易云音乐（YRC + `tlyric` 翻译 + `romalrc` 罗马音）**、**酷狗音乐（KRC，XOR + zlib 解密 + 内嵌双语/音译）**、**LRCLIB（LRC / 纯文本兜底）**。
     - 格式解析：**YRC、QRC、KRC、TTML（Apple Music / AMLL 扩展）、Lyricify Syllable、标准与增强 LRC、纯文本**，统一规范化为同一 JSON 数据模型（行、逐字音节、译文、罗马音、对唱左右对齐、背景和声子行）。
   - 全部搜词、预览、保存、本地导入、偏移调整与清除接口统一放在 `/api/admin/songs/{song_id}/lyrics*` 并由 `require_admin` 保护；对外仅暴露只读的 `GET /api/songs/{song_id}/lyrics`（仅查本地 SQLite，绝不触发外网请求）。
   - 歌词保存/更新/清除后通过现有 SSE 广播 `song_lyrics_updated`，使 `8081` 播放端实时无缝刷新当前曲目歌词。
2. **管理后台歌词管理能力（`8080` `frontend/src/views/adminView.js`）**
   - 「全部任务」列表中每首已入库曲目展示当前歌词状态徽章（如 `逐字 · QQ` / `逐行 · 网易云` / `纯文本` / `未配置歌词`）及「歌词」管理按钮。
   - 歌词管理弹窗支持：**一键自动匹配**、**自定义关键词多源搜索**、**候选歌词片段实时预览**、**选用并落库**、**上传/粘贴本地歌词文件**（`.ttml/.lrc/.yrc/.qrc/.krc/.txt`，兼容二进制加密 `.krc`/`.qrc`）、**时间轴偏移微调**（`-0.5s / -0.1s / 0 / +0.1s / +0.5s`）与**清除歌词**。
   - 「系统设置」新增 `auto_fetch_lyrics` 开关（默认开启，下载完成后后台静默自动匹配一次歌词并存入本地）。
3. **独立播放器 Apple Music 沉浸式逐字舞台（`8081` `frontend/player.html` + `frontend/src/lyrics/`）**
   - **动态封面流光背景**：双层模糊缩放封面图（`referrerpolicy="no-referrer"`，彻底规避第三方封面无 CORS 导致的 Canvas 污染）+ GPU 合成层缓慢漂移 + 自适应暗色遮罩与主题色兜底。
   - **沉浸式自适应布局**：
     - 宽屏（`≥ 960px`）音频曲目默认开启双栏沉浸歌词舞台：左侧封面 + 信息/点歌留言 + 播控/音量，右侧全高大字号逐字歌词；此时右侧播放列表抽屉默认收起并以**浮层滑出**（按 `Q` 或点图标展开），让 `1280×720` / `1366×768` 教室大屏完整留给双栏舞台。
     - 支持一键切换「沉浸歌词 / 经典卡片」模式（快捷键 `G`，状态存 `localStorage`）；切回经典卡片模式时恢复原有右侧停靠列表行为。
     - 窄屏（`< 960px`）开启歌词时切换为顶部紧凑迷你播控 + 下方大视野歌词舞台。
     - MP4 视频保持 16:9 主画面不被遮挡，提供可开关的伴随歌词侧栏（宽屏）或视频下方同步歌词区（窄屏）。
   - **Apple Music 逐字动效与交互**：
     - 60fps `requestAnimationFrame` 驱动（暂停、标签页切后台或切回经典模式时自动停表），仅更新活跃行与邻近行 CSS 变量/状态类，禁止每帧触发布局重排。
     - 音节级线性渐变扫过（`background-clip: text` + `--p`）+ 活跃音节微妙上浮与柔光发光 + 长音呼吸强调；仅有逐行 LRC 时平滑高亮降级；无时间戳纯文本歌词以静态可读滚动模式呈现（禁用点击 Seek）。
     - 景深层次：非活跃行按与当前行距离递增轻微高斯模糊与低透明度；鼠标悬停或手动滚动时立即清晰。
     - 阻尼居中自动滚动（活跃行定位在视口 35%–40% 黄金高度），手动滚动暂停自动跟随 3.5s 并浮现「回到当前句」按钮；点击同步歌词行立即 Seek。
     - 支持间奏三点呼吸动画（`• • •`，前奏/行间空隙 ≥ 4s 显示）、对唱左右对齐（`left`/`right`）、背景和声小字展示、译文/罗马音独立开关、尊重 `prefers-reduced-motion`。
     - 播放端**不提供**搜词或编辑入口；歌曲尚未配置歌词时展示简洁空态提示（如「暂无歌词 · 可在管理后台匹配或导入」）。

### 非目标 (Non-Goals)
- 不改动同学点歌页（`requestView.js`）、点歌队列页（`queueView.js`）与已下载列表页（`libraryView.js`）核心交互。
- 不做 AI 语音识别（ASR）听写歌词；不依赖任何音乐平台付费账号/Cookie；不引入 React/Vue 或 .NET Sidecar。

### 反目标 (Anti-Goals)
- 歌词缺失、网络异常或解析失败不得阻塞或影响音视频播放。
- `8081` 端口绝不开放任何写操作、外部搜词或 `/api/admin/*` 接口。
- 任意封面明暗及浅/深色主题下不得出现歌词或按钮对比度不足；渲染不得导致教室一体机明显掉帧。

## 3. 约束条件
- 技术栈沿用 Python 3.12+ / FastAPI / SQLite / `httpx` 与 Vanilla ES Modules / MDUI v2 / Vite 6。
- 依赖极简：QQ QRC 定制 3DES 纯 Python 实现、酷狗 KRC 标准库 XOR + `zlib`，**不新增**编译型 C 加密依赖，前端**零新增**运行时 npm 依赖。
- `frontend/nginx.conf` 81 端口仅将现有只读正则扩展为 `location ~ ^/api/songs(/[0-9]+(/file|/lyrics)?)?$`，维持 `limit_except GET`。
- 前后端全部核心单元测试须可在无外网环境下离线稳定通过。

## 4. 方案对比与选型
- **方案 1（已选定）**：Python 后端精简移植 `Lyricify-Lyrics-Helper` 核心（QQ QRC + 网易云 YRC + 酷狗 KRC + LRCLIB + TTML/LRC 解析）+ 管理后台集中寻词并落库 + 播放端纯本地只读 Apple Music 沉浸舞台。兼顾单容器轻量部署、华语高命中率、端口安全隔离与大屏质感。
- **方案 2（未选）**：Docker 新增 .NET Sidecar 运行原版 `Lyricify-Lyrics-Helper`，部署体积与多语言维护成本偏重。
- **方案 3（未选）**：仅接网易云 + LRCLIB 且前端保持单栏卡片，缺少 QQ/酷狗词源导致华语曲目逐字命中率低且大屏观感弱。

## 5. 核心接口与模块设计

### 5.1 统一数据模型
`GET /api/songs/{song_id}/lyrics` 返回：
```json
{
  "lyrics": {
    "song_id": 42,
    "status": "found",
    "source": "qq",
    "format": "qrc",
    "is_synced": true,
    "is_syllable": true,
    "has_translation": true,
    "has_romaji": false,
    "offset_ms": 0,
    "matched_title": "晴天",
    "matched_artist": "周杰伦",
    "matched_duration_ms": 269000,
    "updated_at": "2026-12-13T01:00:00+00:00",
    "lines": [
      {
        "start_ms": 28450,
        "end_ms": 32100,
        "text": "故事的小黄花",
        "alignment": "left",
        "syllables": [
          { "text": "故", "start_ms": 28450, "end_ms": 28900 }
        ],
        "translation": "",
        "romaji": "",
        "bg_vocals": [
          {
            "start_ms": 31000,
            "end_ms": 32100,
            "text": "(Ooh)",
            "syllables": [{ "text": "(Ooh)", "start_ms": 31000, "end_ms": 32100 }],
            "translation": "",
            "romaji": ""
          }
        ]
      }
    ]
  }
}
```
- 无本地歌词记录时返回 `status: "none"`、`lines: []`（HTTP 200，不触发外网请求）。
- 无时间戳纯文本歌词时 `is_synced: false`、`is_syllable: false`，每行 `start_ms` / `end_ms` 为 `null`。
- 偏移约定：`effective_ms = media.currentTime * 1000 + offset_ms`（正值提前、负值延后）。

### 5.2 数据库（`backend/app/database.py`）
- 新增 `song_lyrics` 表：`song_id INTEGER PRIMARY KEY REFERENCES song_requests(id) ON DELETE CASCADE`、`status`、`source`、`format`、`is_synced`、`is_syllable`、`offset_ms`、`matched_title`、`matched_artist`、`matched_duration_ms`、`lyrics_json`、`raw_lyrics`、`manual_override`、`updated_at`。
- `list_songs` / `get_song` 通过 `LEFT JOIN song_lyrics` 附带轻量摘要字段（`lyrics_status`、`lyrics_source`、`lyrics_format`、`lyrics_is_synced`、`lyrics_is_syllable`），让管理后台列表零额外请求即可显示每首歌的歌词状态。
- `DEFAULT_SETTINGS` 新增 `"auto_fetch_lyrics": "true"`。

### 5.3 API 路由划分
- **公开本地只读（`8080` & `8081` 均可访问，严格 `GET`，只读 SQLite）**：
  - `GET /api/songs/{song_id}/lyrics`
- **管理员专用（仅 `8080`，全部 `Depends(require_admin)`）**：
  - `GET /api/admin/songs/{song_id}/lyrics/search?q=...`：并行搜索 QQ / 网易云 / 酷狗 / LRCLIB 候选列表。
  - `GET /api/admin/songs/{song_id}/lyrics/preview?provider=...&candidate_id=...`：拉取并解析候选歌词，返回前约 12 行预览与逐字/译文标记（不写库）。
  - `POST /api/admin/songs/{song_id}/lyrics/auto`：立即执行多源自动匹配并写入本地 SQLite。
  - `PUT /api/admin/songs/{song_id}/lyrics`：支持两种持久化方式：① 按候选 `{provider, candidate_id, offset_ms?}` 拉取落库；② 导入本地歌词 `{raw_text?, raw_base64?, filename?, format_hint?, offset_ms?}`（限制 ≤ 512KB，支持 UTF-8 与二进制加密 `.krc`/`.qrc`）。
  - `PATCH /api/admin/songs/{song_id}/lyrics/offset`：微调 `{offset_ms}`（`-30000` ~ `30000`）。
  - `DELETE /api/admin/songs/{song_id}/lyrics`：清除该曲目本地歌词。
  - 所有写/删成功后广播 SSE `song_lyrics_updated`（含 `song_id` 及轻量摘要）。

### 5.4 代码模块划分
- **后端**：`backend/app/lyrics/`（`models.py`、`cleaner.py`、`matcher.py`、`decrypters.py`、`parsers.py`、`service.py`、`providers/{netease,qqmusic,kugou,lrclib}.py`），接入 `database.py`、`models.py`、`downloader.py`、`main.py`。
- **前端（独立播放器）**：`frontend/src/lyrics/`（`lyricsSync.js` 纯逻辑可单测、`lyricsBackdrop.js`、`lyricsStage.js`）+ `frontend/src/styles/lyrics.css`，接入 `player.html`、`player.js`、`playerApi.js`、`player.css`。
- **前端（管理后台）**：`frontend/src/views/adminLyricsDialog.js`，接入 `index.html`、`main.js`、`api.js`、`adminView.js`、`styles/main.css`。
- **部署路由**：更新 `frontend/nginx.conf` 81 端口 `GET` 白名单正则。

## 6. 留给实现者自行决定的细节
- CSS 动画缓动贝塞尔曲线、景深模糊像素阶梯、长音缩放阈值、MDUI 图标选型、界面提示文案措辞、离线单测 fixture 内容。
