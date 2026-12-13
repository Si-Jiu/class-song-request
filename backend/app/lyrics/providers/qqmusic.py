# Notice of Origin & Modifications (Apache License 2.0):
# The QQ Music anonymous mobile search (`DoSearchForQQMusicMobile`), desktop search
# payload, `<em>` highlight cleanup, and `lyric_download.fcg` QRC retrieval logic
# in this module are adapted from WXRIW/Lyricify-Lyrics-Helper:
#   - Lyricify.Lyrics.Helper/Providers/Web/QQMusic/Api.cs
#   - Source: https://github.com/WXRIW/Lyricify-Lyrics-Helper (Apache-2.0)
#
# Key modifications made in this adaptation:
#   - Implemented as an async Python `httpx` provider (`QQMusicProvider`).
#   - Added 3-tier search fallback (`DoSearchForQQMusicMobile` -> `client_search_cp`
#     -> `DoSearchForQQMusicDesktop`) and 3-tier fetch fallback (`lyric_download.fcg`
#     -> `GetPlayLyricInfo` -> `fcg_query_lyric_new.fcg`).
#   - Replaced XML DOM parsing of the outer `lyric_download.fcg` envelope with regex
#     tag extraction to handle malformed `<miniversion="1" />` tags cleanly.
#   - Disambiguated plaintext LRC vs hex-encrypted QRC vs Base64 payloads before decoding.

from __future__ import annotations

import base64
import html
import json
import re
from typing import Any

from ..decrypters import decrypt_qrc
from ..models import LyricsParseError
from ..parsers import parse_lrc, parse_qrc
from .base import LyricCandidate, ProviderLyricsResult

_HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
        "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36"
    ),
    "Referer": "https://y.qq.com/",
}

_MOBILE_CLIENT_VERSION = "20080508"
_MOBILE_HEADERS = {
    "Content-Type": "application/x-www-form-urlencoded",
    "User-Agent": f"QQMusic {_MOBILE_CLIENT_VERSION}(android)",
    "Accept": "*/*",
}

_LYRIC_DOWNLOAD_HEADERS = {
    "User-Agent": _HEADERS["User-Agent"],
    "Referer": "https://c.y.qq.com/",
}

_EM_TAG_RE = re.compile(r"</?em>", re.IGNORECASE)
_QRC_LINE_START_RE = re.compile(r"^\[\d+,\d+\]", re.MULTILINE)


def _clean_qq_text(text: str) -> str:
    cleaned = _EM_TAG_RE.sub("", text or "")
    return html.unescape(cleaned).strip()


def _extract_xml_tag(xml_text: str, tag: str) -> str:
    uncommented = xml_text.replace("<!--", "").replace("-->", "")
    match = re.search(
        rf"<{tag}\b[^>]*>(?:\s*<!\[CDATA\[)?(.*?)(?:\]\]>\s*)?</{tag}>",
        uncommented,
        re.DOTALL | re.IGNORECASE,
    )
    return match.group(1).strip() if match else ""


def _is_qrc_text(text: str) -> bool:
    return (
        "<QrcInfos" in text
        or "LyricContent=" in text
        or bool(_QRC_LINE_START_RE.search(text))
    )


def _decode_maybe_b64_or_qrc(raw_val: str) -> tuple[str, bool]:
    """Return (decoded_text, is_qrc_payload)."""
    val = (raw_val or "").strip()
    if not val:
        return "", False

    if "<QrcInfos" in val or "LyricContent=" in val:
        return val.lstrip("\ufeff"), True

    compact = re.sub(r"\s+", "", val)
    if (
        len(compact) >= 32
        and len(compact) % 2 == 0
        and all(ch in "0123456789abcdefABCDEF" for ch in compact)
    ):
        decoded = decrypt_qrc(compact)
        return decoded, _is_qrc_text(decoded)

    # Plaintext LRC or unencrypted QRC from <contentts> / plaintext responses
    if val.startswith("[") or "\n[" in val or any(ord(ch) > 127 for ch in val):
        text = val.lstrip("\ufeff")
        return text, _is_qrc_text(text)

    # Strict Base64 decoding (QQ returns base64 LRC or base64 XML/hex QRC)
    try:
        raw_bytes = base64.b64decode(compact, validate=True)
    except Exception:
        return val, False

    try:
        txt = raw_bytes.decode("utf-8").lstrip("\ufeff")
        if txt.strip():
            return txt, _is_qrc_text(txt)
    except UnicodeDecodeError:
        decoded = decrypt_qrc(raw_bytes)
        return decoded, _is_qrc_text(decoded)

    return val, False


