from __future__ import annotations

import os
import secrets
from dataclasses import dataclass
from pathlib import Path


def _parse_bool(value: str | None, default: bool = False) -> bool:
    if value is None or value == "":
        return default
    return value.strip().lower() in {"1", "true", "yes", "on"}


def _parse_int(value: str | None, default: int, minimum: int = 1) -> int:
    if value is None or value.strip() == "":
        return default
    try:
        parsed = int(value.strip())
        return max(minimum, parsed)
    except ValueError:
        return default


def _load_or_create_secret(data_dir: Path) -> str:
    env_secret = os.getenv("ADMIN_SECRET_KEY", "").strip()
    if env_secret:
        return env_secret

    data_dir.mkdir(parents=True, exist_ok=True)
    secret_file = data_dir / ".secret_key"
    if secret_file.exists():
        stored = secret_file.read_text(encoding="utf-8").strip()
        if stored:
            return stored

    generated = secrets.token_hex(32)
    secret_file.write_text(generated, encoding="utf-8")
    try:
        os.chmod(secret_file, 0o600)
    except OSError:
        pass
    return generated


@dataclass
class Config:
    data_dir: Path
    download_dir: Path
    cookies_file: Path
    admin_password: str
    admin_secret_key: str
    session_ttl_seconds: int
    max_concurrent_downloads: int
    max_filesize_mb: int
    rate_limit_per_10min: int
    allow_private_urls: bool

    @property
    def db_path(self) -> Path:
        return self.data_dir / "app.db"

    @property
    def using_default_password(self) -> bool:
        return self.admin_password == "admin123"

    @classmethod
    def from_env(cls) -> "Config":
        data_dir = Path(os.getenv("DATA_DIR", "/data").strip() or "/data")
        download_dir = Path(os.getenv("DOWNLOAD_DIR", "/downloads").strip() or "/downloads")
        cookies_env = os.getenv("COOKIES_FILE", "").strip()
        if cookies_env:
            cookies_file = Path(cookies_env)
        else:
            default_cookies = Path("/cookies/cookies.txt")
            local_cookies = data_dir.parent / "cookies" / "cookies.txt"
            if not default_cookies.exists() and (local_cookies.exists() or local_cookies.parent.exists()):
                cookies_file = local_cookies
            else:
                cookies_file = default_cookies
        admin_password = os.getenv("ADMIN_PASSWORD", "").strip() or "admin123"
        admin_secret_key = _load_or_create_secret(data_dir)

        return cls(
            data_dir=data_dir,
            download_dir=download_dir,
            cookies_file=cookies_file,
            admin_password=admin_password,
            admin_secret_key=admin_secret_key,
            session_ttl_seconds=_parse_int(os.getenv("SESSION_TTL_SECONDS"), 604800, minimum=60),
            max_concurrent_downloads=_parse_int(os.getenv("MAX_CONCURRENT_DOWNLOADS"), 2, minimum=1),
            max_filesize_mb=_parse_int(os.getenv("MAX_FILESIZE_MB"), 150, minimum=1),
            rate_limit_per_10min=_parse_int(os.getenv("RATE_LIMIT_PER_10MIN"), 15, minimum=1),
            allow_private_urls=_parse_bool(os.getenv("ALLOW_PRIVATE_URLS"), False),
        )


config = Config.from_env()


def reload_config() -> Config:
    global config
    config = Config.from_env()
    return config
