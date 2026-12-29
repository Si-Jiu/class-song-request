from __future__ import annotations

import asyncio
import base64
import json
import tempfile
import unittest
import zlib
from pathlib import Path
from unittest import mock

from app.database import Database

from app.lyrics.cleaner import clean_song_query, extract_direct_track
from app.lyrics.decrypters import (
    KRC_XOR_KEY,
    QRC_KEY,
    decrypt_krc,
    decrypt_qrc,
    qmc1_xor,
    qq_triple_des_crypt,
)
from app.lyrics.matcher import score_candidate
from app.lyrics.models import (
    BgVocalLine,
    LyricLine,
    LyricsParseError,
    ParsedLyrics,
    Syllable,
    empty_lyrics_document,
    normalize_lyrics,
    to_lyrics_document,
)
from app.lyrics.parsers import (
    auto_parse_lyrics,
    parse_krc,
    parse_lrc,
    parse_lyricify_syllable,
    parse_plain_text,
    parse_qrc,
    parse_ttml,
    parse_yrc,
)
from app.lyrics.providers.base import LyricCandidate, ProviderLyricsResult
from app.lyrics.providers.kugou import KugouProvider
from app.lyrics.providers.netease import NeteaseProvider
from app.lyrics.providers.qqmusic import QQMusicProvider
from app.lyrics.service import LyricsService
from app.lyrics import service as lyrics_service_module


class CleanerTests(unittest.TestCase):
    def test_cleans_bilibili_and_youtube_noise_and_splits_artist_title(self) -> None:
        q1 = clean_song_query("【Hi-Res无损】周杰伦 - 晴天 (Official MV) [4K60fps]")
        self.assertEqual(q1.artist, "周杰伦")
        self.assertEqual(q1.title, "晴天")
        self.assertEqual(q1.raw_query, "周杰伦 晴天")

        q2 = clean_song_query(
            "Never Gonna Give You Up (Official 4K Video) feat. Someone",
            artist="Rick Astley - Topic",
        )
        self.assertEqual(q2.title, "Never Gonna Give You Up")
        self.assertEqual(q2.artist, "Rick Astley")

    def test_extracts_direct_track_ids_from_netease_and_qq_urls(self) -> None:
        self.assertEqual(
            extract_direct_track("https://music.163.com/#/song?id=186016"),
            ("netease", "186016"),
        )
        self.assertEqual(
            extract_direct_track("https://music.163.com/song?id=28949444&uct=1"),
            ("netease", "28949444"),
        )
        self.assertEqual(
            extract_direct_track("https://y.qq.com/n/ryqq/songDetail/0039MnYb0qxYhV"),
            ("qq", "0039MnYb0qxYhV"),
        )
        self.assertEqual(
            extract_direct_track("https://www.bilibili.com/video/BV1xx411c7mD"),
            (None, None),
        )


class MatcherTests(unittest.TestCase):
    def test_prefers_syllable_and_matching_duration_and_artist(self) -> None:
        syllable_score = score_candidate(
            query_title="晴天",
            query_artist="周杰伦",
            query_duration_ms=269000,
            cand_title="晴天",
            cand_artist="周杰伦",
            cand_duration_ms=269500,
            has_syllable_hint=True,
            provider="qq",
        )
        plain_score = score_candidate(
            query_title="晴天",
            query_artist="周杰伦",
            query_duration_ms=269000,
            cand_title="晴天",
            cand_artist="周杰伦",
            cand_duration_ms=269500,
            has_syllable_hint=False,
            provider="lrclib",
        )
        wrong_duration = score_candidate(
            query_title="晴天",
            query_artist="周杰伦",
            query_duration_ms=269000,
            cand_title="晴天 (Live)",
            cand_artist="周杰伦",
            cand_duration_ms=340000,
            has_syllable_hint=True,
            provider="qq",
        )
        self.assertGreater(syllable_score, plain_score)
        self.assertGreater(plain_score, wrong_duration)
        self.assertGreaterEqual(syllable_score, 90.0)


