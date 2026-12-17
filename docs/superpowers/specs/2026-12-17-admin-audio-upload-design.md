# 设计文档：管理员后台本地音频上传

## 1. 意图与背景

点歌系统目前曲库条目全部来自「提交链接 → 管理员审核 → yt-dlp/ffmpeg 下载转码」。管理员需要在后台直接上传本地音频文件，绕过链接解析与 yt-dlp，把歌曲直接加入班级曲库，供「已下载」页与独立播放器使用。

## 2. 目标、非目标与反目标

### 目标 (Goals)
1. 管理员后台新增「上传歌曲」标签页；仅已登录管理员可调用 `POST /api/admin/songs/upload`（`require_admin`）。
2. 表单字段：音频文件（必填）、曲名（必填）、歌手、点歌人（默认「管理员」）、点歌留言（选填）；上传过程显示进度。
3. **混合入库**：`.mp3` / `.m4a` 原样保存；其它常见音频（`.flac` `.wav` `.ogg` `.oga` `.opus` `.aac` `.ape` `.wma` `.aiff` `.aif`）由 ffmpeg 转码为 MP3，比特率沿用设置项 `audio_quality`。
4. 入库即 `completed`：文件存入 `DOWNLOAD_DIR`，命名沿用 `{id:04d}_{safe_title}.{ext}`；ffprobe 探测时长；`platform="本地上传"`，`url="local://upload/{uuid}"`，`thumbnail=""`（使用默认封面）。
5. 复用现有能力：SSE 广播 `song_created` 让管理页/播放器实时出现新歌；若 `auto_fetch_lyrics` 开启则后台自动匹配歌词。
6. 文件大小限制沿用 `MAX_FILESIZE_MB`（默认 150 MB）；Nginx 仅对上传接口放宽请求体上限。
7. 三语 i18n（zh-TW / zh-CN / en）补全，保持测试要求的键 1:1 一致。

### 非目标 (Non-Goals)
- 不支持给已有待审核或下载失败的请求补传音频文件（只新增曲库条目）。
- 不接受视频（`.mp4`）上传；不做封面上传或内嵌封面提取。
- 不做分片/断点续传、重复曲目检测、时长上限校验。

### 反目标 (Anti-Goals)
- 任何失败不得留下半截临时文件或孤儿数据库记录。
- 不得绕过管理员鉴权；不得用上传者提供的原文件名落盘（防路径穿越）。
- 不得改变 8081 只读播放器端口的安全边界。

## 3. 约束条件
- 后端：FastAPI + SQLite + ffmpeg/ffprobe（容器已自带）。`requirements.txt` 新增 `python-multipart`（FastAPI 解析 multipart 必需）。
- 前端：Vanilla JS + MDUI v2 + Vite，不新增 npm 依赖；上传进度用 `XMLHttpRequest` 实现。
- `frontend/nginx.conf` 80 端口新增 `location = /api/admin/songs/upload`，设置 `client_max_body_size 0;`（0 = 不限制，由后端按 `MAX_FILESIZE_MB` 强制校验），代理配置与 `/api/` 一致；81 端口不动。
- 上传后处理（ffprobe/ffmpeg）在事件循环外执行，不阻塞其他请求。

## 4. 方案对比与选型（已确认）
- 方案 A（未选）原样保存：flac/wav/ogg 等在旧浏览器/一体机上可能无法播放，且突破曲库 mp3/m4a/mp4 的格式约定。
- 方案 B（未选）全部转码：兼容性最好，但常见 mp3 也要重编码，大文件慢且损失音质。
- 方案 C（已选）混合：mp3/m4a 直接保存，其余转 MP3；常见情况秒传且所有入库曲目均为浏览器稳定支持的格式。
- 其它默认决策：独立「上传歌曲」标签页；封面使用默认封面；接口为 `POST /api/admin/songs/upload`。

## 5. 后端设计

### 5.1 接口
`POST /api/admin/songs/upload`（`multipart/form-data`，`Depends(require_admin)`，未登录 401）：
- `file`：上传文件（必填）
- `title`：曲名（必填，去空白后非空，≤200）
- `artist`：歌手（≤120，默认空）
- `requester`：点歌人（≤32，空白则默认「管理员」）
- `message`：留言（≤120，默认空）

成功返回 `201 {"song": {…completed 记录…}}`；失败返回 `400/413/422` 及中文 `detail`。

