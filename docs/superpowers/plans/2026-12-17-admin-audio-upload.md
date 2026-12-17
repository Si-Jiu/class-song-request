# 管理员本地音频上传 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在管理员后台新增「上传歌曲」功能：仅管理员可上传本地音频文件，`.mp3`/`.m4a` 原样保存，其余常见音频用 ffmpeg 转成 MP3，直接作为 `completed` 曲目进入班级曲库并实时同步到管理页与播放器。

**Architecture:** 后端新增 `backend/app/uploader.py` 承载扩展名校验、流式落盘限额、ffprobe 探测与 ffmpeg 转码；`backend/app/main.py` 新增受 `require_admin` 保护的 `POST /api/admin/songs/upload`，入库后复用 `DownloadManager` 的完成后钩子触发自动歌词匹配并广播 `song_created`。前端在管理后台新增「上传歌曲」标签页（`adminView.js` + `api.js` 的 XHR 上传进度 + `uploadForm.js` 校验），Nginx 仅对上传 location 放宽请求体上限。

**Tech Stack:** Python 3.12+ / FastAPI / `python-multipart` / ffmpeg + ffprobe / SQLite / Vanilla ES Modules / MDUI v2 / Vite 6 / Nginx。

**Spec:** `docs/superpowers/specs/2026-12-17-admin-audio-upload-design.md`

## Global Constraints

- 仅 `POST /api/admin/songs/upload`，`Depends(require_admin)`，未登录返回 401。
- 允许扩展名（大小写不敏感，含点）：`.mp3 .m4a .flac .wav .ogg .oga .opus .aac .ape .wma .aiff .aif`；`.mp3`/`.m4a` 原样保存，其余由 ffmpeg 用 `libmp3lame` 转 MP3，比特率取设置 `audio_quality`（`128`/`192`/`320`，非法值回退 `192`）。
- 大小上限为 `cfg_module.config.max_filesize_mb`（默认 150 MB）；超限返回 413，空文件/无音频流/转码失败返回 422，非法扩展名返回 400。
- 落盘文件名必须为 `{id:04d}_{sanitize_filename_part(title)}.{ext}`，存入 `DOWNLOAD_DIR`；绝不使用上传者原文件名落盘。
- 入库记录：`status="completed"`、`platform="本地上传"`、`url=normalized_url="local://upload/<uuid>"`、`thumbnail=""`、`duration` 由 ffprobe 取整、`progress=100`、`progress_text="上传完成"`、`file_name`/`file_size`/`reviewed_at`/`completed_at` 填写。
- 成功后广播 `song_created`（携带最终 completed song），并复用完成后钩子；`auto_fetch_lyrics` 开关逻辑保持不变。
- 任何失败不得残留 `.upload_*` 临时文件、成品文件或数据库记录。
- `backend/requirements.txt` 新增 `python-multipart>=0.0.18`。
- 前端不新增 npm 依赖；`zh-TW` / `zh-CN` / `en` 三个 locale 的键名与占位符必须严格 1:1 一致。
- `frontend/nginx.conf` 仅在 80 端口的 `location = /api/admin/songs/upload` 设置 `client_max_body_size 0;`，81 端口配置不动。
- 后端测试命令：`cd backend && uv run --with-requirements requirements.txt pytest -v`（离线可跑）；前端测试命令：`cd frontend && node --test tests/*.test.mjs`。

## Review Focus

1. **非音频内容伪装成合法扩展名 / 空文件**（如 `fake.flac` 内是文本、0 字节文件）：必须返回 422 且清理临时文件，不得 500 或留下空记录 → Task 2、Task 3 测试覆盖。
2. **大小限制边界**（恰好等于上限应通过，超过 1 字节应 413）及失败后目录无 `.upload_*` 残留 → Task 2、Task 3 测试覆盖。
3. **大写扩展名与含路径/特殊字符的文件名与标题**（`Song.MP3`、`../../evil.flac`、标题含 `/\:*?"<>|`）：扩展名按小写识别，落盘名只由 `sanitize_filename_part(title)` 生成 → Task 2、Task 3 测试覆盖。
4. **空白标题、缺省/空白点歌人、缺失表单字段**：空白标题 422；`requester` 空白默认为「管理员」；缺少 `title` 由 FastAPI 返回 422 → Task 3 测试覆盖。
5. **上传歌曲在列表/搜索中可见，删除歌曲时磁盘文件同步删除** → Task 3 测试覆盖。

---

### Task 1: 提交设计文档与实施计划

**Files:**
- Add: `docs/superpowers/specs/2026-12-17-admin-audio-upload-design.md`
- Add: `docs/superpowers/plans/2026-12-17-admin-audio-upload.md`

**Interfaces:**
- Consumes: 无
- Produces: 无（文档基线）

- [ ] **Step 1: 提交设计文档与计划**

