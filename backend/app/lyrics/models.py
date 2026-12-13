from __future__ import annotations

import re
from dataclasses import asdict, dataclass, field
from typing import Any, Literal

Alignment = Literal["left", "right", "unspecified"]

_INSTRUMENTAL_PATTERNS = (
    re.compile(r"^\s*纯音乐[，,。\s]*(请欣赏|敬请欣赏)?\s*$"),
    re.compile(r"^\s*此歌曲为没有填词的纯音乐[，,。\s]*(请您欣赏|请欣赏)?\s*$"),
    re.compile(r"^\s*instrumental(\s+only)?\s*$", re.IGNORECASE),
    re.compile(r"^\s*\[?\s*纯音乐\s*\]?\s*$"),
)


class LyricsParseError(ValueError):
    """Raised when incoming lyrics data is malformed, corrupted, or undecodable."""


@dataclass(slots=True)
class Syllable:
    text: str
    start_ms: int
    end_ms: int


@dataclass(slots=True)
class BgVocalLine:
    start_ms: int
    end_ms: int
    text: str
    syllables: list[Syllable] = field(default_factory=list)
    translation: str = ""
    romaji: str = ""


@dataclass(slots=True)
class LyricLine:
    start_ms: int | None
    end_ms: int | None
    text: str
    alignment: Alignment = "unspecified"
    syllables: list[Syllable] = field(default_factory=list)
    translation: str = ""
    romaji: str = ""
    bg_vocals: list[BgVocalLine] = field(default_factory=list)


@dataclass(slots=True)
class ParsedLyrics:
    format: str
    is_synced: bool
    is_syllable: bool
    lines: list[LyricLine] = field(default_factory=list)
    offset_ms: int = 0
    instrumental: bool = False


def _is_instrumental_text(text: str) -> bool:
    cleaned = text.strip()
    if not cleaned:
        return False
    return any(pat.match(cleaned) for pat in _INSTRUMENTAL_PATTERNS)


def _clamp_syllables(syllables: list[Syllable], fallback_start: int) -> list[Syllable]:
    clamped: list[Syllable] = []
    for syl in syllables:
        if not syl.text:
            continue
        start = max(0, int(syl.start_ms))
        end = max(start, int(syl.end_ms))
        if start < fallback_start and fallback_start >= 0:
            # Preserve valid timing, only ensure non-negative monotonic end
            pass
        clamped.append(Syllable(text=syl.text, start_ms=start, end_ms=end))
    return clamped


def _has_real_syllables(lines: list[LyricLine]) -> bool:
    if not lines:
        return False
    if len(lines) >= 2:
        return any(len(line.syllables) >= 2 for line in lines)
    return len(lines[0].syllables) >= 2 or (
        len(lines[0].syllables) == 1 and len(lines[0].text.strip()) <= 4
    )