### 5.2 处理流程
1. 校验扩展名白名单（大小写不敏感），否则 400。
2. 分块流式写入 `DOWNLOAD_DIR/.upload_<uuid>.orig`，边写边累计字节数；空文件返回 422；超过 `MAX_FILESIZE_MB` 返回 413 并清理临时文件。
3. 用 ffprobe 校验存在音频流并读取时长（秒取整，探测不到则拒绝 422）。
4. 混合处理：
   - `.mp3` / `.m4a`：直接保留原文件。
   - 其它：调用 `ffmpeg -y -i <tmp> -vn -map_metadata 0 -c:a libmp3lame -b:a <audio_quality>k <tmp>.mp3`，失败返回 422 并清理；产物再用 ffprobe 取时长。
5. 创建歌曲记录 → 将成品重命名为 `{id:04d}_{sanitize_filename_part(title)}.{ext}` → `update_song` 置为 `completed`（`format`、`file_name`、`file_size`、`duration`、`progress=100`、`progress_text="上传完成"`、`reviewed_at`、`completed_at`）。任一步失败删除记录与临时文件。
6. 广播 `song_created`（携带最终 completed 记录）；若 `auto_fetch_lyrics` 开启，复用 DownloadManager 完成后钩子的后台任务机制调用 `lyrics_service.auto_match_and_save(song, respect_manual_override=True)`，不阻塞上传响应。

### 5.3 代码位置
- `backend/app/main.py`：新增上传路由；`backend/app/uploader.py`（新增）放探测/转码/清理等纯逻辑，便于单测。
- `backend/app/downloader.py`：为 `DownloadManager` 增加公开方法（如 `notify_song_completed(song)`）复用现有 `_spawn_completed_hook` 的任务跟踪与停机处理。
- `backend/requirements.txt`：加入 `python-multipart`。
- `frontend/nginx.conf`：新增上传 location。

## 6. 前端设计

- `frontend/src/api.js`：新增 `uploadSongApi(formData, onProgress)`，使用 `XMLHttpRequest`（`withCredentials` + 同源 cookie）上传并回调进度，解析错误 `detail`，成功后 `upsertSong` + `notify('songs')`。
- `frontend/src/views/adminView.js`：后台标签新增 `upload`「上传歌曲」（图标 `upload`，位于「全部任务」与「系统设置」之间），表单示意：

  ```
  上传本地音频
  ┌─────────────────────────────────────────────┐
  │ 音频文件 *  [选择文件]  未选择文件            │
  │ 支持 MP3/M4A 直接保存，其它格式自动转 MP3，   │
  │ 单文件最大 {MAX_FILESIZE_MB} MB                │
  │ 曲目名称 *  [______________________________]  │
  │ 歌手        [____________]  点歌人 [管理员]   │
  │ 点歌留言    [______________________________]  │
  │                                  [上传并入库]  │
  └─────────────────────────────────────────────┘
  ```
  上传中显示进度条与百分比并禁用提交；成功后重置表单并 snackbar 提示「已上传并入库《…》」。
- `frontend/src/main.js`：`songs` SSE 事件到来时，若 `adminTab === 'upload'` 仅刷新摘要条，不重渲染上传表单（避免清空正在填写/上传中的内容）。
- `frontend/src/views/queueView.js`：「原链接」按钮仅在 `song.url` 以 `http://` / `https://` 开头时渲染（本地上传没有来源链接）。
- i18n：`zh-TW.js` / `zh-CN.js` / `en.js` 新增 `admin.tabUpload`、`admin.upload*` 等键，保证键名与占位符一致。
- 样式复用现有 `form-stack` / `settings-panel-card` / `two-col-fields`，必要时在 `main.css` 补充少量文件选择与进度条样式。

## 7. 测试与验收

- 后端（`backend/tests/test_api.py` 新增，沿用 `isolated_env`）：
  - 未登录上传 401。
  - 上传测试内生成的 WAV → 201，`status=completed`、`format=mp3`、`duration>0`，文件存在于 `download_dir`，`GET /api/songs/{id}/file` 返回 200 且 `audio/mpeg`。
  - 上传 ffmpeg 生成的 MP3 → 原样保存（大小/内容一致），`format=mp3`。
  - 非法扩展名/非音频内容返回 4xx；缺 title 返回 422；超过 `MAX_FILESIZE_MB` 返回 413 且无残留临时文件与数据库记录。
  - 上传歌曲出现在 `GET /api/songs` 且 `platform == "本地上传"`。
- 前端：`node --test frontend/tests/*.test.mjs`（i18n 键与占位符一致性测试）。
- 手动验收：登录后台 → 上传 MP3 与 FLAC → 「已下载」页与播放器可见并可试听/下载 → 若开启自动歌词匹配则歌词被写入。

## 8. 留给实现者的细节
- 表单样式、错误文案与进度展示的视觉细节。
- ffmpeg 错误信息截断/脱敏后的提示文本。
- 测试音频夹具的具体生成方式（可用 Python `wave` 生成 WAV、ffmpeg `lavfi sine` 生成 MP3）。
