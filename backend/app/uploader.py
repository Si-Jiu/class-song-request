from __future__ import annotations

import asyncio
import json
import logging
import os
import signal
import tempfile
from pathlib import Path

from fastapi import UploadFile

logger = logging.getLogger("class-jukebox.uploader")

DIRECT_AUDIO_EXTENSIONS: set[str] = {".mp3", ".m4a"}
ALLOWED_AUDIO_EXTENSIONS: set[str] = DIRECT_AUDIO_EXTENSIONS | {
    ".flac",
    ".wav",
    ".ogg",
    ".oga",
    ".opus",
    ".aac",
    ".ape",
    ".wma",
    ".aiff",
    ".aif",
}
_VALID_QUALITIES = {"128", "192", "320"}
_PROBE_TIMEOUT_SEC = 30.0
_TRANSCODE_TIMEOUT_SEC = 600.0
_MAX_STDERR_BYTES = 64 * 1024
_PROTOCOL_WHITELIST = "file,pipe"
_ALLOWED_FORMAT_NAMES = {
    "mp3",
    "wav",
    "flac",
    "ogg",
    "aac",
    "mov",
    "mp4",
    "m4a",
    "3gp",
    "3g2",
    "mj2",
    "ape",
    "asf",
    "aiff",
}


class AudioUploadError(Exception):
    def __init__(self, message: str, status_code: int = 422) -> None:
        super().__init__(message)
        self.status_code = status_code


def validate_audio_extension(filename: str | None) -> str:
    ext = Path(filename or "").suffix.lower()
    if ext not in ALLOWED_AUDIO_EXTENSIONS:
        raise AudioUploadError("不支持的音频格式", 400)
    return ext


async def save_upload_stream(upload: UploadFile, dest: Path, max_bytes: int) -> int:
    total = 0
    try:
        with dest.open("wb") as fh:
            while True:
                chunk = await upload.read(1024 * 1024)
                if not chunk:
                    break
                total += len(chunk)
                if total > max_bytes:
                    raise AudioUploadError("文件超过大小限制", 413)
                fh.write(chunk)
        if total == 0:
            raise AudioUploadError("上传文件为空", 422)
        return total
    except BaseException:
        try:
            dest.unlink(missing_ok=True)
        except OSError:
            pass
        raise


async def _terminate_process(proc: asyncio.subprocess.Process) -> None:
    if proc.returncode is None:
        try:
            os.killpg(proc.pid, signal.SIGKILL)
        except (ProcessLookupError, PermissionError, OSError):
            try:
                proc.kill()
            except ProcessLookupError:
                pass
    try:
        await proc.wait()
    except (ProcessLookupError, OSError):
        pass


async def _run_command(
    cmd: list[str],
    timeout: float,
    *,
    capture_stdout: bool = True,
) -> tuple[int, bytes, bytes]:
    stderr_file = tempfile.TemporaryFile()
    try:
        try:
            proc = await asyncio.create_subprocess_exec(
                *cmd,
                stdin=asyncio.subprocess.DEVNULL,
                stdout=asyncio.subprocess.PIPE if capture_stdout else asyncio.subprocess.DEVNULL,
                stderr=stderr_file,
                start_new_session=True,
            )
        except FileNotFoundError as exc:
            raise AudioUploadError("服务器缺少 ffmpeg，无法处理音频", 500) from exc

        try:
            stdout, _ = await asyncio.wait_for(proc.communicate(), timeout=timeout)
        except asyncio.TimeoutError as exc:
            await _terminate_process(proc)
            raise AudioUploadError("音频处理超时", 422) from exc
        except BaseException:
            await _terminate_process(proc)
            raise

        stderr_file.seek(0, os.SEEK_END)
        size = stderr_file.tell()
        stderr_file.seek(max(0, size - _MAX_STDERR_BYTES))
        stderr = stderr_file.read()

        return int(proc.returncode or 0), stdout or b"", stderr
    finally:
        stderr_file.close()


async def probe_audio_duration(path: Path) -> int | None:
    returncode, stdout, _stderr = await _run_command(
        [
            "ffprobe",
            "-v",
            "error",
            "-protocol_whitelist",
            _PROTOCOL_WHITELIST,
            "-select_streams",
            "a:0",
            "-read_intervals",
            "%+#1",
            "-show_entries",
            "stream=codec_name:format=format_name,duration:packet=stream_index",
            "-of",
            "json",
            str(path),
        ],
        _PROBE_TIMEOUT_SEC,
    )
    if returncode != 0:
        raise AudioUploadError("无法识别的音频文件", 422)

    try:
        data = json.loads(stdout.decode("utf-8", errors="replace") or "{}")
    except json.JSONDecodeError as exc:
        raise AudioUploadError("无法识别的音频文件", 422) from exc

    streams = data.get("streams") or []
    packets = data.get("packets") or []
    if (
        not streams
        or not any(isinstance(stream, dict) and stream.get("codec_name") for stream in streams)
        or not packets
    ):
        raise AudioUploadError("无法识别的音频文件", 422)

    format_info = data.get("format") or {}
    format_names = {
        name.strip()
        for name in str(format_info.get("format_name") or "").split(",")
        if name.strip()
    }
    if not format_names or not format_names.issubset(_ALLOWED_FORMAT_NAMES):
        raise AudioUploadError("无法识别的音频文件", 422)

    raw_duration = format_info.get("duration")
    try:
        duration = float(raw_duration)
    except (TypeError, ValueError):
        return None
    if duration <= 0:
        return None
    return int(round(duration))


async def prepare_audio(source: Path, ext: str, audio_quality: str) -> tuple[Path, str]:
    ext_lower = (ext or "").lower()
    if ext_lower in DIRECT_AUDIO_EXTENSIONS:
        return source, ext_lower.lstrip(".")

    quality = audio_quality if audio_quality in _VALID_QUALITIES else "192"
    destination = source.with_suffix(".mp3")
    cmd = [
        "ffmpeg",
        "-nostdin",
        "-y",
        "-hide_banner",
        "-loglevel",
        "error",
        "-protocol_whitelist",
        _PROTOCOL_WHITELIST,
        "-i",
        str(source),
        "-vn",
        "-map_metadata",
        "0",
        "-c:a",
        "libmp3lame",
        "-b:a",
        f"{quality}k",
        str(destination),
    ]
    try:
        returncode, _stdout, stderr = await _run_command(
            cmd,
            _TRANSCODE_TIMEOUT_SEC,
            capture_stdout=False,
        )
    except BaseException:
        destination.unlink(missing_ok=True)
        raise

    if returncode != 0:
        destination.unlink(missing_ok=True)
        detail = stderr.decode("utf-8", errors="replace").strip()[-200:]
        logger.warning("Audio transcode failed for %s: %s", source.name, detail)
        raise AudioUploadError("音频转码失败", 422)
    return destination, "mp3"
