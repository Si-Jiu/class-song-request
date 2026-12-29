from __future__ import annotations

import asyncio
import ipaddress
import socket
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit


class URLValidationError(ValueError):
    """Raised when a submitted media URL fails validation or SSRF checks."""


_BLOCKED_HOSTNAMES = {
    "localhost",
    "localhost.localdomain",
    "ip6-localhost",
    "ip6-loopback",
    "metadata.google.internal",
}

_TRACKING_QUERY_KEYS = {
    "spm_id_from",
    "from_source",
    "vd_source",
    "si",
    "is_from_webapp",
}
_TRACKING_QUERY_PREFIXES = ("utm_", "share_")
_YOUTUBE_ID_PATH_PREFIXES = {"shorts", "embed", "live", "v"}


def _is_tracking_param(key: str) -> bool:
    lowered = key.lower()
    return lowered in _TRACKING_QUERY_KEYS or any(
        lowered.startswith(prefix) for prefix in _TRACKING_QUERY_PREFIXES
    )


def _normalize_query(query: str) -> str:
    """Drop tracking params and sort the remaining query parameters."""
    if not query:
        return ""
    pairs = [
        (key, value)
        for key, value in parse_qsl(query, keep_blank_values=True)
        if not _is_tracking_param(key)
    ]
    pairs.sort(key=lambda kv: (kv[0], kv[1]))
    return urlencode(pairs, doseq=True)


def _canonical_youtube_url(hostname: str, path: str, query: str) -> str | None:
    """Canonicalize youtu.be / youtube / music.youtube links to one video URL."""
    host = hostname[4:] if hostname.startswith("www.") else hostname
    video_id = ""
    if host == "youtu.be":
        video_id = path.lstrip("/").split("/", 1)[0]
    elif host in {"youtube.com", "m.youtube.com", "music.youtube.com"}:
        clean_path = path.rstrip("/")
        if clean_path == "/watch":
            for key, value in parse_qsl(query, keep_blank_values=True):
                if key == "v" and value:
                    video_id = value
                    break
        else:
            segments = [segment for segment in clean_path.split("/") if segment]
            if len(segments) >= 2 and segments[0].lower() in _YOUTUBE_ID_PATH_PREFIXES:
                video_id = segments[1]
    video_id = video_id.strip()
    if not video_id:
        return None
    return f"https://youtube.com/watch?{urlencode({'v': video_id})}"


def _is_disallowed_ip(ip_str: str) -> bool:
    try:
        ip_obj = ipaddress.ip_address(ip_str.split("%", 1)[0])
    except ValueError:
        return False
    return (
        ip_obj.is_private
        or ip_obj.is_loopback
        or ip_obj.is_link_local
        or ip_obj.is_multicast
        or ip_obj.is_reserved
        or ip_obj.is_unspecified
    )


def detect_platform(host: str) -> str:
    h = host.lower().strip(".")
    if h.startswith("www."):
        h = h[4:]

    mappings = [
        (("youtube.com", "youtu.be", "music.youtube.com"), "YouTube"),
        (("bilibili.com", "b23.tv", "bili2233.cn", "acg.tv"), "Bilibili"),
        (("soundcloud.com", "snd.sc"), "SoundCloud"),
        (("music.163.com", "163cn.tv"), "网易云音乐"),
        (("y.qq.com", "qq.com"), "QQ音乐"),
        (("douyin.com", "iesdouyin.com"), "抖音"),
        (("vimeo.com",), "Vimeo"),
        (("nicovideo.jp", "nico.ms"), "Niconico"),
        (("twitch.tv",), "Twitch"),
        (("kugou.com",), "酷狗音乐"),
        (("kuwo.cn",), "酷我音乐"),
    ]
    for domains, label in mappings:
        for domain in domains:
            if h == domain or h.endswith(f".{domain}"):
                return label
    return h or "未知来源"


def validate_media_url(raw_url: str, allow_private: bool = False) -> tuple[str, str, str]:
    """Validate and normalize an HTTP/HTTPS media URL.

    Returns (clean_url, normalized_url, platform_name).
    """
    if not isinstance(raw_url, str):
        raise URLValidationError("链接格式无效")

    clean_url = raw_url.strip()
    if not clean_url:
        raise URLValidationError("请输入歌曲或视频链接")
    if len(clean_url) > 2048:
        raise URLValidationError("链接长度不能超过 2048 个字符")
    if any(ord(ch) < 32 or ord(ch) == 127 for ch in clean_url):
        raise URLValidationError("链接包含非法控制字符")

    try:
        parts = urlsplit(clean_url)
    except ValueError as exc:
        raise URLValidationError("无法解析该链接格式") from exc

    scheme = parts.scheme.lower()
    if scheme not in {"http", "https"}:
        raise URLValidationError("仅支持 http 或 https 开头的链接")

    if parts.username or parts.password:
        raise URLValidationError("链接不能包含用户名或密码信息")

    hostname = (parts.hostname or "").strip().lower().rstrip(".")
    if not hostname:
        raise URLValidationError("链接缺少有效的域名或主机地址")

    try:
        port = parts.port
    except ValueError as exc:
        raise URLValidationError("链接端口号无效") from exc

    if not allow_private:
        if (
            hostname in _BLOCKED_HOSTNAMES
            or hostname.endswith(".localhost")
            or hostname.endswith(".local")
            or hostname.endswith(".internal")
            or hostname == "0.0.0.0"
        ):
            raise URLValidationError("不允许使用内网或本地主机地址")

        if _is_disallowed_ip(hostname):
            raise URLValidationError("不允许使用内网或保留 IP 地址")

        try:
            addr_info = socket.getaddrinfo(hostname, port or (443 if scheme == "https" else 80), type=socket.SOCK_STREAM)
            for item in addr_info:
                sockaddr = item[4]
                if sockaddr and _is_disallowed_ip(sockaddr[0]):
                    raise URLValidationError("目标域名解析到了受限的内网地址")
        except socket.gaierror:
            # Allow offline or delayed DNS environments during submission;
            # yt-dlp will handle actual network resolution later if needed.
            pass

    norm_hostname = hostname[4:] if hostname.startswith("www.") else hostname
    netloc_host = f"[{norm_hostname}]" if ":" in norm_hostname else norm_hostname
    if port is not None and not ((scheme == "http" and port == 80) or (scheme == "https" and port == 443)):
        norm_netloc = f"{netloc_host}:{port}"
        clean_netloc = parts.netloc
    else:
        norm_netloc = netloc_host
        clean_netloc = parts.netloc

    norm_path = parts.path.rstrip("/")
    canonical_youtube = _canonical_youtube_url(hostname, parts.path, parts.query)
    if canonical_youtube is not None:
        normalized_url = canonical_youtube
    else:
        normalized_url = urlunsplit(
            (scheme, norm_netloc, norm_path, _normalize_query(parts.query), "")
        )
    rebuilt_clean = urlunsplit((scheme, clean_netloc, parts.path, parts.query, ""))
    platform = detect_platform(hostname)
    return rebuilt_clean, normalized_url, platform


async def validate_media_url_async(raw_url: str, allow_private: bool = False) -> tuple[str, str, str]:
    """Async wrapper around `validate_media_url` that keeps DNS off the event loop."""
    return await asyncio.to_thread(validate_media_url, raw_url, allow_private)
