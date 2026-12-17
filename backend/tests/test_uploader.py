from __future__ import annotations

import asyncio
import io
import subprocess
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
        asyncio.run(
            save_upload_stream(
                UploadFile(file=io.BytesIO(b"abcde"), filename="a.mp3"),
                over,
                max_bytes=4,
            )
        )
    assert exc.value.status_code == 413
    assert not over.exists()

    empty = tmp_path / "empty.orig"
    with pytest.raises(AudioUploadError) as exc2:
        asyncio.run(
            save_upload_stream(
                UploadFile(file=io.BytesIO(b""), filename="a.mp3"),
                empty,
                max_bytes=4,
            )
        )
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


def test_probe_audio_duration_rejects_disallowed_container_format(tmp_path: Path) -> None:
    disguised = tmp_path / "disguised.mka"
    subprocess.run(
        [
            "ffmpeg",
            "-nostdin",
            "-y",
            "-loglevel",
            "error",
            "-f",
            "lavfi",
            "-i",
            "sine=frequency=440:duration=1",
            "-c:a",
            "flac",
            str(disguised),
        ],
        check=True,
        capture_output=True,
    )
    with pytest.raises(AudioUploadError) as exc:
        asyncio.run(probe_audio_duration(disguised))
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
