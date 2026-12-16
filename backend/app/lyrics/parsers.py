# Notice of Reference (Apache License 2.0):
# Multi-format syllable lyrics parsing rules in this module (QRC XML/word timings,
# KRC `<rel_start,dur,0>` tokens and `[language:]` JSON tracks, YRC `(start,dur,0)`,
# Apple Music TTML extensions, and Lyricify Syllable `[flags]` alignment conventions)
# reference WXRIW/Lyricify-Lyrics-Helper:
#   - Copyright 2023 XY Wang, WXRIW
#   - Source: https://github.com/WXRIW/Lyricify-Lyrics-Helper (Apache-2.0)
#   - License copy: LICENSES/Apache-2.0.txt
#   - Implemented in pure Python for this project's unified `ParsedLyrics` model.

from __future__ import annotations

import base64
import html
import json
import re
import xml.etree.ElementTree as ET
from typing import Any

from .decrypters import decrypt_krc, decrypt_qrc
from .models import (
    Alignment,
    BgVocalLine,
    LyricLine,
    LyricsParseError,
    ParsedLyrics,
    Syllable,
    normalize_lyrics,
)

_LRC_TIME_RE = re.compile(r"\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]")
_LRC_OFFSET_RE = re.compile(r"^\[offset:\s*([+-]?\d+)\s*\]$", re.IGNORECASE)
_LRC_ENHANCED_WORD_RE = re.compile(r"<(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?>([^<]*)")

_YRC_LINE_RE = re.compile(r"^\[(\d+),(\d+)\](.*)$")
_YRC_WORD_RE = re.compile(r"\((\d+),(\d+),\d+\)([^(]*)")

_QRC_ATTR_RE = re.compile(r'LyricContent="([^"]*)"', re.DOTALL)
_QRC_WORD_RE = re.compile(r"(.*?)\((\d+),(\d+)(?:,\d+)?\)")

_KRC_WORD_RE = re.compile(r"<(\d+),(\d+),\d+>([^<]*)")
_KRC_LANG_RE = re.compile(r"^\[language:([A-Za-z0-9+/=]+)\]$", re.IGNORECASE)

_LS_LINE_RE = re.compile(r"^\[(\d+)\](.*)$")
_LS_WORD_RE = re.compile(r"(.*?)\((\d+),(\d+)\)")

_META_TAG_RE = re.compile(r"^\[[a-zA-Z]{1,16}:[^\]]*\]$")


def _ms_from_lrc_parts(minutes: str, seconds: str, frac: str | None) -> int:
    m = int(minutes)
    s = int(seconds)
    ms = 0
    if frac:
        if len(frac) == 1:
            ms = int(frac) * 100
        elif len(frac) == 2:
            ms = int(frac) * 10
        else:
            ms = int(frac[:3])
    return max(0, (m * 60 + s) * 1000 + ms)


def _parse_simple_lrc_map(lrc_text: str) -> list[tuple[int, str]]:
    entries: list[tuple[int, str]] = []
    if not lrc_text:
        return entries
    offset_ms = 0
    for raw_line in lrc_text.splitlines():
        line = raw_line.strip()
        if not line:
            continue
        off_match = _LRC_OFFSET_RE.match(line)
        if off_match:
            offset_ms = int(off_match.group(1))
            continue
        matches = list(_LRC_TIME_RE.finditer(line))
        if not matches:
            continue
        text = _LRC_TIME_RE.sub("", line).strip()
        if not text or text == "//":
            continue
        for m in matches:
            ts = max(0, _ms_from_lrc_parts(m.group(1), m.group(2), m.group(3)) + offset_ms)
            entries.append((ts, text))
    entries.sort(key=lambda item: item[0])
    return entries


_AUX_WORD_TIMING_RE = re.compile(r"\(\d+,\d+(?:,\d+)?\)")