def normalize_lyrics(parsed: ParsedLyrics, duration_ms: int | None = None) -> ParsedLyrics:
    """Normalize lyric lines, fill missing end_ms, clamp syllable bounds, and detect instrumentals."""
    if not parsed.is_synced:
        plain_lines = [
            LyricLine(
                start_ms=None,
                end_ms=None,
                text=line.text.strip(),
                alignment=line.alignment,
                syllables=[],
                translation=line.translation.strip(),
                romaji=line.romaji.strip(),
                bg_vocals=[],
            )
            for line in parsed.lines
            if line.text.strip()
        ]
        instrumental = parsed.instrumental or (
            len(plain_lines) == 1 and _is_instrumental_text(plain_lines[0].text)
        )
        return ParsedLyrics(
            format=parsed.format,
            is_synced=False,
            is_syllable=False,
            lines=plain_lines,
            offset_ms=parsed.offset_ms,
            instrumental=instrumental,
        )

    cleaned_lines: list[LyricLine] = []
    for line in parsed.lines:
        if line.start_ms is None:
            continue
        start = max(0, int(line.start_ms))
        syls = _clamp_syllables(line.syllables, start)
        bg_list: list[BgVocalLine] = []
        for bg in line.bg_vocals:
            if not bg.text.strip() and not bg.syllables:
                continue
            bg_start = max(0, int(bg.start_ms))
            bg_syls = _clamp_syllables(bg.syllables, bg_start)
            bg_end = max(bg_start, int(bg.end_ms))
            if bg_syls:
                bg_end = max(bg_end, max(s.end_ms for s in bg_syls))
            bg_text = bg.text or "".join(s.text for s in bg_syls)
            bg_list.append(
                BgVocalLine(
                    start_ms=bg_start,
                    end_ms=bg_end,
                    text=bg_text,
                    syllables=bg_syls,
                    translation=bg.translation.strip(),
                    romaji=bg.romaji.strip(),
                )
            )

        text = line.text
        if not text and syls:
            text = "".join(s.text for s in syls)
        if not text.strip() and not bg_list:
            continue

        end = int(line.end_ms) if line.end_ms is not None else None
        if syls:
            syl_end = max(s.end_ms for s in syls)
            if end is None or end < syl_end:
                end = syl_end

        cleaned_lines.append(
            LyricLine(
                start_ms=start,
                end_ms=end,
                text=text,
                alignment=line.alignment,
                syllables=syls,
                translation=line.translation.strip(),
                romaji=line.romaji.strip(),
                bg_vocals=bg_list,
            )
        )

    cleaned_lines.sort(key=lambda item: (item.start_ms or 0))

    total = len(cleaned_lines)
    for idx, line in enumerate(cleaned_lines):
        start = line.start_ms or 0
        if line.end_ms is None or line.end_ms <= start:
            next_start: int | None = None
            for nxt in cleaned_lines[idx + 1 :]:
                if nxt.start_ms is not None and nxt.start_ms > start:
                    next_start = nxt.start_ms
                    break
            if next_start is not None:
                inferred_end = min(next_start, start + 12000)
            elif duration_ms and duration_ms > start:
                inferred_end = min(duration_ms, start + 8000)
            else:
                inferred_end = start + 5000
            line.end_ms = max(start, inferred_end)
        elif duration_ms and idx == total - 1 and line.end_ms > duration_ms + 5000:
            line.end_ms = max(start, duration_ms)

    has_syllables = bool(parsed.is_syllable and _has_real_syllables(cleaned_lines))
    if not has_syllables:
        for line in cleaned_lines:
            line.syllables = []
    non_empty_texts = [line.text.strip() for line in cleaned_lines if line.text.strip()]
    instrumental = parsed.instrumental or (
        0 < len(non_empty_texts) <= 2 and all(_is_instrumental_text(t) for t in non_empty_texts)
    )

    return ParsedLyrics(
        format=parsed.format,
        is_synced=True,
        is_syllable=has_syllables,
        lines=cleaned_lines,
        offset_ms=parsed.offset_ms,
        instrumental=instrumental,
    )


def _serialize_line(line: LyricLine) -> dict[str, Any]:
    return {
        "start_ms": line.start_ms,
        "end_ms": line.end_ms,
        "text": line.text,
        "alignment": line.alignment,
        "syllables": [asdict(s) for s in line.syllables],
        "translation": line.translation,
        "romaji": line.romaji,
        "bg_vocals": [
            {
                "start_ms": bg.start_ms,
                "end_ms": bg.end_ms,
                "text": bg.text,
                "syllables": [asdict(s) for s in bg.syllables],
                "translation": bg.translation,
                "romaji": bg.romaji,
            }
            for bg in line.bg_vocals
        ],
    }


def to_lyrics_document(
    *,
    song_id: int,
    status: str,
    source: str,
    parsed: ParsedLyrics | None,
    matched_title: str = "",
    matched_artist: str = "",
    matched_duration_ms: int | None = None,
    offset_ms: int = 0,
    updated_at: str = "",
) -> dict[str, Any]:
    """Serialize normalized lyrics into the public API response shape."""
    if parsed is None:
        return empty_lyrics_document(song_id, status=status, updated_at=updated_at)

    lines = [_serialize_line(line) for line in parsed.lines]
    has_translation = any(
        bool(line.translation) or any(bool(bg.translation) for bg in line.bg_vocals)
        for line in parsed.lines
    )
    has_romaji = any(
        bool(line.romaji) or any(bool(bg.romaji) for bg in line.bg_vocals)
        for line in parsed.lines
    )

    return {
        "song_id": song_id,
        "status": "instrumental" if parsed.instrumental and status == "found" else status,
        "source": source,
        "format": parsed.format,
        "is_synced": parsed.is_synced,
        "is_syllable": parsed.is_syllable,
        "has_translation": has_translation,
        "has_romaji": has_romaji,
        "offset_ms": int(offset_ms),
        "matched_title": matched_title,
        "matched_artist": matched_artist,
        "matched_duration_ms": matched_duration_ms,
        "updated_at": updated_at,
        "lines": lines,
    }


def empty_lyrics_document(
    song_id: int,
    *,
    status: str = "none",
    updated_at: str = "",
) -> dict[str, Any]:
    """Build an empty read-only lyrics response when no local lyrics are stored."""
    return {
        "song_id": song_id,
        "status": status,
        "source": "none",
        "format": "none",
        "is_synced": False,
        "is_syllable": False,
        "has_translation": False,
        "has_romaji": False,
        "offset_ms": 0,
        "matched_title": "",
        "matched_artist": "",
        "matched_duration_ms": None,
        "updated_at": updated_at,
        "lines": [],
    }