```bash
git add docs/superpowers/specs/2026-12-17-admin-audio-upload-design.md docs/superpowers/plans/2026-12-17-admin-audio-upload.md
git commit -m "docs: add admin local audio upload design and plan" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 2: 后端上传辅助模块 `uploader.py`

**Files:**
- Create: `backend/app/uploader.py`
- Create: `backend/tests/test_uploader.py`

**Interfaces:**
- Consumes: 无
- Produces:
  - `DIRECT_AUDIO_EXTENSIONS: set[str] = {".mp3", ".m4a"}`
  - `ALLOWED_AUDIO_EXTENSIONS: set[str]`（上述两个 + `.flac .wav .ogg .oga .opus .aac .ape .wma .aiff .aif`）
  - `class AudioUploadError(Exception)`，构造 `__init__(self, message: str, status_code: int = 422)`，保存 `self.status_code`
  - `validate_audio_extension(filename: str | None) -> str`：返回小写扩展名（含点）；不在白名单抛 `AudioUploadError("不支持的音频格式", 400)`
  - `async save_upload_stream(upload: UploadFile, dest: Path, max_bytes: int) -> int`：分块（1 MiB）写入并返回字节数；超过 `max_bytes` 抛 `AudioUploadError("文件超过大小限制", 413)`；0 字节抛 `AudioUploadError("上传文件为空", 422)`；任何异常都删除已创建的 `dest`
  - `async probe_audio_duration(path: Path) -> int | None`：调用 ffprobe；失败/无音频流抛 `AudioUploadError("无法识别的音频文件", 422)`；有时长则返回 `int(round(float(duration)))`
  - `async prepare_audio(source: Path, ext: str, audio_quality: str) -> tuple[Path, str]`：`ext` 在 `DIRECT_AUDIO_EXTENSIONS` 时原样返回 `(source, ext.lstrip("."))`；否则转码到 `source.with_suffix(".mp3")` 并返回 `(dest, "mp3")`；转码失败抛 `AudioUploadError("音频转码失败", 422)`

**Steps:**

- [ ] **Step 1: 编写失败测试 `backend/tests/test_uploader.py`**

```python
from __future__ import annotations

import asyncio
import io
import wave
from pathlib import Path

import pytest
from starlette.datastructures import UploadFile

from app.uploader import (
    ALLOWED_AUDIO_EXTENSIONS,
    AudioUploadError,
    DIRECT_AUDIO_EXTENSIONS,
    prepare_audio,
    probe_audio_duration,
    save_upload_stream,
    validate_audio_extension,
)