def _parse_aux_entries(aux_text: str) -> list[tuple[int, str]]:
    """Parse translation/romaji auxiliary tracks from LRC timestamps or QRC/YRC XML/text."""
    if not aux_text or not aux_text.strip():
        return []
    content = _extract_qrc_content(aux_text)
    entries = _parse_simple_lrc_map(content)
    if entries:
        return entries

    qrc_entries: list[tuple[int, str]] = []
    for raw_line in content.splitlines():
        line = raw_line.strip()
        if not line:
            continue
        lm = _YRC_LINE_RE.match(line)
        if not lm:
            continue
        ts = int(lm.group(1))
        text = _AUX_WORD_TIMING_RE.sub("", lm.group(3)).strip()
        if not text or text == "//":
            continue
        qrc_entries.append((ts, text))
    qrc_entries.sort(key=lambda item: item[0])
    return qrc_entries


def _attach_aux_lrc(lines: list[LyricLine], aux_entries: list[tuple[int, str]], field: str) -> None:
    if not lines or not aux_entries:
        return
    used: set[int] = set()
    for line in lines:
        if line.start_ms is None:
            continue
        best_idx = -1
        best_diff = 351
        for idx, (ts, text) in enumerate(aux_entries):
            if idx in used or not text:
                continue
            diff = abs(ts - line.start_ms)
            if diff < best_diff:
                best_diff = diff
                best_idx = idx
        if best_idx >= 0:
            used.add(best_idx)
            setattr(line, field, aux_entries[best_idx][1])


def parse_lrc(lrc_text: str, trans_lrc: str = "", roma_lrc: str = "") -> ParsedLyrics:
    """Parse standard or enhanced (<mm:ss.xx>) LRC lyrics with optional translation/romaji."""
    if not isinstance(lrc_text, str) or not lrc_text.strip():
        raise LyricsParseError("LRC 歌词内容为空")

    offset_ms = 0
    grouped: dict[int, list[tuple[str, list[Syllable]]]] = {}
    any_enhanced = False

    for raw_line in lrc_text.splitlines():
        line = raw_line.strip()
        if not line:
            continue
        off_match = _LRC_OFFSET_RE.match(line)
        if off_match:
            offset_ms = int(off_match.group(1))
            continue
        matches = list(_LRC_TIME_RE.finditer(line))
        if not matches:
            continue

        body = _LRC_TIME_RE.sub("", line).strip()
        if not body:
            continue

        enh_matches = list(_LRC_ENHANCED_WORD_RE.finditer(body))
        for m in matches:
            line_start = max(0, _ms_from_lrc_parts(m.group(1), m.group(2), m.group(3)) + offset_ms)
            if enh_matches:
                any_enhanced = True
                syls: list[Syllable] = []
                text_parts: list[str] = []
                for idx, em in enumerate(enh_matches):
                    w_start = max(0, _ms_from_lrc_parts(em.group(1), em.group(2), em.group(3)) + offset_ms)
                    word = em.group(4)
                    if idx + 1 < len(enh_matches):
                        nxt = enh_matches[idx + 1]
                        w_end = max(w_start, _ms_from_lrc_parts(nxt.group(1), nxt.group(2), nxt.group(3)) + offset_ms)
                    else:
                        w_end = w_start + 500
                    if word:
                        syls.append(Syllable(text=word, start_ms=w_start, end_ms=w_end))
                        text_parts.append(word)
                grouped.setdefault(line_start, []).append(("".join(text_parts), syls))
            else:
                grouped.setdefault(line_start, []).append((body, []))

    if not grouped:
        raise LyricsParseError("未在 LRC 中找到有效的时间轴歌词")

    lines: list[LyricLine] = []
    for ts in sorted(grouped.keys()):
        items = grouped[ts]
        main_text, main_syls = items[0]
        trans = items[1][0] if len(items) > 1 else ""
        lines.append(
            LyricLine(
                start_ms=ts,
                end_ms=None,
                text=main_text,
                syllables=main_syls,
                translation=trans,
            )
        )

    if trans_lrc:
        _attach_aux_lrc(lines, _parse_aux_entries(trans_lrc), "translation")
    if roma_lrc:
        _attach_aux_lrc(lines, _parse_aux_entries(roma_lrc), "romaji")

    return normalize_lyrics(
        ParsedLyrics(
            format="lrc",
            is_synced=True,
            is_syllable=any_enhanced,
            lines=lines,
        )
    )


