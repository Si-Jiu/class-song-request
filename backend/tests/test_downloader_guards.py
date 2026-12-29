from __future__ import annotations

import asyncio
import threading
from pathlib import Path

import pytest

from app import config as cfg_module
from app import downloader as downloader_module
from app.database import Database
from app.events import EventBus


def _make_db_and_queued_song(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    data_dir = tmp_path / "data"
    download_dir = tmp_path / "downloads"
    data_dir.mkdir(parents=True, exist_ok=True)
    download_dir.mkdir(parents=True, exist_ok=True)
    monkeypatch.setattr(cfg_module.config, "data_dir", data_dir)
    monkeypatch.setattr(cfg_module.config, "download_dir", download_dir)
    db = Database(data_dir / "app.db")
    db.init_db()
    song = db.create_song(
        url="https://example.com/video",
        normalized_url="https://example.com/video",
        title="Guard Test",
        requester="Tester",
    )
    db.update_song(song["id"], status="queued", format="mp3")
    return db, download_dir, song["id"]


def test_progress_hook_cancellation_cleans_partial_file(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    db, download_dir, song_id = _make_db_and_queued_song(tmp_path, monkeypatch)
    manager = downloader_module.DownloadManager(db=db, events=EventBus())

    class CancelYDL:
        def __init__(self, opts: dict) -> None:
            self.opts = opts

        def __enter__(self) -> "CancelYDL":
            return self

        def __exit__(self, *args) -> bool:
            return False

        def extract_info(self, url: str, download: bool = True) -> dict:
            part = Path(self.opts["outtmpl"].replace(".%(ext)s", ".mp3.part"))
            part.write_bytes(b"partial-data")
            manager._cancel_flags[song_id].set()
            self.opts["progress_hooks"][0](
                {"status": "downloading", "downloaded_bytes": 1, "total_bytes": 10}
            )
            return {"title": "Guard Test"}

    monkeypatch.setattr(downloader_module.yt_dlp, "YoutubeDL", CancelYDL)
    try:
        asyncio.run(manager._process_song(song_id))
        song = db.get_song(song_id)
        assert song is not None
        assert song["status"] == "failed"
        assert "取消" in song["error_message"]
        assert list(download_dir.glob("*.part")) == []
    finally:
        db.close()


def test_final_file_exceeding_max_filesize_fails(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    db, download_dir, song_id = _make_db_and_queued_song(tmp_path, monkeypatch)
    monkeypatch.setattr(cfg_module.config, "max_filesize_mb", 1)
    manager = downloader_module.DownloadManager(db=db, events=EventBus())

    class BigYDL:
        def __init__(self, opts: dict) -> None:
            self.opts = opts
            self.final = Path(self.opts["outtmpl"].replace(".%(ext)s", ".mp3"))

        def __enter__(self) -> "BigYDL":
            return self

        def __exit__(self, *args) -> bool:
            return False

        def extract_info(self, url: str, download: bool = True) -> dict:
            self.final.write_bytes(b"x" * (1024 * 1024 + 16))
            return {"title": "Big", "requested_downloads": [{"filepath": str(self.final)}]}

        def prepare_filename(self, info: dict) -> str:
            return str(self.final)

    monkeypatch.setattr(downloader_module.yt_dlp, "YoutubeDL", BigYDL)
    try:
        asyncio.run(manager._process_song(song_id))
        song = db.get_song(song_id)
        assert song is not None
        assert song["status"] == "failed"
        assert "大小" in song["error_message"] or "超过" in song["error_message"]
        assert list(download_dir.glob(f"{song_id:04d}_*.mp3")) == []
    finally:
        db.close()


def test_stop_sets_all_cancel_flags() -> None:
    manager = downloader_module.DownloadManager(db=None, events=EventBus())  # type: ignore[arg-type]
    flag = threading.Event()
    manager._cancel_flags[1] = flag
    asyncio.run(manager.stop())
    assert flag.is_set()