class ModelsAndNormalizationTests(unittest.TestCase):
    def test_normalize_handles_zero_duration_missing_end_and_overlapping_duet(self) -> None:
        parsed = ParsedLyrics(
            format="ttml",
            is_synced=True,
            is_syllable=True,
            lines=[
                LyricLine(
                    start_ms=5000,
                    end_ms=None,
                    text="合唱右边",
                    alignment="right",
                    syllables=[Syllable("合", 5000, 4900), Syllable("唱", 5200, 5200)],
                ),
                LyricLine(
                    start_ms=4800,
                    end_ms=7000,
                    text="主唱左边",
                    alignment="left",
                    syllables=[Syllable("主", 4800, 5200)],
                    bg_vocals=[
                        BgVocalLine(
                            start_ms=6000,
                            end_ms=5900,
                            text="(Ooh)",
                            syllables=[Syllable("(Ooh)", 6000, 5900)],
                        )
                    ],
                ),
            ],
        )

        norm = normalize_lyrics(parsed, duration_ms=10000)
        self.assertEqual(len(norm.lines), 2)
        self.assertEqual(norm.lines[0].text, "主唱左边")
        self.assertEqual(norm.lines[1].text, "合唱右边")
        # Zero-length / inverted syllables clamped safely
        self.assertEqual(norm.lines[1].syllables[0].end_ms, 5000)
        self.assertEqual(norm.lines[1].syllables[1].end_ms, 5200)
        # Missing end_ms inferred from last syllable end
        self.assertEqual(norm.lines[1].end_ms, 5200)
        # Bg vocal clamped safely
        self.assertEqual(norm.lines[0].bg_vocals[0].end_ms, 6000)

        # Standard LRC line without end_ms infers from next line or duration
        lrc_norm = normalize_lyrics(
            ParsedLyrics(
                format="lrc",
                is_synced=True,
                is_syllable=False,
                lines=[
                    LyricLine(start_ms=1000, end_ms=None, text="第一行"),
                    LyricLine(start_ms=5000, end_ms=None, text="最后一行"),
                ],
            ),
            duration_ms=10000,
        )
        self.assertEqual(lrc_norm.lines[0].end_ms, 5000)
        self.assertEqual(lrc_norm.lines[1].end_ms, 10000)

        doc = to_lyrics_document(
            song_id=12,
            status="found",
            source="qq",
            parsed=norm,
            matched_title="测试",
            matched_artist="歌手",
            matched_duration_ms=10000,
            offset_ms=150,
            updated_at="2026-12-13T00:00:00+00:00",
        )
        self.assertEqual(doc["song_id"], 12)
        self.assertEqual(doc["offset_ms"], 150)
        self.assertTrue(doc["is_syllable"])
        self.assertEqual(len(doc["lines"]), 2)

    def test_detects_instrumental_and_builds_empty_document(self) -> None:
        inst = normalize_lyrics(
            ParsedLyrics(
                format="lrc",
                is_synced=True,
                is_syllable=False,
                lines=[LyricLine(start_ms=0, end_ms=5000, text="纯音乐，请欣赏")],
            )
        )
        self.assertTrue(inst.instrumental)
        empty = empty_lyrics_document(99)
        self.assertEqual(empty["status"], "none")
        self.assertEqual(empty["lines"], [])
        self.assertFalse(empty["is_synced"])