def parse_yrc(yrc_text: str, tlyric_text: str = "", romalrc_text: str = "") -> ParsedLyrics:
    """Parse NetEase YRC syllable lyrics with optional translation and romaji LRC."""
    if not isinstance(yrc_text, str) or not yrc_text.strip():
        raise LyricsParseError("YRC 歌词内容为空")

    lines: list[LyricLine] = []
    for raw_line in yrc_text.splitlines():
        line = raw_line.strip()
        if not line or line.startswith("{"):
            continue
        line_match = _YRC_LINE_RE.match(line)
        if not line_match:
            continue
        line_start = int(line_match.group(1))
        line_dur = int(line_match.group(2))
        body = line_match.group(3)

        syls: list[Syllable] = []
        for wm in _YRC_WORD_RE.finditer(body):
            w_start = int(wm.group(1))
            w_dur = int(wm.group(2))
            w_text = wm.group(3)
            if w_text:
                syls.append(Syllable(text=w_text, start_ms=w_start, end_ms=w_start + max(0, w_dur)))

        full_text = "".join(s.text for s in syls) if syls else body.strip()
        if not full_text.strip():
            continue
        lines.append(
            LyricLine(
                start_ms=line_start,
                end_ms=line_start + max(0, line_dur),
                text=full_text,
                syllables=syls,
            )
        )

    if not lines:
        raise LyricsParseError("未在 YRC 中解析出有效歌词行")

    if tlyric_text:
        _attach_aux_lrc(lines, _parse_aux_entries(tlyric_text), "translation")
    if romalrc_text:
        _attach_aux_lrc(lines, _parse_aux_entries(romalrc_text), "romaji")

    return normalize_lyrics(
        ParsedLyrics(
            format="yrc",
            is_synced=True,
            is_syllable=any(bool(line.syllables) for line in lines),
            lines=lines,
        )
    )


_QRC_TAG_CONTENT_RE = re.compile(
    r'<Lyric_1\b[^>]*?\bLyricContent="(.*?)"(?=\s*/?>|\s+[A-Za-z_][\w:-]*=")',
    re.DOTALL,
)
_QRC_ANY_CONTENT_RE = re.compile(
    r'\bLyricContent="(.*?)"(?=\s*/?>|\s+[A-Za-z_][\w:-]*=")',
    re.DOTALL,
)


def _extract_qrc_content(qrc_xml_or_text: str) -> str:
    text = qrc_xml_or_text.strip()
    if "<Lyric_1" in text or "LyricContent=" in text:
        # Match regex before ET.fromstring so literal newlines inside LyricContent are preserved.
        for pattern in (_QRC_TAG_CONTENT_RE, _QRC_ANY_CONTENT_RE, _QRC_ATTR_RE):
            match = pattern.search(text)
            if match:
                return html.unescape(match.group(1))
        try:
            root = ET.fromstring(text)
            for elem in root.iter():
                if "LyricContent" in elem.attrib:
                    return elem.attrib["LyricContent"]
        except ET.ParseError:
            pass
    return text


