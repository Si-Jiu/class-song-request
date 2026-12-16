# Notice of Origin & Modifications (Apache License 2.0):
# The QQ Music anonymous mobile search (`DoSearchForQQMusicMobile`), desktop search
# payload, `<em>` highlight cleanup, `grp` sub-track extraction, and `lyric_download.fcg`
# QRC retrieval logic in this module are adapted from WXRIW/Lyricify-Lyrics-Helper:
#   - Lyricify.Lyrics.Helper/Providers/Web/QQMusic/Api.cs
#   - Lyricify.Lyrics.Helper/Searchers/QQMusicSearcher.cs
#   - Copyright 2023 XY Wang, WXRIW
#   - Source: https://github.com/WXRIW/Lyricify-Lyrics-Helper (Apache-2.0)
#   - License copy: LICENSES/Apache-2.0.txt
#
# Key modifications made in this adaptation:
#   - Implemented as an async Python `httpx` provider (`QQMusicProvider`).
#   - Added 3-tier search fallback (`DoSearchForQQMusicMobile` -> `DoSearchForQQMusicDesktop`
#     with `comm` -> `smartbox_new.fcg` + batch `fcg_play_single_song.fcg` enrichment) and a
#     `code: 2001` rate-limit cooldown circuit breaker.
#   - Added 3-tier fetch fallback (`lyric_download.fcg` -> `GetPlayLyricInfo`
#     -> `fcg_query_lyric_new.fcg`) with LRC-to-QRC syllable upgrade and JSONP handling.
#   - Replaced XML DOM parsing of the outer `lyric_download.fcg` envelope with regex
#     tag extraction to handle malformed `<miniversion="1" />` tags cleanly.
#   - Disambiguated plaintext LRC vs hex-encrypted QRC vs Base64 payloads before decoding.

from __future__ import annotations

import asyncio
import base64
import html
import json
import logging
import random
import re
import time
from typing import Any

from ..decrypters import decrypt_qrc
from ..models import LyricsParseError
from ..parsers import parse_lrc, parse_qrc
from .base import LyricCandidate, ProviderLyricsResult

logger = logging.getLogger(__name__)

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

_SEARCH_MOBILE_TIMEOUT = 3.0
_SEARCH_DESKTOP_TIMEOUT = 3.0
_SEARCH_SMARTBOX_TIMEOUT = 2.5
_ENRICH_METADATA_TIMEOUT = 2.0
_FETCH_DOWNLOAD_TIMEOUT = 3.5
_FETCH_PLAY_INFO_TIMEOUT = 3.5
_FETCH_QUERY_NEW_TIMEOUT = 2.5
_SEARCH_CGI_COOLDOWN_SEC = 60.0

_EM_TAG_RE = re.compile(r"</?em>", re.IGNORECASE)
_QRC_LINE_START_RE = re.compile(r"^\[\d+,\d+\]", re.MULTILINE)
_JSONP_RE = re.compile(r"^\s*[A-Za-z0-9_$.]+\s*\((.*)\)\s*;?\s*$", re.DOTALL)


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


def _parse_json_or_jsonp(resp: Any) -> dict[str, Any]:
    """Decode a JSON or JSONP HTTP response into a dict safely."""
    try:
        parsed = resp.json()
        if isinstance(parsed, dict):
            return parsed
    except Exception:
        pass

    raw_text = _response_utf8_text(resp).strip()
    if not raw_text:
        return {}
    jsonp_match = _JSONP_RE.match(raw_text)
    if jsonp_match:
        raw_text = jsonp_match.group(1).strip()
    try:
        parsed = json.loads(raw_text)
    except Exception:
        return {}
    return parsed if isinstance(parsed, dict) else {}


def _response_utf8_text(resp: Any) -> str:
    """Prefer strict UTF-8 decoding of raw bytes before falling back to `resp.text`."""
    raw_content = getattr(resp, "content", None)
    if isinstance(raw_content, (bytes, bytearray)) and raw_content:
        try:
            return bytes(raw_content).decode("utf-8")
        except UnicodeDecodeError:
            pass
    text = getattr(resp, "text", "")
    return text if isinstance(text, str) else ""


