from __future__ import annotations

import sqlite3
import threading
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

DEFAULT_SETTINGS: dict[str, str] = {
    "class_name": "班级点歌台",
    "announcement": "粘贴歌曲或视频链接即可点歌，IT 委员审核通过后将自动使用 yt-dlp 下载至班级曲库。",
    "default_format": "mp3",
    "audio_quality": "192",
    "max_duration_sec": "600",
    "public_preview": "true",
    "allow_submissions": "true",
}

ALL_STATUSES = ("pending", "queued", "downloading", "completed", "rejected", "failed")


def utc_now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


class Database:
    def __init__(self, db_path: Path) -> None:
        self.db_path = Path(db_path)
        self._lock = threading.Lock()
        self._conn: sqlite3.Connection | None = None

    def _get_conn(self) -> sqlite3.Connection:
        if self._conn is None:
            self.db_path.parent.mkdir(parents=True, exist_ok=True)
            conn = sqlite3.connect(
                str(self.db_path),
                timeout=15.0,
                check_same_thread=False,
            )
            conn.row_factory = sqlite3.Row
            conn.execute("PRAGMA journal_mode=WAL;")
            conn.execute("PRAGMA foreign_keys=ON;")
            conn.execute("PRAGMA synchronous=NORMAL;")
            self._conn = conn
        return self._conn

    def close(self) -> None:
        with self._lock:
            if self._conn is not None:
                self._conn.close()
                self._conn = None

    def init_db(self) -> None:
        with self._lock:
            conn = self._get_conn()
            conn.executescript(
                """
                CREATE TABLE IF NOT EXISTS song_requests (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    url TEXT NOT NULL,
                    normalized_url TEXT NOT NULL,
                    title TEXT NOT NULL,
                    artist TEXT NOT NULL DEFAULT '',
                    duration INTEGER,
                    thumbnail TEXT NOT NULL DEFAULT '',
                    platform TEXT NOT NULL DEFAULT '',
                    requester TEXT NOT NULL,
                    message TEXT NOT NULL DEFAULT '',
                    status TEXT NOT NULL DEFAULT 'pending',
                    format TEXT NOT NULL DEFAULT 'mp3',
                    progress REAL NOT NULL DEFAULT 0.0,
                    progress_text TEXT NOT NULL DEFAULT '',
                    file_name TEXT NOT NULL DEFAULT '',
                    file_size INTEGER,
                    reject_reason TEXT NOT NULL DEFAULT '',
                    error_message TEXT NOT NULL DEFAULT '',
                    created_at TEXT NOT NULL,
                    reviewed_at TEXT,
                    completed_at TEXT
                );
                CREATE INDEX IF NOT EXISTS idx_song_requests_status ON song_requests(status);
                CREATE INDEX IF NOT EXISTS idx_song_requests_norm_url ON song_requests(normalized_url);
                CREATE INDEX IF NOT EXISTS idx_song_requests_created_at ON song_requests(created_at DESC);

                CREATE TABLE IF NOT EXISTS settings (
                    key TEXT PRIMARY KEY,
                    value TEXT NOT NULL
                );
                """
            )
            for key, value in DEFAULT_SETTINGS.items():
                conn.execute(
                    "INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)",
                    (key, value),
                )
            conn.commit()

    @staticmethod
    def _row_to_dict(row: sqlite3.Row | None) -> dict[str, Any] | None:
        if row is None:
            return None
        return dict(row)

    def get_settings(self) -> dict[str, str]:
        with self._lock:
            conn = self._get_conn()
            rows = conn.execute("SELECT key, value FROM settings").fetchall()
            result = dict(DEFAULT_SETTINGS)
            for row in rows:
                result[row["key"]] = row["value"]
            return result

    def update_settings(self, updates: dict[str, str]) -> dict[str, str]:
        with self._lock:
            conn = self._get_conn()
            for key, value in updates.items():
                if key in DEFAULT_SETTINGS:
                    conn.execute(
                        """
                        INSERT INTO settings (key, value) VALUES (?, ?)
                        ON CONFLICT(key) DO UPDATE SET value = excluded.value
                        """,
                        (key, str(value)),
                    )
            conn.commit()
        return self.get_settings()

    def create_song(
        self,
        *,
        url: str,
        normalized_url: str,
        title: str,
        artist: str = "",
        duration: int | None = None,
        thumbnail: str = "",
        platform: str = "",
        requester: str,
        message: str = "",
        default_format: str = "mp3",
    ) -> dict[str, Any]:
        now = utc_now_iso()
        with self._lock:
            conn = self._get_conn()
            cursor = conn.execute(
                """
                INSERT INTO song_requests (
                    url, normalized_url, title, artist, duration, thumbnail, platform,
                    requester, message, status, format, progress, progress_text, created_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, 0.0, '', ?)
                """,
                (
                    url,
                    normalized_url,
                    title,
                    artist,
                    duration,
                    thumbnail,
                    platform,
                    requester,
                    message,
                    default_format,
                    now,
                ),
            )
            conn.commit()
            row = conn.execute(
                "SELECT * FROM song_requests WHERE id = ?",
                (cursor.lastrowid,),
            ).fetchone()
            assert row is not None
            return dict(row)

    def get_song(self, song_id: int) -> dict[str, Any] | None:
        with self._lock:
            conn = self._get_conn()
            row = conn.execute("SELECT * FROM song_requests WHERE id = ?", (song_id,)).fetchone()
            return self._row_to_dict(row)

    def find_active_duplicate(self, normalized_url: str) -> dict[str, Any] | None:
        with self._lock:
            conn = self._get_conn()
            row = conn.execute(
                """
                SELECT * FROM song_requests
                WHERE normalized_url = ?
                  AND status IN ('pending', 'queued', 'downloading', 'completed')
                ORDER BY id DESC
                LIMIT 1
                """,
                (normalized_url,),
            ).fetchone()
            return self._row_to_dict(row)

    def list_songs(
        self,
        *,
        status: str | None = None,
        q: str | None = None,
        limit: int = 100,
        offset: int = 0,
    ) -> dict[str, Any]:
        with self._lock:
            conn = self._get_conn()

            where_clauses: list[str] = []
            params: list[Any] = []

            if status and status.strip().lower() != "all":
                statuses = [s.strip().lower() for s in status.split(",") if s.strip()]
                valid = [s for s in statuses if s in ALL_STATUSES]
                if valid:
                    placeholders = ",".join("?" for _ in valid)
                    where_clauses.append(f"status IN ({placeholders})")
                    params.extend(valid)
                else:
                    where_clauses.append("1 = 0")

            if q and q.strip():
                pattern = f"%{q.strip()}%"
                where_clauses.append(
                    "(title LIKE ? OR artist LIKE ? OR requester LIKE ? OR message LIKE ? OR platform LIKE ?)"
                )
                params.extend([pattern, pattern, pattern, pattern, pattern])

            where_sql = f"WHERE {' AND '.join(where_clauses)}" if where_clauses else ""

            total_row = conn.execute(
                f"SELECT COUNT(*) AS cnt FROM song_requests {where_sql}",
                params,
            ).fetchone()
            total = int(total_row["cnt"]) if total_row else 0

            rows = conn.execute(
                f"""
                SELECT * FROM song_requests
                {where_sql}
                ORDER BY id DESC
                LIMIT ? OFFSET ?
                """,
                [*params, limit, offset],
            ).fetchall()

            count_rows = conn.execute(
                "SELECT status, COUNT(*) AS cnt FROM song_requests GROUP BY status"
            ).fetchall()
            counts = {s: 0 for s in ALL_STATUSES}
            all_count = 0
            for cr in count_rows:
                st = cr["status"]
                cnt = int(cr["cnt"])
                all_count += cnt
                if st in counts:
                    counts[st] = cnt
            counts["all"] = all_count

            return {
                "items": [dict(r) for r in rows],
                "total": total,
                "counts": counts,
            }

    def update_song(self, song_id: int, **fields: Any) -> dict[str, Any] | None:
        if not fields:
            return self.get_song(song_id)

        allowed = {
            "title",
            "artist",
            "duration",
            "thumbnail",
            "platform",
            "status",
            "format",
            "progress",
            "progress_text",
            "file_name",
            "file_size",
            "reject_reason",
            "error_message",
            "reviewed_at",
            "completed_at",
        }
        assignments: list[str] = []
        values: list[Any] = []
        for key, value in fields.items():
            if key in allowed:
                assignments.append(f"{key} = ?")
                values.append(value)

        if not assignments:
            return self.get_song(song_id)

        values.append(song_id)
        with self._lock:
            conn = self._get_conn()
            conn.execute(
                f"UPDATE song_requests SET {', '.join(assignments)} WHERE id = ?",
                values,
            )
            conn.commit()
            row = conn.execute("SELECT * FROM song_requests WHERE id = ?", (song_id,)).fetchone()
            return self._row_to_dict(row)

    def delete_song(self, song_id: int) -> dict[str, Any] | None:
        with self._lock:
            conn = self._get_conn()
            row = conn.execute("SELECT * FROM song_requests WHERE id = ?", (song_id,)).fetchone()
            if row is None:
                return None
            conn.execute("DELETE FROM song_requests WHERE id = ?", (song_id,))
            conn.commit()
            return dict(row)

    def recover_interrupted_downloads(self) -> list[int]:
        with self._lock:
            conn = self._get_conn()
            conn.execute(
                """
                UPDATE song_requests
                SET status = 'queued',
                    progress = 0.0,
                    progress_text = '服务重启，等待重新下载...'
                WHERE status = 'downloading'
                """
            )
            conn.commit()
            rows = conn.execute(
                """
                SELECT id FROM song_requests
                WHERE status = 'queued'
                ORDER BY COALESCE(reviewed_at, created_at) ASC, id ASC
                """
            ).fetchall()
            return [int(r["id"]) for r in rows]