def make_wav_bytes(seconds: float = 1.0, sample_rate: int = 8000) -> bytes:
    buf = io.BytesIO()
    with wave.open(buf, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(sample_rate)
        w.writeframes(b"\x00\x00" * int(sample_rate * seconds))
    return buf.getvalue()


def test_validate_audio_extension_case_insensitive_and_rejects_others() -> None:
    assert validate_audio_extension("Song.MP3") == ".mp3"
    assert validate_audio_extension("../../evil.flac") == ".flac"
    assert ".mp4" not in ALLOWED_AUDIO_EXTENSIONS
    assert DIRECT_AUDIO_EXTENSIONS == {".mp3", ".m4a"}
    for bad in ("", "noext", "song.mp4", "song.txt", None):
        with pytest.raises(AudioUploadError) as exc:
            validate_audio_extension(bad)
        assert exc.value.status_code == 400


def test_save_upload_stream_limit_boundary_and_cleanup(tmp_path: Path) -> None:
    dest = tmp_path / "a.orig"
    upload = UploadFile(file=io.BytesIO(b"abcd"), filename="a.mp3")
    assert asyncio.run(save_upload_stream(upload, dest, max_bytes=4)) == 4
    assert dest.read_bytes() == b"abcd"

    over = tmp_path / "over.orig"
    with pytest.raises(AudioUploadError) as exc:
        asyncio.run(save_upload_stream(UploadFile(file=io.BytesIO(b"abcde"), filename="a.mp3"), over, max_bytes=4))
    assert exc.value.status_code == 413
    assert not over.exists()

    empty = tmp_path / "empty.orig"
    with pytest.raises(AudioUploadError) as exc2:
        asyncio.run(save_upload_stream(UploadFile(file=io.BytesIO(b""), filename="a.mp3"), empty, max_bytes=4))
    assert exc2.value.status_code == 422
    assert not empty.exists()


def test_probe_audio_duration_reads_wav_and_rejects_non_audio(tmp_path: Path) -> None:
    wav = tmp_path / "ok.wav"
    wav.write_bytes(make_wav_bytes(1.0))
    assert asyncio.run(probe_audio_duration(wav)) == 1

    bogus = tmp_path / "bogus.flac"
    bogus.write_bytes(b"not audio data" * 100)
    with pytest.raises(AudioUploadError) as exc:
        asyncio.run(probe_audio_duration(bogus))
    assert exc.value.status_code == 422


def test_prepare_audio_transcodes_others_and_keeps_direct_formats(tmp_path: Path) -> None:
    wav = tmp_path / "song.wav"
    wav.write_bytes(make_wav_bytes(1.0))
    out_path, fmt = asyncio.run(prepare_audio(wav, ".wav", "192"))
    assert fmt == "mp3"
    assert out_path.suffix == ".mp3"
    assert out_path.is_file() and out_path.stat().st_size > 0
    assert asyncio.run(probe_audio_duration(out_path)) == 1

    mp3 = tmp_path / "direct.mp3"
    mp3.write_bytes(b"fake mp3 bytes")
    assert asyncio.run(prepare_audio(mp3, ".mp3", "192")) == (mp3, "mp3")
    m4a = tmp_path / "direct.m4a"
    m4a.write_bytes(b"fake m4a bytes")
    assert asyncio.run(prepare_audio(m4a, ".m4a", "192")) == (m4a, "m4a")

    bogus = tmp_path / "bad.flac"
    bogus.write_bytes(b"not audio" * 50)
    with pytest.raises(AudioUploadError) as exc:
        asyncio.run(prepare_audio(bogus, ".flac", "192"))
    assert exc.value.status_code == 422
```

- [ ] **Step 2: 运行测试确认失败**

Run: `cd backend && uv run --with-requirements requirements.txt pytest tests/test_uploader.py -v`
Expected: FAIL（`ModuleNotFoundError: app.uploader`）

- [ ] **Step 3: 实现 `backend/app/uploader.py`**

关键实现约定：
- 外部命令用 `asyncio.create_subprocess_exec`（不用 shell），超时用 `asyncio.wait_for`：ffprobe 30s、ffmpeg 600s；超时先 kill 再抛 `AudioUploadError("音频处理超时", 422)`；可执行文件不存在抛 `AudioUploadError("服务器缺少 ffmpeg，无法处理音频", 500)`。
- ffprobe 命令：`ffprobe -v error -select_streams a:0 -show_entries stream=codec_name:format=duration -of json <path>`；解析 JSON，`streams` 为空或无 `codec_name` → 422；`format.duration` 可解析为正数则 `int(round(float(...)))`，否则返回 `None`。
- ffmpeg 命令：`ffmpeg -nostdin -y -hide_banner -loglevel error -i <source> -vn -map_metadata 0 -c:a libmp3lame -b:a <quality>k <dest>`；`quality` 不在 `{"128","192","320"}` 时用 `"192"`；非 0 退出码抛 422（错误信息截断至 200 字符，仅用于日志/消息）。
- `save_upload_stream` 中 `await upload.read(1024 * 1024)` 循环写入，异常时 `dest.unlink(missing_ok=True)`。
- `validate_audio_extension` 用 `Path(filename or "").suffix.lower()`。

- [ ] **Step 4: 运行测试确认通过**

Run: `cd backend && uv run --with-requirements requirements.txt pytest tests/test_uploader.py -v`
Expected: 4 passed

- [ ] **Step 5: 提交**

```bash
git add backend/app/uploader.py backend/tests/test_uploader.py
git commit -m "feat(uploader): add audio upload helpers" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 3: 管理员上传 API 与完成后钩子复用

**Files:**
- Modify: `backend/requirements.txt`（追加 `python-multipart>=0.0.18`）
- Modify: `backend/app/downloader.py`（`DownloadManager` 增加公开方法 `notify_song_completed`）
- Modify: `backend/app/main.py`（新增 `POST /api/admin/songs/upload` 与 imports）
- Test: `backend/tests/test_api.py`

**Interfaces:**
- Consumes: Task 2 的 `validate_audio_extension`、`save_upload_stream`、`prepare_audio`、`probe_audio_duration`、`AudioUploadError`
- Produces:
  - `DownloadManager.notify_song_completed(self, song: dict[str, Any]) -> None`（内部调用 `self._spawn_completed_hook(song)`）
  - `POST /api/admin/songs/upload`，multipart 字段 `file`、`title`、`artist?`、`requester?`、`message?`，成功 `201 {"song": {...}}`，错误返回 `{"detail": "..."}`

**Steps:**

- [ ] **Step 1: 在 `backend/tests/test_api.py` 追加失败测试**

文件顶部按需补充 `import io`、`import wave`（`subprocess`、`time`、`Path` 已存在），并加入夹具辅助与用例：

```python
def _make_wav_bytes(seconds: float = 1.0, sample_rate: int = 8000) -> bytes:
    buf = io.BytesIO()
    with wave.open(buf, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(sample_rate)
        w.writeframes(b"\x00\x00" * int(sample_rate * seconds))
    return buf.getvalue()


def _make_mp3_bytes(tmp_path: Path) -> bytes:
    out = tmp_path / "fixture.mp3"
    subprocess.run(
        [
            "ffmpeg", "-nostdin", "-y", "-loglevel", "error",
            "-f", "lavfi", "-i", "sine=frequency=440:duration=1",
            "-c:a", "libmp3lame", "-b:a", "192k", str(out),
        ],
        check=True,
        capture_output=True,
    )
    return out.read_bytes()


def test_admin_upload_audio_mixed_pipeline_auth_and_cleanup(
    isolated_env,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client, _, download_dir = isolated_env
    wav_bytes = _make_wav_bytes(1.0)

    unauth = client.post(
        "/api/admin/songs/upload",
        data={"title": "未登录"},
        files={"file": ("a.wav", wav_bytes, "audio/wav")},
    )
    assert unauth.status_code == 401

    assert client.post("/api/admin/login", json={"password": "test-secret-pw"}).status_code == 200

    lyric_calls: list[int] = []

    async def fake_auto_match(song, respect_manual_override=True):
        lyric_calls.append(song["id"])
        return None

    monkeypatch.setattr(client.app.state.lyrics, "auto_match_and_save", fake_auto_match)

    res = client.post(
        "/api/admin/songs/upload",
        data={"title": "本地测试", "artist": "测试歌手", "requester": "管理员", "message": "hi"},
        files={"file": ("测试.WAV", wav_bytes, "audio/wav")},
    )
    assert res.status_code == 201
    song = res.json()["song"]
    assert song["status"] == "completed"
    assert song["format"] == "mp3"
    assert song["platform"] == "本地上传"
    assert song["url"].startswith("local://upload/")
    assert song["file_name"] == f"{song['id']:04d}_本地测试.mp3"
    assert song["duration"] == 1
    file_path = download_dir / song["file_name"]
    assert file_path.is_file()

    file_res = client.get(f"/api/songs/{song['id']}/file")
    assert file_res.status_code == 200
    assert file_res.headers["content-type"].startswith("audio/mpeg")
    assert len(file_res.content) > 0

    for _ in range(40):
        if song["id"] in lyric_calls:
            break
        time.sleep(0.05)
    assert song["id"] in lyric_calls

    mp3_bytes = _make_mp3_bytes(tmp_path)
    res2 = client.post(
        "/api/admin/songs/upload",
        data={"title": "原样保存", "requester": "  "},
        files={"file": ("原始 名称.mp3", mp3_bytes, "audio/mpeg")},
    )
    assert res2.status_code == 201
    song2 = res2.json()["song"]
    assert song2["format"] == "mp3"
    assert song2["requester"] == "管理员"
    assert (download_dir / song2["file_name"]).read_bytes() == mp3_bytes

    res3 = client.post(
        "/api/admin/songs/upload",
        data={"title": "a/b:c"},
        files={"file": ("x.mp3", mp3_bytes, "audio/mpeg")},
    )
    assert res3.status_code == 201
    song3 = res3.json()["song"]
    assert "/" not in song3["file_name"] and ":" not in song3["file_name"]
    assert (download_dir / song3["file_name"]).is_file()

    # 非法扩展名 / 伪装音频 / 空白标题 / 缺失标题
    assert client.post(
        "/api/admin/songs/upload",
        data={"title": "x"},
        files={"file": ("a.txt", b"hello", "text/plain")},
    ).status_code == 400
    assert client.post(
        "/api/admin/songs/upload",
        data={"title": "x"},
        files={"file": ("a.flac", b"not audio data" * 50, "audio/flac")},
    ).status_code == 422
    assert client.post(
        "/api/admin/songs/upload",
        data={"title": "   "},
        files={"file": ("ok.mp3", mp3_bytes, "audio/mpeg")},
    ).status_code == 422
    assert client.post(
        "/api/admin/songs/upload",
        files={"file": ("ok.mp3", mp3_bytes, "audio/mpeg")},
    ).status_code == 422

    count_before = client.get("/api/songs").json()["total"]
    monkeypatch.setattr(cfg_module.config, "max_filesize_mb", 1)
    big = client.post(
        "/api/admin/songs/upload",
        data={"title": "超大文件"},
        files={"file": ("big.mp3", b"0" * (1024 * 1024 + 1), "audio/mpeg")},
    )
    assert big.status_code == 413
    assert client.get("/api/songs").json()["total"] == count_before
    assert not list(download_dir.glob(".upload_*"))

    list_res = client.get("/api/songs", params={"q": "本地测试"})
    assert any(item["id"] == song["id"] for item in list_res.json()["items"])
    assert client.delete(f"/api/admin/songs/{song['id']}").status_code == 200
    assert not file_path.exists()
```

- [ ] **Step 2: 运行测试确认失败**

Run: `cd backend && uv run --with-requirements requirements.txt pytest tests/test_api.py::test_admin_upload_audio_mixed_pipeline_auth_and_cleanup -v`
Expected: FAIL（404 或 multipart 依赖缺失；先在 `requirements.txt` 加入 `python-multipart>=0.0.18` 后再运行，确保失败原因是路由不存在）

- [ ] **Step 3: 实现**

1. `backend/requirements.txt` 追加一行：`python-multipart>=0.0.18`。
2. `backend/app/downloader.py` 的 `DownloadManager` 增加：

```python
def notify_song_completed(self, song: dict[str, Any]) -> None:
    self._spawn_completed_hook(song)
```

3. `backend/app/main.py`：
   - `from fastapi import ...` 补充 `File, Form, UploadFile`；新增 `import uuid`；导入 `AudioUploadError, prepare_audio, probe_audio_duration, save_upload_stream, validate_audio_extension`。
   - 新增路由 `@app.post("/api/admin/songs/upload", status_code=status.HTTP_201_CREATED)`，签名：

```python
async def upload_song(
    file: UploadFile = File(...),
    title: str = Form(...),
    artist: str = Form(""),
    requester: str = Form(""),
    message: str = Form(""),
    _: None = Depends(require_admin),
) -> dict[str, Any]:
```

   - 字段清洗：`title.strip()` 为空 → `HTTPException(422, "曲目名称不能为空")`，截断 200；`artist.strip()[:120]`；`requester.strip()[:32] or "管理员"`；`message.strip()[:120]`。
   - 流程：
     1. `ext = validate_audio_extension(file.filename)`；`token = uuid.uuid4().hex`；`temp_original = download_dir / f".upload_{token}.orig"`。
     2. `await save_upload_stream(file, temp_original, cfg_module.config.max_filesize_mb * 1024 * 1024)`。
     3. 读取设置 `audio_quality`（非 `128/192/320` 回退 `192`）；`output_path, final_ext = await prepare_audio(temp_original, ext, quality)`；`duration = await probe_audio_duration(output_path)`。
     4. `db.create_song(url=f"local://upload/{token}", normalized_url=f"local://upload/{token}", title=clean_title, artist=clean_artist, duration=duration, thumbnail="", platform="本地上传", requester=clean_requester, message=clean_message, default_format=final_ext)`。
     5. `final_name = f"{song_id:04d}_{sanitize_filename_part(clean_title)}.{final_ext}"`；`output_path.replace(download_dir / final_name)`。
     6. `db.update_song(song_id, status="completed", format=final_ext, progress=100.0, progress_text="上传完成", file_name=final_name, file_size=final_path.stat().st_size, error_message="", reviewed_at=now, completed_at=now)`；`completed is None` 时抛 500。
     7. `events.publish("song_created", {"song": completed})`；`downloader.notify_song_completed(completed)`；返回 `{"song": completed}`。
   - 捕获 `AudioUploadError` 转为 `HTTPException(status_code=exc.status_code, detail=str(exc))`。
   - `finally` 清理：删除仍存在的 `temp_original` 与转码临时文件；若记录已创建但未成功完成则 `db.delete_song(song_id)`；若成品已移动但更新失败则删除 `final_path`。
   - 顺序注意：`completed` 成功取得后再把“已成功的记录/成品”标记置空，避免 `finally` 误删。

- [ ] **Step 4: 运行测试确认通过**

Run: `cd backend && uv run --with-requirements requirements.txt pytest tests/test_uploader.py tests/test_api.py::test_admin_upload_audio_mixed_pipeline_auth_and_cleanup -v`
Expected: 全部 PASS

- [ ] **Step 5: 提交**

```bash
git add backend/requirements.txt backend/app/downloader.py backend/app/main.py backend/tests/test_api.py
git commit -m "feat(admin): add local audio upload endpoint" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 4: 前端上传校验模块与 XHR 上传 API

**Files:**
- Create: `frontend/src/uploadForm.js`
- Create: `frontend/tests/uploadForm.test.mjs`
- Modify: `frontend/src/api.js`

**Interfaces:**
- Consumes: `t`, `upsertSong`, `notify`（`api.js` 已导入）
- Produces:
  - `AUDIO_UPLOAD_ACCEPT: string`（扩展名 + `audio/*`）
  - `validateUploadForm({ fileName, fileSize, title, maxSizeMb }) -> 'fileRequired' | 'tooLarge' | 'titleRequired' | null`
  - `uploadSongApi(formData, onProgress?) -> Promise<song>`（`api.js`；`onProgress(percent: number)` 0–100）

**Steps:**

- [ ] **Step 1: 编写失败测试 `frontend/tests/uploadForm.test.mjs`**

```js
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { AUDIO_UPLOAD_ACCEPT, validateUploadForm } from '../src/uploadForm.js';

describe('validateUploadForm', () => {
  const valid = { fileName: 'song.mp3', fileSize: 1024, title: '晴天', maxSizeMb: 150 };

  it('returns null for valid input and allows exact size limit', () => {
    assert.equal(validateUploadForm(valid), null);
    assert.equal(
      validateUploadForm({ ...valid, fileSize: 150 * 1024 * 1024, maxSizeMb: 150 }),
      null,
    );
  });

  it('requires a selected file', () => {
    assert.equal(validateUploadForm({ ...valid, fileName: '' }), 'fileRequired');
  });

  it('rejects files over the limit', () => {
    assert.equal(
      validateUploadForm({ ...valid, fileSize: 150 * 1024 * 1024 + 1, maxSizeMb: 150 }),
      'tooLarge',
    );
  });

  it('requires a non-blank title', () => {
    assert.equal(validateUploadForm({ ...valid, title: '   ' }), 'titleRequired');
  });

  it('exposes audio accept list including mp3 and flac', () => {
    assert.ok(AUDIO_UPLOAD_ACCEPT.includes('.mp3'));
    assert.ok(AUDIO_UPLOAD_ACCEPT.includes('.flac'));
  });
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `cd frontend && node --test tests/uploadForm.test.mjs`
Expected: FAIL（无法解析 `../src/uploadForm.js`）

- [ ] **Step 3: 实现 `frontend/src/uploadForm.js` 并更新 `frontend/src/api.js`**

`uploadForm.js`：

```js
export const AUDIO_UPLOAD_ACCEPT =
  '.mp3,.m4a,.flac,.wav,.ogg,.oga,.opus,.aac,.ape,.wma,.aiff,.aif,audio/*';

export function validateUploadForm({ fileName, fileSize, title, maxSizeMb }) {
  if (!fileName) return 'fileRequired';
  if (
    Number.isFinite(maxSizeMb) &&
    maxSizeMb > 0 &&
    Number(fileSize || 0) > maxSizeMb * 1024 * 1024
  ) {
    return 'tooLarge';
  }
  if (!String(title || '').trim()) return 'titleRequired';
  return null;
}
```

`api.js` 新增导出 `uploadSongApi(formData, onProgress = null)`：使用 `XMLHttpRequest` POST `/api/admin/songs/upload`、`xhr.withCredentials = true`；`xhr.upload` 的 `progress` 事件在 `lengthComputable` 时回调 `onProgress(Math.min(100, Math.round(loaded / total * 100)))`；`load` 时解析 JSON，2xx 走 `upsertSong(data.song); notify('songs'); resolve(data.song)`，非 2xx 用 `data?.detail || t('common.requestFailed', { status: xhr.status })` reject（error 带 `status`）；`error` 事件 reject `new Error(t('admin.uploadFailed'))`。

- [ ] **Step 4: 运行测试与语法检查**

Run: `cd frontend && node --test tests/uploadForm.test.mjs && node --check src/api.js`
Expected: 5 passed 且 `node --check` 无输出

- [ ] **Step 5: 提交**

```bash
git add frontend/src/uploadForm.js frontend/tests/uploadForm.test.mjs frontend/src/api.js
git commit -m "feat(frontend): add upload form validation and upload API" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 5: 管理后台「上传歌曲」标签页、i18n、SSE 防重渲染与点歌单来源链接

**Files:**
- Modify: `frontend/src/views/adminView.js`
- Modify: `frontend/src/main.js`
- Modify: `frontend/src/views/queueView.js`
- Modify: `frontend/src/i18n/locales/zh-TW.js`、`zh-CN.js`、`en.js`
- Modify: `frontend/src/styles/main.css`

**Interfaces:**
- Consumes: Task 4 的 `uploadSongApi`、`validateUploadForm`、`AUDIO_UPLOAD_ACCEPT`
- Produces: admin tab 值 `upload`；表单元素 id：`upload-file-input`、`upload-choose-file-btn`、`upload-file-name`、`upload-title`、`upload-artist`、`upload-requester`、`upload-message`、`upload-submit-btn`、`upload-progress`、`upload-progress-text`

**Steps:**

- [ ] **Step 1: 在三个 locale 文件中加入以下键（保持键与占位符完全一致）**

```js
// zh-TW
'admin.tabUpload': '上傳歌曲',
'admin.uploadTitle': '上傳本地音訊',
'admin.uploadSubtitle': '管理員可直接上傳本地音訊檔案加入班級曲庫',
'admin.uploadFileLabel': '音訊檔案（必填）',
'admin.uploadChooseFile': '選擇檔案',
'admin.uploadNoFile': '尚未選擇檔案',
'admin.uploadFileHint': '支援 MP3 / M4A 直接儲存，其他格式自動轉為 MP3；單檔最大 {maxMb} MB',
'admin.uploadTitleLabel': '曲目名稱（必填）',
'admin.uploadTitlePlaceholder': '請輸入曲目名稱',
'admin.uploadArtistLabel': '歌手（選填）',
'admin.uploadArtistPlaceholder': '請輸入歌手',
'admin.uploadRequesterLabel': '點歌人',
'admin.uploadRequesterPlaceholder': '預設為「管理員」',
'admin.uploadMessageLabel': '點歌留言 / 祝福語（選填）',
'admin.uploadMessagePlaceholder': '選填',
'admin.uploadSubmitBtn': '上傳並入庫',
'admin.uploadDefaultRequester': '管理員',
'admin.uploadFileRequired': '請先選擇音訊檔案',
'admin.uploadTooLarge': '檔案超過大小限制（最大 {maxMb} MB）',
'admin.uploadTitleRequired': '曲目名稱不能為空',
'admin.uploadProgress': '上傳中 {pct}%',
'admin.uploadedToast': '已上傳並入庫《{title}》',
'admin.uploadFailed': '上傳失敗',

// zh-CN
'admin.tabUpload': '上传歌曲',
'admin.uploadTitle': '上传本地音频',
'admin.uploadSubtitle': '管理员可直接上传本地音频文件加入班级曲库',
'admin.uploadFileLabel': '音频文件（必填）',
'admin.uploadChooseFile': '选择文件',
'admin.uploadNoFile': '未选择文件',
'admin.uploadFileHint': '支持 MP3 / M4A 直接保存，其他格式自动转为 MP3；单文件最大 {maxMb} MB',
'admin.uploadTitleLabel': '曲目名称（必填）',
'admin.uploadTitlePlaceholder': '请输入曲目名称',
'admin.uploadArtistLabel': '歌手（选填）',
'admin.uploadArtistPlaceholder': '请输入歌手',
'admin.uploadRequesterLabel': '点歌人',
'admin.uploadRequesterPlaceholder': '默认为「管理员」',
'admin.uploadMessageLabel': '点歌留言 / 祝福语（选填）',
'admin.uploadMessagePlaceholder': '选填',
'admin.uploadSubmitBtn': '上传并入库',
'admin.uploadDefaultRequester': '管理员',
'admin.uploadFileRequired': '请先选择音频文件',
'admin.uploadTooLarge': '文件超过大小限制（最大 {maxMb} MB）',
'admin.uploadTitleRequired': '曲目名称不能为空',
'admin.uploadProgress': '上传中 {pct}%',
'admin.uploadedToast': '已上传并入库《{title}》',
'admin.uploadFailed': '上传失败',

// en
'admin.tabUpload': 'Upload',
'admin.uploadTitle': 'Upload Local Audio',
'admin.uploadSubtitle': 'Admins can upload local audio files directly into the class library',
'admin.uploadFileLabel': 'Audio file (required)',
'admin.uploadChooseFile': 'Choose file',
'admin.uploadNoFile': 'No file selected',
'admin.uploadFileHint': 'MP3 / M4A are saved as-is; other formats are transcoded to MP3. Max {maxMb} MB per file.',
'admin.uploadTitleLabel': 'Track title (required)',
'admin.uploadTitlePlaceholder': 'Enter track title',
'admin.uploadArtistLabel': 'Artist (optional)',
'admin.uploadArtistPlaceholder': 'Enter artist',
'admin.uploadRequesterLabel': 'Requested by',
'admin.uploadRequesterPlaceholder': 'Defaults to Admin',
'admin.uploadMessageLabel': 'Message (optional)',
'admin.uploadMessagePlaceholder': 'Optional',
'admin.uploadSubmitBtn': 'Upload to library',
'admin.uploadDefaultRequester': 'Admin',
'admin.uploadFileRequired': 'Please choose an audio file first',
'admin.uploadTooLarge': 'File exceeds size limit (max {maxMb} MB)',
'admin.uploadTitleRequired': 'Track title cannot be empty',
'admin.uploadProgress': 'Uploading {pct}%',
'admin.uploadedToast': 'Uploaded "{title}" to the library',
'admin.uploadFailed': 'Upload failed',
```

- [ ] **Step 2: 修改 `frontend/src/views/adminView.js`**

- 引入：`uploadSongApi`（来自 `../api.js`）、`validateUploadForm, AUDIO_UPLOAD_ACCEPT`（来自 `../uploadForm.js`）。
- `renderDashboardShell` 的 `mdui-tabs` 在 `manage` 与 `settings` 之间加入：

```html
<mdui-tab value="upload" icon="upload">
  ${escapeHtml(t('admin.tabUpload'))}
</mdui-tab>
```

- `renderAdminActiveSubTab` 增加分支：`else if (state.adminTab === 'upload') { renderUploadTab(body); }`。
- 新增 `function renderUploadTab(body)`：
  - 模板使用 `.settings-panel-card` 卡片 + `.form-stack` 表单；标题 `admin.uploadTitle` + `.page-subtitle` 显示 `admin.uploadSubtitle`；文件行标签使用 `admin.uploadFileLabel`；隐藏 `<input type="file" id="upload-file-input" accept="${AUDIO_UPLOAD_ACCEPT}" hidden />`；「选择文件」按钮 `#upload-choose-file-btn`（文案 `admin.uploadChooseFile`）触发 `fileInput.click()`；`#upload-file-name` 初始显示 `t('admin.uploadNoFile')`，选择后显示 `file.name · formatFileSize(file.size)`；`.supported-hint` 显示 `t('admin.uploadFileHint', { maxMb: state.maxFilesizeMb })`。
  - 字段：`#upload-title`（`maxlength="200"`）、`two-col-fields` 内 `#upload-artist`（`maxlength="120"`）与 `#upload-requester`（`maxlength="32"`，placeholder 为 `admin.uploadRequesterPlaceholder`，留空则不预填）、`#upload-message`（`maxlength="120"`）。
  - 进度区域（初始隐藏）：`<mdui-linear-progress id="upload-progress" max="100" value="0"></mdui-linear-progress>` 与 `#upload-progress-text`。
  - 提交按钮 `#upload-submit-btn`（`type="submit"`、`icon="cloud_upload"`）。
  - 事件：表单 `submit` 时 `event.preventDefault()`；用 `validateUploadForm({ fileName: file?.name || '', fileSize: file?.size || 0, title, maxSizeMb: state.maxFilesizeMb })` 校验，错误码映射：`fileRequired → admin.uploadFileRequired`、`tooLarge → admin.uploadTooLarge`（带 `{ maxMb }`）、`titleRequired → admin.uploadTitleRequired`，用 `snackbar({ message, placement: 'top' })` 提示；通过后组装 `FormData`（`file`、`title`、`artist`、`requester`：输入值 trim 或 `t('admin.uploadDefaultRequester')`、`message`），按钮 `loading = true; disabled = true`，显示进度区域，调用 `uploadSongApi(formData, (pct) => { progressEl.value = pct; progressTextEl.textContent = t('admin.uploadProgress', { pct }); })`；成功后 `snackbar({ message: t('admin.uploadedToast', { title: song.title }), placement: 'top' })` 并重新调用 `renderUploadTab(body)` 重置表单；失败 `snackbar({ message: err.message || t('admin.uploadFailed'), placement: 'top' })` 后恢复按钮与进度区域。

- [ ] **Step 3: 修改 `frontend/src/main.js` 与 `frontend/src/views/queueView.js`**

- `main.js` 的 `songs` 事件分支：`state.adminTab === 'settings'` 改成 `state.adminTab === 'settings' || state.adminTab === 'upload'`，两者都只调用 `renderAdminSummary(viewContainer)`，避免 SSE 更新清空正在填写/上传的表单（`settings` 事件分支保持仅 `settings`）。
- `queueView.js` 中为每首歌计算 `const hasSourceUrl = /^https?:\/\//i.test(song.url || '');`，并把「原链接」按钮包裹在 `${hasSourceUrl ? `…` : ''}` 中，使本地上传歌曲不显示无意义的来源链接。

- [ ] **Step 4: 补充 `frontend/src/styles/main.css` 最小样式**

新增 `.upload-file-row`（flex 横向 + 间距 + 允许换行）、`.upload-file-name`（次要文字颜色/溢出省略）、`.upload-progress-wrap`（纵向 flex + 间距）。

- [ ] **Step 5: 运行测试与构建**

Run: `cd frontend && node --test tests/*.test.mjs && npm run build`
Expected: 所有测试通过（含 i18n 键/占位符一致性），`vite build` 成功

- [ ] **Step 6: 提交**

```bash
git add frontend/src/views/adminView.js frontend/src/main.js frontend/src/views/queueView.js frontend/src/i18n/locales/zh-TW.js frontend/src/i18n/locales/zh-CN.js frontend/src/i18n/locales/en.js frontend/src/styles/main.css
git commit -m "feat(admin): add upload song tab to admin dashboard" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 6: Nginx 上传路由配置与全量验证

**Files:**
- Modify: `frontend/nginx.conf`

**Interfaces:**
- Consumes: Task 3 的上传接口路径
- Produces: 80 端口上传路由可接收大请求体；81 端口只读边界不变

**Steps:**

- [ ] **Step 1: 修改 `frontend/nginx.conf`**

在 80 端口 `server` 块内、`location /api/ {` 之前加入（其他 80 端口 location 保持 `client_max_body_size 16m` 继承）：

```nginx
    location = /api/admin/songs/upload {
        client_max_body_size 0;
        proxy_pass http://backend:8000;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_max_temp_file_size 0;
        proxy_read_timeout 300s;
    }
```

不得修改 81 端口 `server` 块。

- [ ] **Step 2: 检查 Nginx diff 与 81 端口边界**

Run: `git diff frontend/nginx.conf && sed -n '/listen 81/,$p' frontend/nginx.conf`
Expected: 仅 80 端口新增精确匹配 location 且含 `client_max_body_size 0;`；81 端口内容与修改前完全一致

- [ ] **Step 3: 后端全量测试**

Run: `cd backend && uv run --with-requirements requirements.txt pytest -v`
Expected: 全部 PASS（含新增上传测试与现有离线 e2e 测试）

- [ ] **Step 4: 前端全量测试与构建、语法检查**

Run: `cd frontend && node --test tests/*.test.mjs && npm run build && node --check src/views/adminView.js && node --check src/main.js && node --check src/views/queueView.js`
Expected: 全部通过，无报错输出

- [ ] **Step 5: 提交**

```bash
git add frontend/nginx.conf
git commit -m "chore(nginx): allow large uploads for admin audio upload" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
```