class DecryptersAndParsersTests(unittest.TestCase):
    def test_krc_roundtrip_and_invalid_payloads(self) -> None:
        raw_krc = "[0,1000]<0,500,0>你<500,500,0>好\n"
        compressed = zlib.compress(raw_krc.encode("utf-8"))
        encrypted = b"krc1" + bytes(compressed[i] ^ KRC_XOR_KEY[i % len(KRC_XOR_KEY)] for i in range(len(compressed)))
        self.assertEqual(decrypt_krc(encrypted), raw_krc)

        with self.assertRaises(LyricsParseError):
            decrypt_krc(b"bad1xxxx")
        with self.assertRaises(LyricsParseError):
            decrypt_krc(b"krc1\x00\x01\x02")

    def test_qrc_custom_3des_and_qmc1_roundtrip_and_invalid(self) -> None:
        self.assertEqual(QRC_KEY, b"!@#)(*$%123ZXC!@!@#)(NHL")
        known_cipher = qq_triple_des_crypt(b"12345678", QRC_KEY, encrypt=True)
        self.assertEqual(known_cipher.hex(), "015ea69c23303cee")
        self.assertEqual(qq_triple_des_crypt(known_cipher, QRC_KEY, encrypt=False), b"12345678")

        xml_qrc = '<?xml version="1.0" encoding="utf-8"?><QrcInfos><LyricInfo><Lyric_1 LyricType="1" LyricContent="[1000,1000]故(1000,500)事(1500,500)"/></LyricInfo></QrcInfos>'
        compressed = zlib.compress(xml_qrc.encode("utf-8"))
        pad_len = (8 - (len(compressed) % 8)) % 8
        padded = compressed + bytes([pad_len] * pad_len if pad_len else [])
        encrypted = qq_triple_des_crypt(padded, QRC_KEY, encrypt=True)
        self.assertEqual(decrypt_qrc(encrypted.hex()), xml_qrc)

        # Local .qrc wrapped with 11-byte header + QMC1 xor
        qmc_wrapped = qmc1_xor(b"QRC_HEADER_" + encrypted)
        self.assertEqual(decrypt_qrc(qmc_wrapped), xml_qrc)

        with self.assertRaises(LyricsParseError):
            decrypt_qrc(b"\xff\x00\xab\xcd\xef\x12\x34\x56")

    def test_parse_yrc_with_translation_and_romaji(self) -> None:
        yrc = '\n'.join([
            '{"t":0,"c":[{"tx":"作词: 方文山"}]}',
            "[1000,2000](1000,500,0)Hello (1500,500,0)World",
            "[4000,1500](4000,700,0)Test",
        ])
        tlyric = "[00:01.00]你好世界\n[00:04.00]测试"
        romalrc = "[00:01.00]he lo wo rld"
        parsed = parse_yrc(yrc, tlyric_text=tlyric, romalrc_text=romalrc)
        self.assertTrue(parsed.is_synced)
        self.assertTrue(parsed.is_syllable)
        self.assertEqual(len(parsed.lines), 2)
        self.assertEqual(parsed.lines[0].text, "Hello World")
        self.assertEqual(len(parsed.lines[0].syllables), 2)
        self.assertEqual(parsed.lines[0].syllables[0].start_ms, 1000)
        self.assertEqual(parsed.lines[0].syllables[0].end_ms, 1500)
        self.assertEqual(parsed.lines[0].translation, "你好世界")
        self.assertEqual(parsed.lines[0].romaji, "he lo wo rld")

    def test_parse_qrc_xml_and_translation(self) -> None:
        qrc_xml = '<QrcInfos><LyricInfo><Lyric_1 LyricType="1" LyricContent="[2000,1800]故(2000,600)事(2600,1200)&amp;花(3800,200)"/></LyricInfo></QrcInfos>'
        trans = "[00:02.00]Story & Flower"
        parsed = parse_qrc(qrc_xml, trans_lrc=trans)
        self.assertTrue(parsed.is_syllable)
        self.assertEqual(parsed.lines[0].text, "故事&花")
        self.assertEqual(len(parsed.lines[0].syllables), 3)
        self.assertEqual(parsed.lines[0].translation, "Story & Flower")

    def test_parse_qrc_handles_unescaped_quotes_and_offset_tag(self) -> None:
        malformed_qrc_xml = (
            '<QrcInfos><LyricInfo>'
            '<Lyric_1 LyricType="1" LyricContent="[offset:500]\n'
            '[1000,1500]Say "(1000,500)Hi"(1500,500)"/>'
            '</LyricInfo></QrcInfos>'
        )
        parsed = parse_qrc(malformed_qrc_xml)
        self.assertTrue(parsed.is_syllable)
        self.assertEqual(parsed.lines[0].start_ms, 1500)
        self.assertEqual(parsed.lines[0].end_ms, 3000)
        self.assertEqual(parsed.lines[0].text, 'Say "Hi"')
        self.assertEqual(parsed.lines[0].syllables[0].start_ms, 1500)
        self.assertEqual(parsed.lines[0].syllables[1].start_ms, 2000)

    def test_parse_krc_with_embedded_language_json(self) -> None:
        lang_trans = base64.b64encode(json.dumps({"content": [["译文一"]], "type": 1, "language": 0}).encode("utf-8")).decode("ascii")
        lang_roma = base64.b64encode(json.dumps({"content": [["ni ", "hao"]], "type": 0, "language": 0}).encode("utf-8")).decode("ascii")
        krc_txt = f"[id:$00000000]\n[language:{lang_trans}]\n[language:{lang_roma}]\n[1000,2000]<0,400,0>你<400,600,0>好\n"
        parsed = parse_krc(krc_txt)
        self.assertTrue(parsed.is_syllable)
        self.assertEqual(parsed.lines[0].syllables[0].start_ms, 1000)
        self.assertEqual(parsed.lines[0].syllables[1].start_ms, 1400)
        self.assertEqual(parsed.lines[0].syllables[1].end_ms, 2000)
        self.assertEqual(parsed.lines[0].translation, "译文一")
        self.assertEqual(parsed.lines[0].romaji, "ni hao")

    def test_parse_ttml_duet_bg_translation_and_malformed_xml(self) -> None:
        ttml = """<?xml version="1.0" encoding="utf-8"?>
        <tt xmlns="http://www.w3.org/ns/ttml"
            xmlns:ttm="http://www.w3.org/ns/ttml#metadata"
            xmlns:itunes="http://music.apple.com/lyric-ttml-internal">
          <head>
            <metadata>
              <ttm:agent type="person" xml:id="v1"/>
              <ttm:agent type="person" xml:id="v2"/>
            </metadata>
          </head>
          <body>
            <div>
              <p begin="00:10.000" end="00:13.000" ttm:agent="v1">
                <span begin="00:10.000" end="00:10.800">Hello</span>
                <span begin="00:11.000" end="00:12.000">world</span>
                <span ttm:role="x-bg"><span begin="00:12.100" end="00:12.900">(ooh)</span></span>
                <span ttm:role="x-translation">你好世界</span>
                <span ttm:role="x-roman">he lo</span>
              </p>
              <p begin="00:12.500" end="00:15.000" ttm:agent="v2">
                <span begin="00:12.500" end="00:14.000">Right side</span>
              </p>
            </div>
          </body>
        </tt>"""
        parsed = parse_ttml(ttml)
        self.assertTrue(parsed.is_syllable)
        self.assertEqual(parsed.lines[0].alignment, "left")
        self.assertEqual(parsed.lines[1].alignment, "right")
        self.assertEqual(parsed.lines[0].text, "Hello world")
        self.assertEqual(parsed.lines[0].translation, "你好世界")
        self.assertEqual(parsed.lines[0].romaji, "he lo")
        self.assertEqual(len(parsed.lines[0].bg_vocals), 1)
        self.assertEqual(parsed.lines[0].bg_vocals[0].text, "(ooh)")

        with self.assertRaises(LyricsParseError):
            parse_ttml("<tt><body><p>unclosed")

    def test_parse_lyricify_enhanced_lrc_plain_and_xss_safety(self) -> None:
        ls = parse_lyricify_syllable("[6]你(1000,300)好(1300,400)")
        self.assertTrue(ls.is_syllable)
        self.assertEqual(ls.lines[0].alignment, "right")

        elrc = "[00:01.00]<00:01.00>A<00:01.50>B\n[00:01.00]甲乙"
        parsed_elrc = parse_lrc(elrc)
        self.assertTrue(parsed_elrc.is_syllable)
        self.assertEqual(parsed_elrc.lines[0].text, "AB")
        self.assertEqual(parsed_elrc.lines[0].translation, "甲乙")

        plain = parse_plain_text("第一句\n<img src=x onerror=alert(1)>")
        self.assertFalse(plain.is_synced)
        self.assertEqual(plain.lines[1].text, "<img src=x onerror=alert(1)>")

        auto = auto_parse_lyrics("[00:05.00]普通LRC", format_hint="auto", filename="test.lrc")
        self.assertEqual(auto.format, "lrc")
        self.assertTrue(auto.is_synced)