def parse_qrc(qrc_xml_or_text: str, trans_lrc: str = "", roma_lrc: str = "") -> ParsedLyrics:
    """Parse QQ Music QRC XML/text syllable lyrics."""
    if not isinstance(qrc_xml_or_text, str) or not qrc_xml_or_text.strip():
        raise LyricsParseError("QRC 歌词内容为空")

    content = _extract_qrc_content(qrc_xml_or_text)
    lines: list[LyricLine] = []
    offset_ms = 0

    for raw_line in content.splitlines():
        line = raw_line.strip()
        if not line:
            continue
        off_match = _LRC_OFFSET_RE.match(line)
        if off_match:
            offset_ms = int(off_match.group(1))
            continue
        lm = _YRC_LINE_RE.match(line)
        if not lm:
            continue
        line_start = max(0, int(lm.group(1)) + offset_ms)
        line_dur = int(lm.group(2))
        body = lm.group(3)

        syls: list[Syllable] = []
        for wm in _QRC_WORD_RE.finditer(body):
            word = wm.group(1)
            w_start = max(0, int(wm.group(2)) + offset_ms)
            w_dur = int(wm.group(3))
            if word:
                syls.append(Syllable(text=word, start_ms=w_start, end_ms=w_start + max(0, w_dur)))

        full_text = "".join(s.text for s in syls) if syls else body.strip()
        if not full_text.strip():
            continue
        lines.append(
            LyricLine(
                start_ms=line_start,
                end_ms=line_start + max(0, line_dur),
                text=full_text,
                syllables=syls,
            )
        )

    if not lines:
        raise LyricsParseError("未在 QRC 中解析出有效歌词行")

    if trans_lrc:
        _attach_aux_lrc(lines, _parse_aux_entries(trans_lrc), "translation")
    if roma_lrc:
        _attach_aux_lrc(lines, _parse_aux_entries(roma_lrc), "romaji")

    return normalize_lyrics(
        ParsedLyrics(
            format="qrc",
            is_synced=True,
            is_syllable=any(bool(line.syllables) for line in lines),
            lines=lines,
        )
    )


def parse_krc(krc_text: str) -> ParsedLyrics:
    """Parse decrypted Kugou KRC lyrics including embedded [language:] translation/romaji."""
    if not isinstance(krc_text, str) or not krc_text.strip():
        raise LyricsParseError("KRC 歌词内容为空")

    lines: list[LyricLine] = []
    translations: list[str] = []
    romajis: list[str] = []

    for raw_line in krc_text.splitlines():
        line = raw_line.strip()
        if not line:
            continue
        lang_match = _KRC_LANG_RE.match(line)
        if lang_match:
            try:
                decoded = base64.b64decode(lang_match.group(1)).decode("utf-8")
                payload = json.loads(decoded)
                content = payload.get("content") or []
                l_type = payload.get("type")
                rendered = [
                    "".join(str(part) for part in row) if isinstance(row, list) else str(row)
                    for row in content
                ]
                if l_type == 1 and not translations:
                    translations = rendered
                elif l_type == 0 and not romajis:
                    romajis = rendered
            except Exception:
                pass
            continue

        lm = _YRC_LINE_RE.match(line)
        if not lm:
            continue
        line_start = int(lm.group(1))
        line_dur = int(lm.group(2))
        body = lm.group(3)

        syls: list[Syllable] = []
        for wm in _KRC_WORD_RE.finditer(body):
            rel_start = int(wm.group(1))
            w_dur = int(wm.group(2))
            word = wm.group(3)
            if word:
                abs_start = line_start + max(0, rel_start)
                syls.append(Syllable(text=word, start_ms=abs_start, end_ms=abs_start + max(0, w_dur)))

        full_text = "".join(s.text for s in syls) if syls else body.strip()
        if not full_text.strip():
            continue
        lines.append(
            LyricLine(
                start_ms=line_start,
                end_ms=line_start + max(0, line_dur),
                text=full_text,
                syllables=syls,
            )
        )

    if not lines:
        raise LyricsParseError("未在 KRC 中解析出有效歌词行")

    for idx, line in enumerate(lines):
        if idx < len(translations) and translations[idx].strip():
            line.translation = translations[idx].strip()
        if idx < len(romajis) and romajis[idx].strip():
            line.romaji = romajis[idx].strip()

    return normalize_lyrics(
        ParsedLyrics(
            format="krc",
            is_synced=True,
            is_syllable=any(bool(line.syllables) for line in lines),
            lines=lines,
        )
    )


def _parse_ttml_time(raw: str | None) -> int | None:
    if not raw:
        return None
    val = raw.strip()
    if val.endswith("ms"):
        try:
            return max(0, int(round(float(val[:-2]))))
        except ValueError:
            return None
    if val.endswith("s"):
        try:
            return max(0, int(round(float(val[:-1]) * 1000)))
        except ValueError:
            return None
    parts = val.split(":")
    try:
        if len(parts) == 3:
            h, m, s = int(parts[0]), int(parts[1]), float(parts[2])
            return max(0, int(round(((h * 3600) + (m * 60) + s) * 1000)))
        if len(parts) == 2:
            m, s = int(parts[0]), float(parts[1])
            return max(0, int(round(((m * 60) + s) * 1000)))
        if len(parts) == 1:
            return max(0, int(round(float(parts[0]) * 1000)))
    except ValueError:
        return None
    return None


