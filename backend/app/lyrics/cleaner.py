from __future__ import annotations

import re
from dataclasses import dataclass
from urllib.parse import parse_qs, urlsplit


@dataclass(slots=True)
class CleanedQuery:
    title: str
    artist: str
    raw_query: str
    direct_provider: str | None = None
    direct_id: str | None = None


_NETEASE_ID_RE = re.compile(r"[?&]id=(\d+)")
_QQ_DETAIL_RE = re.compile(r"/songDetail/([0-9A-Za-z]+)")
_QQ_SONGMID_RE = re.compile(r"[?&]songmid=([0-9A-Za-z]+)", re.IGNORECASE)

_BRACKET_NOISE_RE = re.compile(
    r"[\(\[【（]\s*[^()\[\]【】（）]*?"
    r"(?:official|mv|music\s*video|lyric\s*video|audio|live|hd|4k|8k|60\s*fps|"
    r"hi-?res|flac|mp3|sq|hq|lossless|无损|高音质|官方|完整版|纯享版|现场版|翻唱|cover|lyrics?|中文字幕|双语字幕|动态歌词)"
    r"[^()\[\]【】（）]*?[\)\]】）]",
    re.IGNORECASE,
)
_LEADING_TAG_RE = re.compile(r"^\s*(?:【[^】]{1,24}】|\[[^\]]{1,24}\])\s*")
_TRAILING_TAG_RE = re.compile(r"\s*(?:【[^】]{1,24}】|\[[^\]]{1,24}\])\s*$")
_FEAT_RE = re.compile(r"\s*[\(\[]?\s*(?:feat\.?|ft\.?|featuring)\s+[^)\]]+[\)\]]?", re.IGNORECASE)
_TOPIC_RE = re.compile(r"\s*-\s*Topic\s*$", re.IGNORECASE)
_MULTI_SPACE_RE = re.compile(r"\s+")


def extract_direct_track(url: str) -> tuple[str | None, str | None]:
    """Extract native Netease song ID or QQ Music song MID directly from known music URLs."""
    if not url:
        return None, None
    try:
        parsed = urlsplit(url.strip())
    except ValueError:
        return None, None

    host = (parsed.hostname or "").lower()
    full_target = f"{parsed.path}?{parsed.query}#{parsed.fragment}"

    if "music.163.com" in host:
        match = _NETEASE_ID_RE.search(full_target)
        if match:
            return "netease", match.group(1)

    if "y.qq.com" in host:
        match = _QQ_DETAIL_RE.search(parsed.path)
        if match:
            return "qq", match.group(1)
        mid_match = _QQ_SONGMID_RE.search(full_target)
        if mid_match:
            return "qq", mid_match.group(1)
        qs = parse_qs(parsed.query)
        mid = (qs.get("songmid") or qs.get("mid") or [""])[0].strip()
        if mid and re.fullmatch(r"[0-9A-Za-z]+", mid):
            return "qq", mid

    return None, None


def _strip_noise(text: str) -> str:
    cleaned = text.strip()
    if not cleaned:
        return ""
    for _ in range(3):
        prev = cleaned
        cleaned = _BRACKET_NOISE_RE.sub(" ", cleaned)
        cleaned = _LEADING_TAG_RE.sub("", cleaned)
        cleaned = _TRAILING_TAG_RE.sub("", cleaned)
        if cleaned == prev:
            break
    cleaned = _FEAT_RE.sub("", cleaned)
    cleaned = _MULTI_SPACE_RE.sub(" ", cleaned).strip(" -_·|")
    return cleaned


def _clean_artist(artist: str) -> str:
    cleaned = _TOPIC_RE.sub("", artist or "").strip()
    cleaned = _FEAT_RE.sub("", cleaned)
    cleaned = _MULTI_SPACE_RE.sub(" ", cleaned).strip(" -_·|")
    return cleaned


def clean_song_query(title: str, artist: str = "", url: str = "") -> CleanedQuery:
    """Clean video/platform title noise and split artist/title for lyrics search."""
    direct_provider, direct_id = extract_direct_track(url)
    cleaned_title = _strip_noise(title or "")
    cleaned_artist = _clean_artist(artist)

    if not cleaned_artist:
        for sep in (" - ", " — ", " – "):
            if sep in cleaned_title:
                left, right = cleaned_title.split(sep, 1)
                left_s = left.strip()
                right_s = right.strip()
                if left_s and right_s:
                    cleaned_artist = left_s
                    cleaned_title = right_s
                    break

    if not cleaned_title:
        cleaned_title = (title or "").strip()

    # Avoid duplicating artist when title already starts with it
    if cleaned_artist and cleaned_title:
        raw_query = f"{cleaned_artist} {cleaned_title}"
    else:
        raw_query = cleaned_title or cleaned_artist

    return CleanedQuery(
        title=cleaned_title,
        artist=cleaned_artist,
        raw_query=raw_query.strip(),
        direct_provider=direct_provider,
        direct_id=direct_id,
    )