class QQMusicProvider:
    name = "qq"

    def _song_to_candidate(self, song: dict[str, Any]) -> LyricCandidate | None:
        mid = str(song.get("mid") or song.get("songmid") or "").strip()
        raw_sid = song.get("id") if song.get("id") is not None else song.get("songid")
        try:
            sid = int(raw_sid or 0)
        except (TypeError, ValueError):
            sid = 0
        if not mid and sid <= 0:
            return None

        title = _clean_qq_text(
            str(song.get("name") or song.get("title") or song.get("songname") or "")
        )
        singers = ", ".join(
            cleaned
            for s in (song.get("singer") or [])
            if isinstance(s, dict) and (cleaned := _clean_qq_text(str(s.get("name") or "")))
        )
        album_obj = song.get("album")
        album_raw = (
            album_obj.get("name")
            if isinstance(album_obj, dict)
            else song.get("albumname")
        )
        album = _clean_qq_text(str(album_raw or ""))
        interval = song.get("interval")
        dur_ms = (
            int(interval) * 1000
            if isinstance(interval, (int, float)) and interval > 0
            else None
        )
        return LyricCandidate(
            provider=self.name,
            candidate_id=f"{mid}:{sid}",
            title=title,
            artist=singers,
            album=album,
            duration_ms=dur_ms,
            has_syllable_hint=False,
            lyric_type="unknown",
        )

    def _collect_candidates(self, song_list: list[Any], limit: int) -> list[LyricCandidate]:
        candidates: list[LyricCandidate] = []
        for song in song_list:
            if not isinstance(song, dict):
                continue
            cand = self._song_to_candidate(song)
            if cand is not None:
                candidates.append(cand)
                if len(candidates) >= limit:
                    break
        return candidates

    async def _search_mobile(self, client: Any, query: str, limit: int) -> list[LyricCandidate]:
        # Anonymous mobile call: omitting "cv" when ct="11" avoids empty responses.
        payload = {
            "comm": {
                "ct": "11",
                "v": _MOBILE_CLIENT_VERSION,
                "tmeLoginType": "0",
                "tmeLoginMethod": "0",
            },
            "music.search.SearchCgiService.DoSearchForQQMusicMobile": {
                "module": "music.search.SearchCgiService",
                "method": "DoSearchForQQMusicMobile",
                "param": {
                    "query": query,
                    "highlight": 1,
                    "searchid": "",
                    "sub_searchid": 0,
                    "search_type": 0,
                    "nqc_flag": 0,
                    "sin": 0,
                    "ein": 30,
                    "page_num": 1,
                    "num_per_page": limit,
                    "cat": 2,
                    "grp": 1,
                    "remoteplace": "",
                    "from": "",
                    "multi_zhida": 1,
                    "sem": 0,
                    "related_data": "",
                    "ambi_data": "",
                },
            },
        }
        resp = await client.post(
            "https://u6.y.qq.com/cgi-bin/musicu.fcg",
            content=json.dumps(payload, ensure_ascii=False).encode("utf-8"),
            headers=_MOBILE_HEADERS,
        )
        if resp.status_code != 200:
            return []
        data = resp.json()
        svc = data.get("music.search.SearchCgiService.DoSearchForQQMusicMobile", {})
        if svc.get("code") not in (None, 0):
            return []
        songs = svc.get("data", {}).get("body", {}).get("item_song", []) or []
        return self._collect_candidates(songs, limit)

    async def _search_client_cp(self, client: Any, query: str, limit: int) -> list[LyricCandidate]:
        resp = await client.get(
            "https://c.y.qq.com/soso/fcgi-bin/client_search_cp",
            params={"w": query, "n": limit, "p": 1, "format": "json"},
            headers=_HEADERS,
        )
        if resp.status_code != 200:
            return []
        data = resp.json()
        songs = data.get("data", {}).get("song", {}).get("list", []) or []
        return self._collect_candidates(songs, limit)

    async def _search_desktop(self, client: Any, query: str, limit: int) -> list[LyricCandidate]:
        payload = {
            "req_1": {
                "method": "DoSearchForQQMusicDesktop",
                "module": "music.search.SearchCgiService",
                "param": {
                    "num_per_page": str(limit),
                    "page_num": "1",
                    "query": query,
                    "search_type": 0,
                },
            },
        }
        resp = await client.post(
            "https://u6.y.qq.com/cgi-bin/musicu.fcg",
            json=payload,
            headers=_LYRIC_DOWNLOAD_HEADERS,
        )
        if resp.status_code != 200:
            return []
        data = resp.json()
        songs = (
            data.get("req_1", {})
            .get("data", {})
            .get("body", {})
            .get("song", {})
            .get("list", [])
            or []
        )
        return self._collect_candidates(songs, limit)

    async def search(
        self,
        client: Any,
        query: str,
        *,
        artist: str = "",
        duration_ms: int | None = None,
        limit: int = 8,
    ) -> list[LyricCandidate]:
        if not query.strip():
            return []

        for searcher in (self._search_mobile, self._search_client_cp, self._search_desktop):
            try:
                candidates = await searcher(client, query, limit)
            except Exception:
                candidates = []
            if candidates:
                return candidates
        return []

    def _try_parse_qq_bundle(
        self,
        lyric_raw: str,
        trans_raw: str = "",
        roma_raw: str = "",
    ) -> ProviderLyricsResult | None:
        if not lyric_raw or not lyric_raw.strip():
            return None

        try:
            decoded_lyric, is_qrc = _decode_maybe_b64_or_qrc(lyric_raw)
        except LyricsParseError:
            return None

        if not decoded_lyric.strip():
            return None

        trans_text = ""
        if trans_raw:
            try:
                trans_text, _ = _decode_maybe_b64_or_qrc(trans_raw)
            except LyricsParseError:
                trans_text = ""

        roma_text = ""
        if roma_raw:
            try:
                roma_text, _ = _decode_maybe_b64_or_qrc(roma_raw)
            except LyricsParseError:
                roma_text = ""

        if is_qrc:
            try:
                parsed = parse_qrc(decoded_lyric, trans_lrc=trans_text, roma_lrc=roma_text)
                return ProviderLyricsResult(
                    provider=self.name,
                    parsed=parsed,
                    raw_lyrics=decoded_lyric,
                )
            except LyricsParseError:
                pass

        try:
            parsed = parse_lrc(decoded_lyric, trans_lrc=trans_text, roma_lrc=roma_text)
            return ProviderLyricsResult(
                provider=self.name,
                parsed=parsed,
                raw_lyrics=decoded_lyric,
            )
        except LyricsParseError:
            return None

    async def _fetch_lyric_download(self, client: Any, song_id: int) -> ProviderLyricsResult | None:
        if song_id <= 0:
            return None
        resp = await client.post(
            "https://c.y.qq.com/qqmusic/fcgi-bin/lyric_download.fcg",
            data={
                "version": "15",
                "miniversion": "82",
                "lrctype": "4",
                "musicid": str(song_id),
            },
            headers=_LYRIC_DOWNLOAD_HEADERS,
        )
        if resp.status_code != 200:
            return None
        xml_text = resp.text
        return self._try_parse_qq_bundle(
            _extract_xml_tag(xml_text, "content"),
            _extract_xml_tag(xml_text, "contentts"),
            _extract_xml_tag(xml_text, "contentroma"),
        )

    async def _fetch_play_lyric_info(
        self,
        client: Any,
        song_mid: str,
        song_id: int,
    ) -> ProviderLyricsResult | None:
        if not song_mid and song_id <= 0:
            return None
        param: dict[str, Any] = {
            "crypt": 1,
            "qrc": 1,
            "trans": 1,
            "roma": 1,
        }
        if song_mid:
            param["songMID"] = song_mid
        if song_id > 0:
            param["songID"] = song_id
        payload = {
            "comm": {"cv": 4747474, "ct": 24, "format": "json", "platform": "yqq.json"},
            "req_1": {
                "module": "music.musichallSong.PlayLyricInfo",
                "method": "GetPlayLyricInfo",
                "param": param,
            },
        }
        resp = await client.post(
            "https://u.y.qq.com/cgi-bin/musicu.fcg",
            json=payload,
            headers=_HEADERS,
        )
        if resp.status_code != 200:
            return None
        body = resp.json().get("req_1", {}).get("data", {})
        return self._try_parse_qq_bundle(
            str(body.get("lyric") or ""),
            str(body.get("trans") or ""),
            str(body.get("roma") or ""),
        )

    async def _fetch_query_lyric_new(self, client: Any, song_mid: str) -> ProviderLyricsResult | None:
        if not song_mid:
            return None
        resp = await client.get(
            "https://c.y.qq.com/lyric/fcgi-bin/fcg_query_lyric_new.fcg",
            params={"songmid": song_mid, "format": "json", "nobase64": 0},
            headers=_HEADERS,
        )
        if resp.status_code != 200:
            return None
        data = resp.json()
        return self._try_parse_qq_bundle(
            str(data.get("lyric") or ""),
            str(data.get("trans") or ""),
        )

    async def fetch(
        self,
        client: Any,
        candidate_id: str,
        extra: dict[str, Any] | None = None,
    ) -> ProviderLyricsResult | None:
        raw_id = candidate_id.strip()
        if not raw_id:
            return None
        if ":" in raw_id:
            mid_part, sid_part = raw_id.split(":", 1)
            song_mid = mid_part.strip()
            sid_str = sid_part.strip()
            song_id = int(sid_str) if sid_str.isdigit() else 0
        elif raw_id.isdigit():
            song_mid = ""
            song_id = int(raw_id)
        else:
            song_mid = raw_id
            song_id = 0

        attempts = (
            lambda: self._fetch_lyric_download(client, song_id),
            lambda: self._fetch_play_lyric_info(client, song_mid, song_id),
            lambda: self._fetch_query_lyric_new(client, song_mid),
        )
        for attempt in attempts:
            try:
                result = await attempt()
            except Exception:
                result = None
            if result is not None:
                return result
        return None