def _local_tag(tag: str) -> str:
    return tag.split("}", 1)[-1] if "}" in tag else tag


def _attr_by_local(elem: ET.Element, name: str) -> str:
    for k, v in elem.attrib.items():
        if _local_tag(k) == name:
            return v
    return ""


def _collect_text(elem: ET.Element) -> str:
    return "".join(elem.itertext())


def parse_ttml(ttml_xml: str) -> ParsedLyrics:
    """Parse Apple Music / AMLL TTML lyrics with syllables, duets, background vocals, and translations."""
    if not isinstance(ttml_xml, str) or not ttml_xml.strip():
        raise LyricsParseError("TTML 歌词内容为空")
    if "<!DOCTYPE" in ttml_xml.upper() or "<!ENTITY" in ttml_xml.upper():
        raise LyricsParseError("TTML 包含不允许的实体声明")

    try:
        root = ET.fromstring(ttml_xml.strip())
    except ET.ParseError as exc:
        raise LyricsParseError(f"TTML XML 格式无效: {exc}") from exc

    agents: list[str] = []
    for elem in root.iter():
        if _local_tag(elem.tag) == "agent":
            agent_id = _attr_by_local(elem, "id")
            if agent_id and agent_id not in agents:
                agents.append(agent_id)

    def resolve_alignment(agent_id: str) -> Alignment:
        if not agent_id:
            return "unspecified"
        if agent_id in agents:
            idx = agents.index(agent_id)
            return "left" if idx == 0 else "right"
        lowered = agent_id.lower()
        if lowered in {"v1", "main"}:
            return "left"
        if lowered.startswith("v") and lowered != "v1":
            return "right"
        return "unspecified"

    lines: list[LyricLine] = []
    for p_elem in root.iter():
        if _local_tag(p_elem.tag) != "p":
            continue
        p_begin = _parse_ttml_time(_attr_by_local(p_elem, "begin"))
        p_end = _parse_ttml_time(_attr_by_local(p_elem, "end"))
        if p_begin is None:
            continue

        alignment = resolve_alignment(_attr_by_local(p_elem, "agent"))
        main_parts: list[str] = []
        if p_elem.text and p_elem.text.strip():
            main_parts.append(p_elem.text)

        syls: list[Syllable] = []
        bg_vocals: list[BgVocalLine] = []
        translations: list[str] = []
        romajis: list[str] = []

        for child in p_elem:
            if _local_tag(child.tag) == "span":
                role = _attr_by_local(child, "role").lower()
                if role == "x-translation":
                    t_txt = _collect_text(child).strip()
                    if t_txt:
                        translations.append(t_txt)
                elif role in {"x-roman", "x-romaji"}:
                    r_txt = _collect_text(child).strip()
                    if r_txt:
                        romajis.append(r_txt)
                elif role == "x-bg":
                    bg_syls: list[Syllable] = []
                    bg_parts: list[str] = []
                    if child.text and child.text.strip():
                        bg_parts.append(child.text)
                    for sub in child:
                        if _local_tag(sub.tag) == "span":
                            sub_role = _attr_by_local(sub, "role").lower()
                            if sub_role in {"x-translation", "x-roman", "x-romaji"}:
                                continue
                            s_text = _collect_text(sub)
                            s_begin = _parse_ttml_time(_attr_by_local(sub, "begin"))
                            s_end = _parse_ttml_time(_attr_by_local(sub, "end"))
                            if s_text:
                                bg_parts.append(s_text)
                                if s_begin is not None:
                                    bg_syls.append(
                                        Syllable(
                                            text=s_text,
                                            start_ms=s_begin,
                                            end_ms=s_end if s_end is not None else s_begin,
                                        )
                                    )
                        if sub.tail:
                            bg_parts.append(sub.tail)
                    bg_begin = _parse_ttml_time(_attr_by_local(child, "begin"))
                    if bg_begin is None and bg_syls:
                        bg_begin = bg_syls[0].start_ms
                    bg_end = _parse_ttml_time(_attr_by_local(child, "end"))
                    if bg_end is None and bg_syls:
                        bg_end = bg_syls[-1].end_ms
                    bg_text = "".join(bg_parts).strip()
                    if bg_text and bg_begin is not None:
                        bg_vocals.append(
                            BgVocalLine(
                                start_ms=bg_begin,
                                end_ms=bg_end if bg_end is not None else bg_begin,
                                text=bg_text,
                                syllables=bg_syls,
                            )
                        )
                else:
                    s_text = _collect_text(child)
                    s_begin = _parse_ttml_time(_attr_by_local(child, "begin"))
                    s_end = _parse_ttml_time(_attr_by_local(child, "end"))
                    if s_text:
                        main_parts.append(s_text)
                        if s_begin is not None:
                            syls.append(
                                Syllable(
                                    text=s_text,
                                    start_ms=s_begin,
                                    end_ms=s_end if s_end is not None else s_begin,
                                )
                            )
            if child.tail:
                # Collapse XML pretty-print newlines + indentation into a single space when adjacent to syllable spans
                tail = re.sub(r"[ \t]*[\r\n]+\s*", " ", child.tail)
                if tail and (tail != " " or (syls and _attr_by_local(child, "role") == "")):
                    if tail == " ":
                        last = syls[-1]
                        if not last.text.endswith(" "):
                            syls[-1] = Syllable(text=last.text + " ", start_ms=last.start_ms, end_ms=last.end_ms)
                            main_parts.append(" ")
                    else:
                        main_parts.append(tail)

        full_text = "".join(main_parts).strip()
        if syls and syls[-1].text.endswith(" ") and not full_text.endswith(" "):
            syls[-1] = Syllable(text=syls[-1].text.rstrip(), start_ms=syls[-1].start_ms, end_ms=syls[-1].end_ms)
        if not full_text and not bg_vocals:
            continue

        lines.append(
            LyricLine(
                start_ms=p_begin,
                end_ms=p_end,
                text=full_text,
                alignment=alignment,
                syllables=syls,
                translation=" ".join(translations),
                romaji=" ".join(romajis),
                bg_vocals=bg_vocals,
            )
        )

    if not lines:
        raise LyricsParseError("TTML 中未找到有效的 <p> 歌词行")

    return normalize_lyrics(
        ParsedLyrics(
            format="ttml",
            is_synced=True,
            is_syllable=any(bool(line.syllables) for line in lines),
            lines=lines,
        )
    )