def _build_search_id() -> str:
    return str(random.randint(10**15, 10**16 - 1))


def _smartbox_query_variants(query: str, artist: str = "") -> list[str]:
    base = re.sub(r"\s+", " ", (query or "").strip())
    if not base:
        return []

    variants: list[str] = []
    seen: set[str] = set()

    def _add(candidate: str) -> None:
        norm = re.sub(r"\s+", " ", (candidate or "").strip())
        if not norm:
            return
        key = norm.lower()
        if key not in seen:
            seen.add(key)
            variants.append(norm)

    _add(base)

    clean_artist = (artist or "").strip()
    if clean_artist:
        stripped = re.sub(re.escape(clean_artist), " ", base, flags=re.IGNORECASE)
        stripped = re.sub(r"\s+", " ", stripped).strip(" -_·|")
        _add(stripped)

    for sep in (" - ", " — ", " – "):
        if sep in base:
            _, right = base.split(sep, 1)
            _add(right)
            break

    tokens = base.split()
    if len(tokens) >= 2:
        tail = " ".join(tokens[1:]).strip()
        if len(tail) >= 2:
            _add(tail)
        head = " ".join(tokens[:-1]).strip()
        if len(head) >= 2:
            _add(head)

    return variants


class QQMusicProvider:
    name = "qq"

    def __init__(self) -> None:
        self._search_cgi_cooldown_until: float = 0.0

    def _song_to_candidate(self, song: dict[str, Any]) -> LyricCandidate | None:
        mid = str(song.get("mid") or song.get("songmid") or "").strip()
        raw_sid = song.get("id") if song.get("id") is not None else song.get("songid")
        if raw_sid is None:
            raw_sid = song.get("docid")
        try:
            sid = int(raw_sid or 0)
        except (TypeError, ValueError):
            sid = 0
        if not mid and sid <= 0:
            return None

        title = _clean_qq_text(
            str(song.get("name") or song.get("title") or song.get("songname") or "")
        )
        singer_raw = song.get("singer")
        if isinstance(singer_raw, list):
            singers = ", ".join(
                cleaned
                for s in singer_raw
                if isinstance(s, dict) and (cleaned := _clean_qq_text(str(s.get("name") or "")))
            )
        elif isinstance(singer_raw, str):
            singers = _clean_qq_text(singer_raw)
        else:
            singers = ""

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
        seen_ids: set[str] = set()
        grp_tracks: list[Any] = []

        def _append_song(song_obj: Any) -> bool:
            if not isinstance(song_obj, dict):
                return False
            cand = self._song_to_candidate(song_obj)
            if cand is None or cand.candidate_id in seen_ids:
                return False
            seen_ids.add(cand.candidate_id)
            candidates.append(cand)
            return len(candidates) >= limit

        for song in song_list:
            if not isinstance(song, dict):
                continue
            if _append_song(song):
                return candidates
            if isinstance(song.get("grp"), list):
                grp_tracks.extend(song["grp"])

        for sub_song in grp_tracks:
            if _append_song(sub_song):
                break
        return candidates

    async def _search_mobile(
        self,
        client: Any,
        query: str,
        limit: int,
    ) -> tuple[list[LyricCandidate], bool]:
        # Anonymous mobile call: omitting "cv" when ct="11" avoids empty responses.
        payload = {
            "comm": {
                "ct": "11",
                "v": _MOBILE_CLIENT_VERSION,
                "tmeLoginType": "0",
                "tmeLoginMethod": "0",
                "tmeAppID": "qqmusic",
            },
            "music.search.SearchCgiService.DoSearchForQQMusicMobile": {
                "module": "music.search.SearchCgiService",
                "method": "DoSearchForQQMusicMobile",
                "param": {
                    "query": query,
                    "highlight": 1,
                    "searchid": _build_search_id(),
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
        resp = await asyncio.wait_for(
            client.post(
                "https://u6.y.qq.com/cgi-bin/musicu.fcg",
                content=json.dumps(payload, ensure_ascii=False).encode("utf-8"),
                headers=_MOBILE_HEADERS,
            ),
            timeout=_SEARCH_MOBILE_TIMEOUT,
        )
        if resp.status_code != 200:
            logger.debug("QQ mobile search HTTP %s for %r", resp.status_code, query)
            return [], False
        data = _parse_json_or_jsonp(resp)
        if data.get("code") not in (None, 0):
            logger.debug("QQ mobile search top code=%s for %r", data.get("code"), query)
            return [], data.get("code") == 2001
        svc = data.get("music.search.SearchCgiService.DoSearchForQQMusicMobile", {})
        if not isinstance(svc, dict):
            return [], False
        svc_code = svc.get("code")
        svc_data = svc.get("data") or {}
        inner_code = svc_data.get("code") if isinstance(svc_data, dict) else None
        if svc_code == 2001 or inner_code == 2001:
            logger.warning("QQ mobile search rate-limited (code=2001) for %r", query)
            return [], True
        if svc_code not in (None, 0) or inner_code not in (None, 0):
            logger.debug(
                "QQ mobile search error svc_code=%s inner_code=%s for %r",
                svc_code,
                inner_code,
                query,
            )
            return [], False
        songs = svc_data.get("body", {}).get("item_song", []) or []
        return self._collect_candidates(songs, limit), False

    async def _search_desktop(
        self,
        client: Any,
        query: str,
        limit: int,
    ) -> tuple[list[LyricCandidate], bool]:
        payload = {
            "comm": {
                "ct": "19",
                "cv": "1859",
                "uin": "0",
                "tmeAppID": "qqmusic",
            },
            "req_1": {
                "method": "DoSearchForQQMusicDesktop",
                "module": "music.search.SearchCgiService",
                "param": {
                    "grp": 1,
                    "num_per_page": limit,
                    "page_num": 1,
                    "query": query,
                    "search_type": 0,
                },
            },
        }
        resp = await asyncio.wait_for(
            client.post(
                "https://u.y.qq.com/cgi-bin/musicu.fcg",
                json=payload,
                headers=_LYRIC_DOWNLOAD_HEADERS,
            ),
            timeout=_SEARCH_DESKTOP_TIMEOUT,
        )
        if resp.status_code != 200:
            logger.debug("QQ desktop search HTTP %s for %r", resp.status_code, query)
            return [], False
        data = _parse_json_or_jsonp(resp)
        if data.get("code") not in (None, 0):
            logger.debug("QQ desktop search top code=%s for %r", data.get("code"), query)
            return [], data.get("code") == 2001
        req_1 = data.get("req_1", {})
        if not isinstance(req_1, dict):
            return [], False
        svc_code = req_1.get("code")
        req_data = req_1.get("data") or {}
        inner_code = req_data.get("code") if isinstance(req_data, dict) else None
        if svc_code == 2001 or inner_code == 2001:
            logger.warning("QQ desktop search rate-limited (code=2001) for %r", query)
            return [], True
        if svc_code not in (None, 0) or inner_code not in (None, 0):
            logger.debug(
                "QQ desktop search error svc_code=%s inner_code=%s for %r",
                svc_code,
                inner_code,
                query,
            )
            return [], False
        songs = req_data.get("body", {}).get("song", {}).get("list", []) or []
        return self._collect_candidates(songs, limit), False

    async def _enrich_candidates_metadata(
        self,
        client: Any,
        candidates: list[LyricCandidate],
    ) -> None:
        mids: list[str] = []
        seen_mids: set[str] = set()
        for cand in candidates:
            mid = cand.candidate_id.split(":", 1)[0].strip()
            needs_enrich = cand.duration_ms is None or not cand.album or cand.candidate_id.endswith(":0")
            if mid and needs_enrich and mid not in seen_mids:
                seen_mids.add(mid)
                mids.append(mid)
        if not mids:
            return

        try:
            resp = await asyncio.wait_for(
                client.get(
                    "https://c.y.qq.com/v8/fcg-bin/fcg_play_single_song.fcg",
                    params={"songmid": ",".join(mids[:8]), "format": "json", "platform": "yqq"},
                    headers=_LYRIC_DOWNLOAD_HEADERS,
                ),
                timeout=_ENRICH_METADATA_TIMEOUT,
            )
        except Exception as exc:
            logger.debug("QQ metadata enrichment failed: %r", exc)
            return

        if resp.status_code != 200:
            return
        payload = _parse_json_or_jsonp(resp)
        song_items = payload.get("data") or []
        if not isinstance(song_items, list):
            return

        by_mid: dict[str, dict[str, Any]] = {}
        by_id: dict[str, dict[str, Any]] = {}
        for item in song_items:
            if not isinstance(item, dict):
                continue
            item_mid = str(item.get("mid") or item.get("songmid") or "").strip()
            item_id = item.get("id") if item.get("id") is not None else item.get("songid")
            if item_mid:
                by_mid[item_mid] = item
            if item_id is not None:
                by_id[str(item_id)] = item

        for cand in candidates:
            mid_part, _, sid_part = cand.candidate_id.partition(":")
            detail = by_mid.get(mid_part) or (by_id.get(sid_part) if sid_part and sid_part != "0" else None)
            if not detail:
                continue
            interval = detail.get("interval")
            if cand.duration_ms is None and isinstance(interval, (int, float)) and interval > 0:
                cand.duration_ms = int(interval) * 1000
            if not cand.album:
                album_obj = detail.get("album")
                album_name = (
                    album_obj.get("name")
                    if isinstance(album_obj, dict)
                    else detail.get("albumname")
                )
                cleaned_album = _clean_qq_text(str(album_name or ""))
                if cleaned_album:
                    cand.album = cleaned_album
            singer_list = detail.get("singer")
            if isinstance(singer_list, list):
                structured_artist = ", ".join(
                    cleaned
                    for s in singer_list
                    if isinstance(s, dict) and (cleaned := _clean_qq_text(str(s.get("name") or "")))
                )
                if structured_artist:
                    cand.artist = structured_artist
            raw_sid = detail.get("id") if detail.get("id") is not None else detail.get("songid")
            try:
                pos_sid = int(raw_sid or 0)
            except (TypeError, ValueError):
                pos_sid = 0
            if cand.candidate_id.endswith(":0") and pos_sid > 0:
                cand.candidate_id = f"{mid_part}:{pos_sid}"

    async def _search_smartbox(
        self,
        client: Any,
        query: str,
        *,
        artist: str = "",
        limit: int = 8,
    ) -> list[LyricCandidate]:
        variants = _smartbox_query_variants(query, artist=artist)
        candidates: list[LyricCandidate] = []
        for q_try in variants:
            try:
                resp = await asyncio.wait_for(
                    client.get(
                        "https://c.y.qq.com/splcloud/fcgi-bin/smartbox_new.fcg",
                        params={"is_xml": 0, "format": "json", "key": q_try},
                        headers=_HEADERS,
                    ),
                    timeout=_SEARCH_SMARTBOX_TIMEOUT,
                )
            except Exception as exc:
                logger.debug("QQ smartbox search failed for %r: %r", q_try, exc)
                continue
            if resp.status_code != 200:
                continue
            data = _parse_json_or_jsonp(resp)
            if data.get("code") not in (None, 0):
                continue
            items = data.get("data", {}).get("song", {}).get("itemlist", []) or []
            candidates = self._collect_candidates(items, limit)
            if candidates:
                break

        if candidates:
            await self._enrich_candidates_metadata(client, candidates)
        return candidates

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

        now = time.monotonic()
        in_cooldown = now < self._search_cgi_cooldown_until
        mobile_rate_limited = False
        desktop_rate_limited = False

        if not in_cooldown:
            try:
                mobile_cands, mobile_rate_limited = await self._search_mobile(client, query, limit)
                if mobile_cands:
                    return mobile_cands
            except Exception as exc:
                logger.debug("QQ mobile search exception for %r: %r", query, exc)

            try:
                desktop_cands, desktop_rate_limited = await self._search_desktop(client, query, limit)
                if desktop_cands:
                    return desktop_cands
            except Exception as exc:
                logger.debug("QQ desktop search exception for %r: %r", query, exc)

            if mobile_rate_limited or desktop_rate_limited:
                self._search_cgi_cooldown_until = time.monotonic() + _SEARCH_CGI_COOLDOWN_SEC
                logger.warning(
                    "QQ SearchCgiService returned 2001; entering %.0fs cooldown and using smartbox fallback",
                    _SEARCH_CGI_COOLDOWN_SEC,
                )

        return await self._search_smartbox(client, query, artist=artist, limit=limit)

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
        resp = await asyncio.wait_for(
            client.post(
                "https://c.y.qq.com/qqmusic/fcgi-bin/lyric_download.fcg",
                data={
                    "version": "15",
                    "miniversion": "82",
                    "lrctype": "4",
                    "musicid": str(song_id),
                },
                headers=_LYRIC_DOWNLOAD_HEADERS,
            ),
            timeout=_FETCH_DOWNLOAD_TIMEOUT,
        )
        if resp.status_code != 200:
            return None
        xml_text = _response_utf8_text(resp)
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
        resp = await asyncio.wait_for(
            client.post(
                "https://u.y.qq.com/cgi-bin/musicu.fcg",
                json=payload,
                headers=_HEADERS,
            ),
            timeout=_FETCH_PLAY_INFO_TIMEOUT,
        )
        if resp.status_code != 200:
            return None
        data = _parse_json_or_jsonp(resp)
        body = data.get("req_1", {}).get("data", {})
        if not isinstance(body, dict):
            return None
        return self._try_parse_qq_bundle(
            str(body.get("lyric") or ""),
            str(body.get("trans") or ""),
            str(body.get("roma") or ""),
        )

    async def _fetch_query_lyric_new(self, client: Any, song_mid: str) -> ProviderLyricsResult | None:
        if not song_mid:
            return None
        resp = await asyncio.wait_for(
            client.get(
                "https://c.y.qq.com/lyric/fcgi-bin/fcg_query_lyric_new.fcg",
                params={"songmid": song_mid, "format": "json", "nobase64": 0},
                headers=_HEADERS,
            ),
            timeout=_FETCH_QUERY_NEW_TIMEOUT,
        )
        if resp.status_code != 200:
            return None
        data = _parse_json_or_jsonp(resp)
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

        fallback_result: ProviderLyricsResult | None = None

        try:
            dl_res = await self._fetch_lyric_download(client, song_id)
            if dl_res is not None:
                if dl_res.parsed.is_syllable:
                    return dl_res
                fallback_result = dl_res
        except Exception as exc:
            logger.debug("QQ lyric_download fetch failed for %s: %r", raw_id, exc)

        try:
            play_res = await self._fetch_play_lyric_info(client, song_mid, song_id)
            if play_res is not None:
                if play_res.parsed.is_syllable or fallback_result is None:
                    return play_res
        except Exception as exc:
            logger.debug("QQ GetPlayLyricInfo fetch failed for %s: %r", raw_id, exc)

        if fallback_result is not None:
            return fallback_result

        try:
            query_res = await self._fetch_query_lyric_new(client, song_mid)
            if query_res is not None:
                return query_res
        except Exception as exc:
            logger.debug("QQ fcg_query_lyric_new fetch failed for %s: %r", raw_id, exc)

        logger.warning("QQ Music failed all lyric fetch tiers for candidate %s", raw_id)
        return None
