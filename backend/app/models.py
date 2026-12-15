from __future__ import annotations

from typing import Literal, Optional
from pydantic import BaseModel, Field, field_validator


SongFormat = Literal["mp3", "m4a", "mp4"]
AudioQuality = Literal["128", "192", "320"]


class ProbeRequest(BaseModel):
    url: str = Field(..., min_length=1, max_length=2048)


class SongCreateRequest(BaseModel):
    url: str = Field(..., min_length=1, max_length=2048)
    title: Optional[str] = Field(default=None, max_length=200)
    artist: Optional[str] = Field(default=None, max_length=120)
    duration: Optional[int] = Field(default=None, ge=0, le=86400)
    thumbnail: Optional[str] = Field(default=None, max_length=2048)
    requester: str = Field(..., min_length=1, max_length=32)
    message: str = Field(default="", max_length=120)

    @field_validator("requester")
    @classmethod
    def clean_requester(cls, v: str) -> str:
        cleaned = v.strip()
        if not cleaned:
            raise ValueError("请填写点歌人姓名或昵称")
        return cleaned

    @field_validator("message")
    @classmethod
    def clean_message(cls, v: str) -> str:
        return v.strip()

    @field_validator("title", "artist", "thumbnail")
    @classmethod
    def clean_optional_str(cls, v: Optional[str]) -> Optional[str]:
        if v is None:
            return None
        cleaned = v.strip()
        return cleaned or None


class AdminLoginRequest(BaseModel):
    password: str = Field(..., min_length=1, max_length=256)


class ApproveRequest(BaseModel):
    format: Optional[SongFormat] = None


class RejectRequest(BaseModel):
    reason: str = Field(default="", max_length=200)

    @field_validator("reason")
    @classmethod
    def clean_reason(cls, v: str) -> str:
        return v.strip()


class RetryRequest(BaseModel):
    format: Optional[SongFormat] = None


class SongUpdateRequest(BaseModel):
    title: Optional[str] = Field(default=None, min_length=1, max_length=200)
    requester: Optional[str] = Field(default=None, min_length=1, max_length=32)
    message: Optional[str] = Field(default=None, max_length=120)

    @field_validator("title")
    @classmethod
    def clean_title(cls, v: Optional[str]) -> Optional[str]:
        if v is None:
            return None
        cleaned = v.strip()
        if not cleaned:
            raise ValueError("曲目名称不能为空")
        return cleaned

    @field_validator("requester")
    @classmethod
    def clean_requester(cls, v: Optional[str]) -> Optional[str]:
        if v is None:
            return None
        cleaned = v.strip()
        if not cleaned:
            raise ValueError("点歌人姓名不能为空")
        return cleaned

    @field_validator("message")
    @classmethod
    def clean_message(cls, v: Optional[str]) -> Optional[str]:
        if v is None:
            return None
        return v.strip()


class SettingsUpdateRequest(BaseModel):
    class_name: Optional[str] = Field(default=None, min_length=1, max_length=40)
    announcement: Optional[str] = Field(default=None, max_length=300)
    default_format: Optional[SongFormat] = None
    audio_quality: Optional[AudioQuality] = None
    max_duration_sec: Optional[int] = Field(default=None, ge=0, le=7200)
    public_preview: Optional[bool] = None
    allow_submissions: Optional[bool] = None
    auto_fetch_lyrics: Optional[bool] = None

    @field_validator("class_name")
    @classmethod
    def clean_class_name(cls, v: Optional[str]) -> Optional[str]:
        if v is None:
            return None
        cleaned = v.strip()
        if not cleaned:
            raise ValueError("班级名称不能为空")
        return cleaned

    @field_validator("announcement")
    @classmethod
    def clean_announcement(cls, v: Optional[str]) -> Optional[str]:
        if v is None:
            return None
        return v.strip()


class LyricsSaveRequest(BaseModel):
    provider: Optional[Literal["qq", "netease", "kugou", "lrclib"]] = None
    candidate_id: Optional[str] = Field(default=None, max_length=256)
    title: str = Field(default="", max_length=200)
    artist: str = Field(default="", max_length=120)
    duration_ms: Optional[int] = Field(default=None, ge=0, le=86400000)
    raw_text: Optional[str] = Field(default=None, max_length=524288)
    raw_base64: Optional[str] = Field(default=None, max_length=720000)
    filename: str = Field(default="", max_length=256)
    format_hint: Literal["auto", "ttml", "yrc", "qrc", "krc", "lyricify", "lrc", "plain"] = "auto"
    offset_ms: int = Field(default=0, ge=-30000, le=30000)


class LyricsOffsetRequest(BaseModel):
    offset_ms: int = Field(..., ge=-30000, le=30000)