def parse_lyricify_syllable(text: str) -> ParsedLyrics:
    """Parse Lyricify Syllable format ([flags]word(start,dur))."""
    if not isinstance(text, str) or not text.strip():
        raise LyricsParseError("Lyricify Syllable 歌词内容为空")

    lines: list[LyricLine] = []
    for raw_line in text.splitlines():
        line = raw_line.strip()
        if not line:
            continue
        lm = _LS_LINE_RE.match(line)
        if not lm:
            continue
        flags = int(lm.group(1))
        body = lm.group(2)

        # Lyricify Syllable alignment flags: 6/7/8 = right, 3/4/5 = left
        alignment: Alignment = "unspecified"
        if flags in {3, 4, 5}:
            alignment = "left"
        elif flags in {6, 7, 8}:
            alignment = "right"

        syls: list[Syllable] = []
        for wm in _LS_WORD_RE.finditer(body):
            word = wm.group(1)
            w_start = int(wm.group(2))
            w_dur = int(wm.group(3))
            if word:
                syls.append(Syllable(text=word, start_ms=w_start, end_ms=w_start + max(0, w_dur)))

        if not syls:
            continue
        lines.append(
            LyricLine(
                start_ms=syls[0].start_ms,
                end_ms=syls[-1].end_ms,
                text="".join(s.text for s in syls),
                alignment=alignment,
                syllables=syls,
            )
        )

    if not lines:
        raise LyricsParseError("未在 Lyricify Syllable 中解析出有效歌词行")

    return normalize_lyrics(
        ParsedLyrics(
            format="lyricify",
            is_synced=True,
            is_syllable=True,
            lines=lines,
        )
    )