class _FakeMemDB:
    def __init__(self) -> None:
        self.rows: dict[int, dict] = {}

    def get_song_lyrics(self, song_id: int) -> dict | None:
        row = self.rows.get(song_id)
        return dict(row) if row else None

    def upsert_song_lyrics(self, song_id: int, **fields) -> dict:
        existing = dict(self.rows.get(song_id, {"song_id": song_id}))
        existing.update(fields)
        self.rows[song_id] = existing
        return dict(existing)

    def update_song_lyrics_offset(self, song_id: int, offset_ms: int, updated_at: str) -> dict | None:
        if song_id not in self.rows:
            return None
        self.rows[song_id]["offset_ms"] = offset_ms
        self.rows[song_id]["updated_at"] = updated_at
        return dict(self.rows[song_id])

    def delete_song_lyrics(self, song_id: int) -> bool:
        return self.rows.pop(song_id, None) is not None


class _FakeEvents:
    def __init__(self) -> None:
        self.published: list[tuple[str, dict]] = []

    def publish(self, event_type: str, data: dict) -> None:
        self.published.append((event_type, data))


class _FailingProvider:
    name = "qq"

    async def search(self, client, query: str, *, artist: str = "", duration_ms=None, limit: int = 8):
        raise RuntimeError("upstream timeout")

    async def fetch(self, client, candidate_id: str, extra=None):
        return None


class _LrcProvider:
    name = "lrclib"

    async def search(self, client, query: str, *, artist: str = "", duration_ms=None, limit: int = 8):
        return [
            LyricCandidate(
                provider="lrclib",
                candidate_id="100",
                title="晴天",
                artist="周杰伦",
                duration_ms=269000,
                has_syllable_hint=False,
            )
        ]

    async def fetch(self, client, candidate_id: str, extra=None):
        return ProviderLyricsResult(
            provider="lrclib",
            parsed=parse_lrc("[00:10.00]故事的小黄花"),
            raw_lyrics="[00:10.00]故事的小黄花",
            matched_title="晴天",
            matched_artist="周杰伦",
            matched_duration_ms=269000,
        )


class _KugouSyllableProvider:
    name = "kugou"

    async def search(self, client, query: str, *, artist: str = "", duration_ms=None, limit: int = 8):
        return [
            LyricCandidate(
                provider="kugou",
                candidate_id="9988:secretkey",
                title="晴天",
                artist="周杰伦",
                duration_ms=269000,
                has_syllable_hint=True,
            )
        ]

    async def fetch(self, client, candidate_id: str, extra=None):
        cid, accesskey = candidate_id.split(":", 1)
        if cid == "9988" and accesskey == "secretkey":
            return ProviderLyricsResult(
                provider="kugou",
                parsed=parse_krc("[10000,2000]<0,500,0>故<500,500,0>事"),
                raw_lyrics="[10000,2000]<0,500,0>故<500,500,0>事",
                matched_title="晴天",
                matched_artist="周杰伦",
                matched_duration_ms=269000,
            )
        return None


class LyricsServiceTests(unittest.TestCase):
    def _run(self, coro):
        return asyncio.run(coro)

    def test_search_isolates_failures_and_prefers_syllable_on_auto_match(self) -> None:
        db = _FakeMemDB()
        events = _FakeEvents()
        svc = LyricsService(
            db=db,
            events=events,
            providers=[_FailingProvider(), _LrcProvider(), _KugouSyllableProvider()],
            client_factory=lambda: None,
        )
        song = {
            "id": 7,
            "title": "【Hi-Res】周杰伦 - 晴天 (官方MV)",
            "artist": "",
            "duration": 269,
            "url": "https://www.bilibili.com/video/BV1test",
        }

        search_res = self._run(svc.search_candidates(song))
        self.assertEqual(search_res["query"], "周杰伦 晴天")
        self.assertEqual(len(search_res["candidates"]), 2)
        self.assertEqual(search_res["candidates"][0]["provider"], "kugou")

        # Preview does not write DB
        preview = self._run(svc.preview_candidate(provider="kugou", candidate_id="9988:secretkey"))
        self.assertTrue(preview["is_syllable"])
        self.assertEqual(db.get_song_lyrics(7), None)

        # Auto match saves syllable lyrics and emits SSE
        saved = self._run(svc.auto_match_and_save(song))
        self.assertEqual(saved["source"], "kugou")
        self.assertTrue(saved["is_syllable"])
        self.assertEqual(events.published[-1][0], "song_lyrics_updated")

        # Manual override protection skips auto match when respect_manual_override=True
        raw_krc = "[0,1000]<0,500,0>手<500,500,0>动"
        compressed = zlib.compress(raw_krc.encode("utf-8"))
        encrypted = b"krc1" + bytes(compressed[i] ^ KRC_XOR_KEY[i % len(KRC_XOR_KEY)] for i in range(len(compressed)))
        imported = svc.import_raw_lyrics(
            song,
            raw_base64=base64.b64encode(encrypted).decode("ascii"),
            filename="manual.krc",
            offset_ms=200,
        )
        self.assertEqual(imported["source"], "upload")
        self.assertEqual(imported["offset_ms"], 200)

        kept = self._run(svc.auto_match_and_save(song, respect_manual_override=True))
        self.assertEqual(kept["source"], "upload")

    def test_preview_and_apply_reuse_cached_provider_fetch(self) -> None:
        class CountingLrcProvider(_LrcProvider):
            def __init__(self) -> None:
                self.fetch_calls = 0

            async def fetch(self, client, candidate_id: str, extra=None):
                self.fetch_calls += 1
                return await super().fetch(client, candidate_id, extra)

        provider = CountingLrcProvider()
        svc = LyricsService(
            db=_FakeMemDB(),
            events=_FakeEvents(),
            providers=[provider],
            client_factory=lambda: None,
        )
        song = {"id": 8, "title": "晴天", "artist": "周杰伦", "duration": 269, "url": "https://example.com/x"}
        preview = self._run(
            svc.preview_candidate(provider="lrclib", candidate_id="100", duration_ms=269000)
        )
        self.assertIsNotNone(preview)
        saved = self._run(
            svc.apply_candidate(
                song, provider="lrclib", candidate_id="100", duration_ms=269000
            )
        )
        self.assertIsNotNone(saved)
        self.assertEqual(provider.fetch_calls, 1)

    def test_preview_cache_expires_after_ttl(self) -> None:
        class CountingLrcProvider(_LrcProvider):
            def __init__(self) -> None:
                self.fetch_calls = 0

            async def fetch(self, client, candidate_id: str, extra=None):
                self.fetch_calls += 1
                return await super().fetch(client, candidate_id, extra)

        provider = CountingLrcProvider()
        svc = LyricsService(
            db=_FakeMemDB(),
            events=_FakeEvents(),
            providers=[provider],
            client_factory=lambda: None,
        )
        song = {"id": 9, "title": "晴天", "artist": "周杰伦", "duration": 269, "url": "https://example.com/y"}
        clock = [100.0]
        with mock.patch.object(lyrics_service_module.time, "monotonic", lambda: clock[0]):
            self._run(svc.preview_candidate(provider="lrclib", candidate_id="100", duration_ms=269000))
            self._run(svc.preview_candidate(provider="lrclib", candidate_id="100", duration_ms=269000))
            self.assertEqual(provider.fetch_calls, 1)
            clock[0] += 301.0
            self._run(svc.apply_candidate(song, provider="lrclib", candidate_id="100", duration_ms=269000))
            self.assertEqual(provider.fetch_calls, 2)

    def test_shared_client_is_created_once_reused_and_closed(self) -> None:
        class FakeClient:
            def __init__(self) -> None:
                self.closed = False
                self.enters = 0

            async def __aenter__(self):
                self.enters += 1
                return self

            async def __aexit__(self, *exc):
                return False

            async def aclose(self) -> None:
                self.closed = True

        created: list[FakeClient] = []

        def factory():
            client = FakeClient()
            created.append(client)
            return client

        svc = LyricsService(
            db=_FakeMemDB(),
            events=_FakeEvents(),
            providers=[_LrcProvider()],
            client_factory=factory,
        )
        song = {"id": 10, "title": "晴天", "artist": "周杰伦", "duration": 269, "url": "https://example.com/z"}

        async def run() -> None:
            await svc.startup()
            await svc.search_candidates(song)
            await svc.search_candidates(song)
            await svc.aclose()

        self._run(run())
        self.assertEqual(len(created), 1)
        self.assertEqual(created[0].enters, 0)
        self.assertTrue(created[0].closed)