def parse_plain_text(text: str) -> ParsedLyrics:
    """Parse timestamp-less plain text lyrics for static display."""
    if not isinstance(text, str) or not text.strip():
        raise LyricsParseError("歌词文本为空")
    lines = [
        LyricLine(start_ms=None, end_ms=None, text=ln.strip())
        for ln in text.splitlines()
        if ln.strip()
    ]
    if not lines:
        raise LyricsParseError("歌词文本为空")
    return normalize_lyrics(
        ParsedLyrics(
            format="plain",
            is_synced=False,
            is_syllable=False,
            lines=lines,
        )
    )


def _decode_bytes_to_text(raw: bytes) -> str:
    for enc in ("utf-8-sig", "utf-8", "gb18030"):
        try:
            return raw.decode(enc)
        except UnicodeDecodeError:
            continue
    raise LyricsParseError("无法识别歌词文件编码，请使用 UTF-8 编码文件")


def auto_parse_lyrics(
    raw: bytes | str,
    *,
    format_hint: str = "auto",
    filename: str = "",
) -> ParsedLyrics:
    """Sniff and parse encrypted (.krc/.qrc) or text-based lyrics into a unified ParsedLyrics."""
    ext = filename.rsplit(".", 1)[-1].lower() if "." in filename else ""
    hint = (format_hint or "auto").lower()

    if isinstance(raw, (bytes, bytearray)):
        raw_bytes = bytes(raw)
        if not raw_bytes:
            raise LyricsParseError("上传的歌词文件为空")
        if raw_bytes[:4] == b"krc1" or hint == "krc" or ext == "krc":
            if raw_bytes[:4] == b"krc1":
                return parse_krc(decrypt_krc(raw_bytes))
            text = _decode_bytes_to_text(raw_bytes)
            return parse_krc(text)
        if hint == "qrc" or ext == "qrc":
            return parse_qrc(decrypt_qrc(raw_bytes))
        text = _decode_bytes_to_text(raw_bytes)
    else:
        text = str(raw).lstrip("\ufeff")

    if not text.strip():
        raise LyricsParseError("歌词内容为空")

    if hint == "ttml" or ext == "ttml":
        return parse_ttml(text)
    if hint == "yrc":
        return parse_yrc(text)
    if hint == "qrc":
        return parse_qrc(decrypt_qrc(text))
    if hint == "krc":
        return parse_krc(text)
    if hint == "lyricify":
        return parse_lyricify_syllable(text)
    if hint == "lrc":
        return parse_lrc(text)
    if hint == "plain":
        return parse_plain_text(text)

    # Auto detection
    stripped = text.lstrip()
    if stripped.startswith("<") and ("<tt" in stripped[:300] or "ttml" in stripped[:400]):
        return parse_ttml(text)
    if "<QrcInfos" in stripped[:300] or "LyricContent=" in stripped[:400]:
        return parse_qrc(text)
    if re.fullmatch(r"[0-9a-fA-F\s]{32,}", stripped):
        return parse_qrc(decrypt_qrc(stripped))
    if re.search(r"^\[\d+,\d+\]\(\d+,\d+,\d+\)", text, re.MULTILINE):
        return parse_yrc(text)
    if re.search(r"^\[\d+,\d+\]<\d+,\d+,\d+>", text, re.MULTILINE):
        return parse_krc(text)
    if re.search(r"^\[\d+,\d+\].*?\(\d+,\d+\)", text, re.MULTILINE):
        return parse_qrc(text)
    if re.search(r"^\[\d+\]\S.*?\(\d+,\d+\)", text, re.MULTILINE):
        return parse_lyricify_syllable(text)
    if _LRC_TIME_RE.search(text):
        return parse_lrc(text)

    return parse_plain_text(text)