class DatabaseLyricsTests(unittest.TestCase):
    def test_song_lyrics_schema_left_join_and_cascade_delete(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            db = Database(Path(tmp) / "test.db")
            db.init_db()
            try:
                settings = db.get_settings()
                self.assertEqual(settings["auto_fetch_lyrics"], "true")

                song = db.create_song(
                    url="https://example.com/1",
                    normalized_url="https://example.com/1",
                    title="晴天",
                    artist="周杰伦",
                    requester="测试同学",
                )
                self.assertEqual(song["lyrics_status"], "none")
                self.assertFalse(song["lyrics_is_syllable"])

                db.upsert_song_lyrics(
                    song["id"],
                    status="found",
                    source="qq",
                    format="qrc",
                    is_synced=1,
                    is_syllable=1,
                    offset_ms=100,
                    matched_title="晴天",
                    matched_artist="周杰伦",
                    matched_duration_ms=269000,
                    lyrics_json='{"lines":[]}',
                    raw_lyrics="[0,100]a(0,100)",
                    manual_override=1,
                    updated_at="2026-12-13T00:00:00+00:00",
                )
                fetched = db.get_song(song["id"])
                assert fetched is not None
                self.assertEqual(fetched["lyrics_status"], "found")
                self.assertEqual(fetched["lyrics_source"], "qq")
                self.assertTrue(fetched["lyrics_is_syllable"])

                listed = db.list_songs()
                self.assertEqual(listed["items"][0]["lyrics_source"], "qq")

                db.update_song_lyrics_offset(song["id"], -250, "2026-12-13T01:00:00+00:00")
                lyrics_row = db.get_song_lyrics(song["id"])
                assert lyrics_row is not None
                self.assertEqual(lyrics_row["offset_ms"], -250)

                db.delete_song(song["id"])
                self.assertIsNone(db.get_song_lyrics(song["id"]))
            finally:
                db.close()


class _FakeResp:
    def __init__(self, status_code: int, payload: dict) -> None:
        self.status_code = status_code
        self._payload = payload

    def json(self) -> dict:
        return self._payload


class _FakeNeteaseClient:
    def __init__(self) -> None:
        self.get_calls = 0

    async def post(self, url: str, data=None, headers=None):
        return _FakeResp(
            200,
            {
                "result": {
                    "songs": [
                        {"id": 101, "name": "逐字曲目", "ar": [{"name": "歌手A"}], "al": {"name": "专辑1"}, "dt": 200000},
                        {"id": 102, "name": "逐行曲目", "ar": [{"name": "歌手B"}], "al": {"name": "专辑2"}, "dt": 210000},
                        {"id": 103, "name": "伪逐字曲目", "ar": [{"name": "歌手C"}], "al": {"name": "专辑3"}, "dt": 220000},
                    ]
                }
            },
        )

    async def get(self, url: str, params=None, headers=None):
        self.get_calls += 1
        sid = str((params or {}).get("id"))
        if sid == "101":
            return _FakeResp(200, {"yrc": {"lyric": "[1000,1000](1000,500,0)你(1500,500,0)好\n[2000,1000](2000,500,0)世(2500,500,0)界"}})
        if sid == "102":
            return _FakeResp(200, {"lrc": {"lyric": "[00:01.00]只有逐行歌词"}})
        if sid == "103":
            return _FakeResp(200, {"yrc": {"lyric": "[1000,1000](1000,1000,0)整行一\n[2000,1000](2000,1000,0)整行二"}})
        return _FakeResp(404, {})


class _FakeKugouClient:
    async def get(self, url: str, params=None, headers=None):
        return _FakeResp(
            200,
            {
                "candidates": [
                    {"id": "1", "accesskey": "k1", "song": "逐字版", "singer": "A", "duration": 200000, "krctype": 1},
                    {"id": "2", "accesskey": "k2", "song": "逐行版", "singer": "A", "duration": 200000, "krctype": 2},
                ]
            },
        )


class LyricTypeDetectionTests(unittest.TestCase):
    def test_degenerate_line_level_yrc_is_classified_as_line_synced(self) -> None:
        degenerate_yrc = "[1000,2000](1000,2000,0)第一整行歌词\n[3000,2000](3000,2000,0)第二整行歌词"
        parsed = parse_yrc(degenerate_yrc)
        self.assertTrue(parsed.is_synced)
        self.assertFalse(parsed.is_syllable)
        self.assertEqual(parsed.lines[0].syllables, [])

    def test_netease_search_does_not_probe_each_candidate(self) -> None:
        client = _FakeNeteaseClient()
        provider = NeteaseProvider()
        cands = asyncio.run(provider.search(client, "测试"))
        self.assertEqual([c.candidate_id for c in cands], ["101", "102", "103"])
        self.assertTrue(all(c.lyric_type == "unknown" for c in cands))
        self.assertTrue(all(not c.has_syllable_hint for c in cands))
        self.assertEqual(client.get_calls, 0)

    def test_kugou_search_respects_krctype(self) -> None:
        provider = KugouProvider()
        cands = asyncio.run(provider.search(_FakeKugouClient(), "测试"))
        self.assertEqual(cands[0].lyric_type, "syllable")
        self.assertTrue(cands[0].has_syllable_hint)
        self.assertEqual(cands[1].lyric_type, "line")
        self.assertFalse(cands[1].has_syllable_hint)


_UNSET = object()


class _FakeTextResp:
    def __init__(
        self,
        status_code: int,
        text: str = "",
        payload: dict | None | object = _UNSET,
        content: bytes | None = None,
    ) -> None:
        self.status_code = status_code
        self.text = text
        self._payload = {} if payload is _UNSET else payload
        self.content = content

    def json(self) -> dict:
        if self._payload is None:
            raise ValueError("not json")
        return self._payload  # type: ignore[return-value]


def _encrypt_qrc_hex(text: str) -> str:
    compressed = zlib.compress(text.encode("utf-8"))
    pad_len = (8 - (len(compressed) % 8)) % 8
    padded = compressed + (b"\x00" * pad_len)
    return qq_triple_des_crypt(padded, QRC_KEY, encrypt=True).hex()


class QQMusicProviderTests(unittest.TestCase):
    def test_qq_search_mobile_grp_desktop_fallback_and_2001_smartbox_cooldown(self) -> None:
        class _TieredSearchClient:
            def __init__(self, mode: str) -> None:
                self.mode = mode
                self.calls: list[tuple[str, str, dict | None]] = []

            async def post(self, url: str, **kwargs):
                self.calls.append(("POST", url, kwargs))
                body_obj = kwargs.get("json")
                if body_obj is None and isinstance(kwargs.get("content"), (bytes, bytearray)):
                    body_obj = json.loads(kwargs["content"].decode("utf-8"))

                if self.mode == "mobile_ok":
                    return _FakeResp(
                        200,
                        {
                            "code": 0,
                            "music.search.SearchCgiService.DoSearchForQQMusicMobile": {
                                "code": 0,
                                "data": {
                                    "code": 0,
                                    "body": {
                                        "item_song": [
                                            {
                                                "mid": "0039MnYb0qxYhV",
                                                "id": 97773,
                                                "name": "<em>晴天</em>",
                                                "singer": [{"name": "<em>周杰伦</em>"}],
                                                "album": {"name": "<em>叶惠美</em>"},
                                                "interval": 269,
                                                "grp": [
                                                    {
                                                        "mid": "0039MnYb0qxYhV",
                                                        "id": 97773,
                                                        "name": "晴天",
                                                        "singer": [{"name": "周杰伦"}],
                                                        "album": {"name": "叶惠美"},
                                                        "interval": 269,
                                                    },
                                                    {
                                                        "mid": "001LIVE",
                                                        "id": 97774,
                                                        "name": "<em>晴天</em> (Live)",
                                                        "singer": [{"name": "<em>周杰伦</em>"}],
                                                        "album": {"name": "演唱会"},
                                                        "interval": 300,
                                                    },
                                                ],
                                            }
                                        ]
                                    },
                                },
                            },
                        },
                    )

                if self.mode == "desktop_ok":
                    if "u6.y.qq.com" in url:
                        return _FakeResp(
                            200,
                            {
                                "code": 0,
                                "music.search.SearchCgiService.DoSearchForQQMusicMobile": {
                                    "code": 2001,
                                    "data": {"code": 0, "body": {}},
                                },
                            },
                        )
                    comm = (body_obj or {}).get("comm") or {}
                    assert comm.get("tmeAppID") == "qqmusic"
                    return _FakeResp(
                        200,
                        {
                            "code": 0,
                            "req_1": {
                                "code": 0,
                                "data": {
                                    "code": 0,
                                    "body": {
                                        "song": {
                                            "list": [
                                                {
                                                    "songmid": "0039MnYb0qxYhV",
                                                    "songid": 97773,
                                                    "songname": "晴天",
                                                    "singer": [{"name": "周杰伦"}],
                                                    "albumname": "叶惠美",
                                                    "interval": 269,
                                                }
                                            ]
                                        }
                                    },
                                },
                            },
                        },
                    )

                # both_2001 mode
                return _FakeResp(
                    200,
                    {
                        "code": 0,
                        "music.search.SearchCgiService.DoSearchForQQMusicMobile": {"code": 2001, "data": {}},
                        "req_1": {"code": 2001, "data": {}},
                    },
                )

            async def get(self, url: str, **kwargs):
                params = kwargs.get("params") or {}
                self.calls.append(("GET", url, params))
                if "smartbox_new.fcg" in url:
                    return _FakeResp(
                        200,
                        {
                            "code": 0,
                            "data": {
                                "song": {
                                    "itemlist": [
                                        {
                                            "docid": "97773",
                                            "id": "97773",
                                            "mid": "0039MnYb0qxYhV",
                                            "name": "晴天",
                                            "singer": "周杰伦",
                                        }
                                    ]
                                }
                            },
                        },
                    )
                if "fcg_play_single_song.fcg" in url:
                    return _FakeResp(
                        200,
                        {
                            "code": 0,
                            "data": [
                                {
                                    "mid": "0039MnYb0qxYhV",
                                    "id": 97773,
                                    "interval": 269,
                                    "album": {"name": "叶惠美"},
                                    "singer": [{"name": "周杰伦"}],
                                }
                            ],
                        },
                    )
                return _FakeResp(404, {})

        # 1) Mobile search strips highlights and extracts deduplicated grp sub-tracks
        mobile_cands = asyncio.run(QQMusicProvider().search(_TieredSearchClient("mobile_ok"), "晴天"))
        self.assertEqual(len(mobile_cands), 2)
        self.assertEqual(mobile_cands[0].candidate_id, "0039MnYb0qxYhV:97773")
        self.assertEqual(mobile_cands[0].title, "晴天")
        self.assertEqual(mobile_cands[0].artist, "周杰伦")
        self.assertEqual(mobile_cands[0].album, "叶惠美")
        self.assertEqual(mobile_cands[0].duration_ms, 269000)
        self.assertEqual(mobile_cands[1].candidate_id, "001LIVE:97774")
        self.assertEqual(mobile_cands[1].title, "晴天 (Live)")

        # 2) Mobile 2001 -> Desktop u.y.qq.com fallback with comm.tmeAppID
        desktop_client = _TieredSearchClient("desktop_ok")
        desktop_cands = asyncio.run(QQMusicProvider().search(desktop_client, "晴天"))
        self.assertEqual(len(desktop_cands), 1)
        self.assertEqual(desktop_cands[0].candidate_id, "0039MnYb0qxYhV:97773")
        self.assertTrue(any("u.y.qq.com/cgi-bin/musicu.fcg" in url for _, url, _ in desktop_client.calls))

        # 3) Both 2001 -> trips cooldown -> falls back to smartbox + fcg_play_single_song enrichment
        sb_provider = QQMusicProvider()
        sb_client_1 = _TieredSearchClient("both_2001")
        sb_cands_1 = asyncio.run(sb_provider.search(sb_client_1, "晴天"))
        self.assertEqual(len(sb_cands_1), 1)
        self.assertEqual(sb_cands_1[0].duration_ms, 269000)
        self.assertEqual(sb_cands_1[0].album, "叶惠美")
        self.assertTrue(any("smartbox_new.fcg" in url for _, url, _ in sb_client_1.calls))
        self.assertTrue(any("fcg_play_single_song.fcg" in url for _, url, _ in sb_client_1.calls))

        # 4) Second call during cooldown skips musicu.fcg POSTs completely
        sb_client_2 = _TieredSearchClient("both_2001")
        sb_cands_2 = asyncio.run(sb_provider.search(sb_client_2, "晴天"))
        self.assertEqual(len(sb_cands_2), 1)
        self.assertFalse(any(method == "POST" for method, _, _ in sb_client_2.calls))

    def test_qq_smartbox_retries_without_artist_prefix_when_full_query_empty(self) -> None:
        class _ArtistRetryClient:
            def __init__(self) -> None:
                self.keys: list[str] = []

            async def post(self, url: str, **kwargs):
                return _FakeResp(
                    200,
                    {
                        "code": 0,
                        "music.search.SearchCgiService.DoSearchForQQMusicMobile": {"code": 2001, "data": {}},
                        "req_1": {"code": 2001, "data": {}},
                    },
                )

            async def get(self, url: str, **kwargs):
                params = kwargs.get("params") or {}
                if "smartbox_new.fcg" in url:
                    key = params.get("key", "")
                    self.keys.append(key)
                    if key == "天天天国地獄国":
                        return _FakeResp(
                            200,
                            {
                                "code": 0,
                                "data": {
                                    "song": {
                                        "itemlist": [
                                            {
                                                "id": "557565408",
                                                "mid": "002PZvdE1EqUQV",
                                                "name": "天天天国地獄国",
                                                "singer": "Aiobahn +81",
                                            }
                                        ]
                                    }
                                },
                            },
                        )
                    return _FakeResp(200, {"code": 0, "data": {"song": {"itemlist": []}}})
                return _FakeResp(200, {"code": 0, "data": []})

        client = _ArtistRetryClient()
        cands = asyncio.run(
            QQMusicProvider().search(client, "Aiobahn 天天天国地獄国", artist="Aiobahn")
        )
        self.assertEqual(client.keys, ["Aiobahn 天天天国地獄国", "天天天国地獄国"])
        self.assertEqual(len(cands), 1)
        self.assertEqual(cands[0].candidate_id, "002PZvdE1EqUQV:557565408")

    def test_qq_fetch_lyric_download_malformed_xml_with_plaintext_trans_and_qrc_roma(self) -> None:
        orig_xml = (
            '<?xml version="1.0" encoding="utf-8"?><QrcInfos><LyricInfo>'
            '<Lyric_1 LyricType="1" LyricContent="[1000,1500]夢(1000,500)な(1500,500)ら(2000,500)'
            '\n[3000,1000]空(3000,500)白(3500,500)"/>'
            "</LyricInfo></QrcInfos>"
        )
        roma_xml = (
            '<?xml version="1.0" encoding="utf-8"?><QrcInfos><LyricInfo>'
            '<Lyric_1 LyricType="1" LyricContent="[1000,1500]yu(1000,500)me(1500,500)na(2000,500)'
            '\n[3000,1000]ku(3000,500)ha(3500,500)"/>'
            "</LyricInfo></QrcInfos>"
        )
        malformed_envelope = (
            '\n<!--\n<command-lable-xwl78-qq-music><cmd value="1031" verson="4">'
            '<miniversion="1" /><result>0</result>'
            f'<lyric musicid="213086592"><content type="0"><![CDATA[{_encrypt_qrc_hex(orig_xml)}]]></content>'
            '<contentts type="1"><![CDATA[[00:01.00]如果这是一场梦\n[00:03.00]//]]></contentts>'
            f'<contentroma type="2"><![CDATA[{_encrypt_qrc_hex(roma_xml)}]]></contentroma>'
            "</lyric></cmd></command-lable-xwl78-qq-music>\n-->"
        )

        class _LyricDownloadClient:
            async def post(self, url: str, **kwargs):
                if "lyric_download.fcg" in url:
                    return _FakeTextResp(
                        200,
                        text="latin1-garbled",
                        content=malformed_envelope.encode("utf-8"),
                    )
                return _FakeTextResp(404)

            async def get(self, url: str, **kwargs):
                return _FakeTextResp(404)

        res = asyncio.run(QQMusicProvider().fetch(_LyricDownloadClient(), "000akynZ2Rbro5:213086592"))
        assert res is not None
        self.assertEqual(res.parsed.format, "qrc")
        self.assertTrue(res.parsed.is_syllable)
        self.assertEqual(len(res.parsed.lines), 2)
        self.assertEqual(res.parsed.lines[0].translation, "如果这是一场梦")
        self.assertEqual(res.parsed.lines[0].romaji, "yumena")
        self.assertEqual(res.parsed.lines[1].translation, "")
        self.assertEqual(res.parsed.lines[1].romaji, "kuha")

    def test_qq_fetch_upgrades_line_lrc_to_qrc_and_handles_jsonp_query_new(self) -> None:
        lrc_plain = "[00:05.00]降级LRC歌词\n"
        qrc_xml = (
            '<?xml version="1.0" encoding="utf-8"?><QrcInfos><LyricInfo>'
            '<Lyric_1 LyricType="1" LyricContent="[5000,1000]逐(5000,500)字(5500,500)"/>'
            "</LyricInfo></QrcInfos>"
        )

        class _UpgradeToQrcClient:
            async def post(self, url: str, **kwargs):
                if "lyric_download.fcg" in url:
                    return _FakeTextResp(200, text=f"<content><![CDATA[{lrc_plain}]]></content>")
                return _FakeResp(
                    200,
                    {"req_1": {"data": {"lyric": _encrypt_qrc_hex(qrc_xml), "trans": "", "roma": ""}}},
                )

            async def get(self, url: str, **kwargs):
                return _FakeResp(404, {})

        upgraded = asyncio.run(QQMusicProvider().fetch(_UpgradeToQrcClient(), "0039MnYb0qxYhV:97773"))
        assert upgraded is not None
        self.assertEqual(upgraded.parsed.format, "qrc")
        self.assertTrue(upgraded.parsed.is_syllable)

        lrc_b64 = base64.b64encode("[00:05.00]JSONP LRC歌词\n".encode("utf-8")).decode("ascii")
        trans_b64 = base64.b64encode("[00:05.00]JSONP Trans\n".encode("utf-8")).decode("ascii")

        class _JsonpFallbackClient:
            async def post(self, url: str, **kwargs):
                if "lyric_download.fcg" in url:
                    return _FakeTextResp(200, text="<content><![CDATA[" + ("DEADBEEF" * 8) + "]]></content>")
                return _FakeResp(
                    200,
                    {"req_1": {"data": {"lyric": "CAFEBABE" * 8, "trans": "", "roma": ""}}},
                )

            async def get(self, url: str, **kwargs):
                jsonp_body = f'MusicJsonCallback({json.dumps({"code": 0, "lyric": lrc_b64, "trans": trans_b64})})'
                return _FakeTextResp(200, text=jsonp_body, payload=None)

        res = asyncio.run(QQMusicProvider().fetch(_JsonpFallbackClient(), "0039MnYb0qxYhV:97773"))
        assert res is not None
        self.assertEqual(res.parsed.format, "lrc")
        self.assertFalse(res.parsed.is_syllable)
        self.assertEqual(res.parsed.lines[0].text, "JSONP LRC歌词")
        self.assertEqual(res.parsed.lines[0].translation, "JSONP Trans")


if __name__ == "__main__":
    unittest.main()
