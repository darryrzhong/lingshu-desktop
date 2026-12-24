#!/usr/bin/env python3
"""Build downloadable Lingshu Desktop prompt template packs from awesome-gpt-image-2.

Produces two release artifacts in --out-dir:
  1. lingshu-prompt-templates-v<pack-version>.zip (ZIP_STORED)
     - manifest.json
     - LICENSE.txt
     - thumbs/case-<id>.webp
     - originals/case-<id>.webp
  2. prompt-templates-release.json (metadata + SHA-256 for fixed tag prompt-templates-latest)

Zero third-party Python packages required: pure Python 3 stdlib plus local `cwebp`
or `ffmpeg` (libwebp encoder or libvpx VP8-in-RIFF WebP fallback).
"""

from __future__ import annotations

import argparse
from concurrent.futures import ThreadPoolExecutor, as_completed
from dataclasses import dataclass
from datetime import datetime, timezone
import hashlib
import json
import math
import os
from pathlib import Path
import re
import shutil
import struct
import subprocess
import sys
import tempfile
import zipfile

DEFAULT_UPSTREAM_REPO = "freestylefly/awesome-gpt-image-2"
DEFAULT_RELEASE_TAG = "prompt-templates-latest"
DEFAULT_OUT_DIR = "dist/prompt-template-pack"
DEFAULT_THUMB_WIDTH = 600
DEFAULT_THUMB_QUALITY = 78
DEFAULT_ORIG_QUALITY = 90
DEFAULT_CONCURRENCY = 6

MAX_ZIP_ENTRIES = 3000
MAX_ZIP_FILE_BYTES = 20 * 1024 * 1024
MAX_ZIP_TOTAL_BYTES = 500 * 1024 * 1024

FORBIDDEN_RELEASE_REPOS = frozenset({"glanderness/beeftv"})
REPO_SLUG_RE = re.compile(r"^[A-Za-z0-9._-]+/[A-Za-z0-9._-]+$")
PACK_VERSION_RE = re.compile(r"^[0-9A-Za-z][0-9A-Za-z._-]*$")
MEDIA_FILENAME_RE = re.compile(r"^[a-zA-Z0-9._-]+\.(webp|png|jpg|jpeg)$")
ZIP_ALLOWED_ORIGINAL_RE = re.compile(r"^originals/[a-zA-Z0-9._-]+\.(webp|png|jpg|jpeg)$")
ZIP_ALLOWED_THUMB_RE = re.compile(r"^thumbs/[a-zA-Z0-9._-]+\.webp$")

CANONICAL_CATEGORIES = frozenset({
    "photography",
    "poster",
    "brand",
    "infographic",
    "illustration",
    "product",
    "ui",
    "scene",
})

UPSTREAM_CATEGORY_MAP: dict[str, str] = {
    "Photography & Realism": "photography",
    "Characters & People": "photography",
    "Posters & Typography": "poster",
    "Brand & Logos": "brand",
    "Charts & Infographics": "infographic",
    "Documents & Publishing": "infographic",
    "Illustration & Art": "illustration",
    "Products & E-commerce": "product",
    "UI & Interfaces": "ui",
    "Architecture & Spaces": "scene",
    "History & Classical Themes": "scene",
    "Scenes & Storytelling": "scene",
    "Other Use Cases": "scene",
}

STANDARD_ASPECT_RATIOS: tuple[tuple[str, float], ...] = (
    ("1:1", 1.0 / 1.0),
    ("3:4", 3.0 / 4.0),
    ("4:3", 4.0 / 3.0),
    ("2:3", 2.0 / 3.0),
    ("3:2", 3.0 / 2.0),
    ("9:16", 9.0 / 16.0),
    ("16:9", 16.0 / 9.0),
)
VALID_ASPECT_RATIOS = frozenset(label for label, _ in STANDARD_ASPECT_RATIOS)

FALLBACK_MIT_LICENSE = """MIT License

Copyright (c) 2026 freestylefly

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
"""


@dataclass(frozen=True)
class PreparedCase:
    case_number: int
    item_id: str
    title: str
    prompt: str
    category: str
    tags: list[str]
    featured: bool
    source_image: Path
    file_name: str
    source_label: str
    source_url: str


@dataclass(frozen=True)
class EncodedCase:
    case: PreparedCase
    thumb_path: Path
    original_path: Path
    thumb_width: int
    thumb_height: int
    natural_width: int
    natural_height: int
    aspect_ratio: str
    thumb_bytes: int
    original_bytes: int


def parse_github_repo_slug(remote_url: str) -> str:
    raw = remote_url.strip()
    if not raw:
        return ""
    patterns = (
        r"^https?://github\.com/([^/\s]+)/([^/\s]+?)(?:\.git)?/?$",
        r"^git@github\.com:([^/\s]+)/([^/\s]+?)(?:\.git)?/?$",
        r"^ssh://git@github\.com/([^/\s]+)/([^/\s]+?)(?:\.git)?/?$",
    )
    for pattern in patterns:
        match = re.match(pattern, raw)
        if match:
            slug = f"{match.group(1)}/{match.group(2)}"
            if REPO_SLUG_RE.match(slug) and slug.lower() not in FORBIDDEN_RELEASE_REPOS:
                return slug
    return ""


def detect_origin_release_repo(repo_root: Path) -> str:
    try:
        proc = subprocess.run(
            ["git", "-C", str(repo_root), "remote", "get-url", "origin"],
            capture_output=True,
            text=True,
            check=False,
        )
    except OSError:
        return ""
    if proc.returncode != 0:
        return ""
    return parse_github_repo_slug(proc.stdout)


def normalize_release_repo(raw: str) -> str:
    value = raw.strip().strip("/")
    if not value:
        return ""
    if "://" in value or value.startswith("git@"):
        parsed = parse_github_repo_slug(value)
        if not parsed:
            raise ValueError(f"Unsupported or forbidden release repository URL: {raw!r}")
        return parsed
    if not REPO_SLUG_RE.match(value):
        raise ValueError(f"Invalid --release-repo format (expected owner/repo): {raw!r}")
    if value.lower() in FORBIDDEN_RELEASE_REPOS:
        raise ValueError(f"Refusing to target forbidden upstream BeefTV repository: {raw!r}")
    return value


def map_category(raw_category: str) -> tuple[str, bool]:
    key = raw_category.strip()
    if key in UPSTREAM_CATEGORY_MAP:
        return UPSTREAM_CATEGORY_MAP[key], True
    if key in CANONICAL_CATEGORIES:
        return key, True
    return "scene", False


def normalize_aspect_ratio(width: int, height: int) -> str:
    if width <= 0 or height <= 0:
        raise ValueError(f"Invalid image dimensions: {width}x{height}")
    actual_log = math.log(width / height)
    best_label = "1:1"
    best_diff = float("inf")
    for label, ratio in STANDARD_ASPECT_RATIOS:
        diff = abs(actual_log - math.log(ratio))
        if diff < best_diff:
            best_diff = diff
            best_label = label
    return best_label


def merge_tags(styles: object, scenes: object) -> list[str]:
    result: list[str] = []
    seen: set[str] = set()
    for group in (styles, scenes):
        if not isinstance(group, list):
            continue
        for raw in group:
            if not isinstance(raw, str):
                continue
            tag = raw.strip()
            if not tag:
                continue
            lowered = tag.lower()
            if lowered in seen:
                continue
            seen.add(lowered)
            result.append(tag)
    return result


def parse_webp_dimensions(data: bytes) -> tuple[int, int] | None:
    if len(data) < 20 or data[:4] != b"RIFF" or data[8:12] != b"WEBP":
        return None
    offset = 12
    total = len(data)
    while offset + 8 <= total:
        chunk_id = data[offset : offset + 4]
        chunk_size = struct.unpack_from("<I", data, offset + 4)[0]
        payload_start = offset + 8
        payload_end = payload_start + chunk_size
        if payload_end > total:
            return None
        if chunk_id == b"VP8X":
            if chunk_size < 10:
                return None
            width = int.from_bytes(data[payload_start + 4 : payload_start + 7], "little") + 1
            height = int.from_bytes(data[payload_start + 7 : payload_start + 10], "little") + 1
            return (width, height) if width > 0 and height > 0 else None
        if chunk_id == b"VP8 ":
            if chunk_size < 10:
                return None
            if data[payload_start + 3 : payload_start + 6] != b"\x9d\x01\x2a":
                return None
            raw_w, raw_h = struct.unpack_from("<HH", data, payload_start + 6)
            width = raw_w & 0x3FFF
            height = raw_h & 0x3FFF
            return (width, height) if width > 0 and height > 0 else None
        if chunk_id == b"VP8L":
            if chunk_size < 5 or data[payload_start] != 0x2F:
                return None
            bits = struct.unpack_from("<I", data, payload_start + 1)[0]
            width = (bits & 0x3FFF) + 1
            height = ((bits >> 14) & 0x3FFF) + 1
            return (width, height) if width > 0 and height > 0 else None
        offset = payload_end + (chunk_size & 1)
    return None


def parse_png_dimensions(data: bytes) -> tuple[int, int] | None:
    if len(data) < 24 or data[:8] != b"\x89PNG\r\n\x1a\n" or data[12:16] != b"IHDR":
        return None
    width, height = struct.unpack_from(">II", data, 16)
    return (width, height) if width > 0 and height > 0 else None


def parse_jpeg_dimensions(data: bytes) -> tuple[int, int] | None:
    if len(data) < 4 or data[:2] != b"\xff\xd8":
        return None
    idx = 2
    n = len(data)
    sof_markers = {
        0xC0, 0xC1, 0xC2, 0xC3,
        0xC5, 0xC6, 0xC7,
        0xC9, 0xCA, 0xCB,
        0xCD, 0xCE, 0xCF,
    }
    while idx < n:
        while idx < n and data[idx] != 0xFF:
            idx += 1
        while idx < n and data[idx] == 0xFF:
            idx += 1
        if idx >= n:
            break
        marker = data[idx]
        idx += 1
        if marker in (0xD8, 0xD9, 0x01) or (0xD0 <= marker <= 0xD7):
            continue
        if idx + 2 > n:
            break
        seg_len = struct.unpack_from(">H", data, idx)[0]
        if seg_len < 2 or idx + seg_len > n:
            break
        if marker in sof_markers and seg_len >= 7:
            height, width = struct.unpack_from(">HH", data, idx + 3)
            return (width, height) if width > 0 and height > 0 else None
        idx += seg_len
    return None


def read_image_dimensions(path: Path) -> tuple[int, int]:
    data = path.read_bytes()
    for parser in (parse_webp_dimensions, parse_png_dimensions, parse_jpeg_dimensions):
        dims = parser(data)
        if dims is not None:
            return dims
    ffprobe_bin = shutil.which("ffprobe")
    if ffprobe_bin:
        proc = subprocess.run(
            [
                ffprobe_bin,
                "-v",
                "error",
                "-select_streams",
                "v:0",
                "-show_entries",
                "stream=width,height",
                "-of",
                "json",
                str(path),
            ],
            capture_output=True,
            text=True,
            check=False,
        )
        if proc.returncode == 0:
            payload = json.loads(proc.stdout)
            streams = payload.get("streams") or []
            if streams:
                w = int(streams[0].get("width", 0))
                h = int(streams[0].get("height", 0))
                if w > 0 and h > 0:
                    return w, h
    raise RuntimeError(f"Unable to read image dimensions: {path}")


def validate_webp_bytes(data: bytes, label: str) -> tuple[int, int]:
    if not data:
        raise ValueError(f"Empty WebP file: {label}")
    dims = parse_webp_dimensions(data)
    if dims is None:
        raise ValueError(f"Invalid WebP header or dimensions: {label}")
    return dims


def detect_encoder(requested: str) -> tuple[str, str]:
    cwebp_bin = shutil.which("cwebp")
    ffmpeg_bin = shutil.which("ffmpeg")

    def ffmpeg_has_encoder(name: str) -> bool:
        if not ffmpeg_bin:
            return False
        proc = subprocess.run(
            [ffmpeg_bin, "-hide_banner", "-encoders"],
            capture_output=True,
            text=True,
            check=False,
        )
        if proc.returncode != 0:
            return False
        pattern = re.compile(rf"^\s*[A-Z.]+\s+{re.escape(name)}\b", re.MULTILINE)
        return bool(pattern.search(proc.stdout))

    if requested == "cwebp":
        if not cwebp_bin:
            raise RuntimeError("Requested encoder 'cwebp' was not found on PATH.")
        return "cwebp", cwebp_bin
    if requested == "ffmpeg-libwebp":
        if not ffmpeg_bin or not ffmpeg_has_encoder("libwebp"):
            raise RuntimeError("Requested encoder 'ffmpeg-libwebp' is not available.")
        return "ffmpeg-libwebp", ffmpeg_bin
    if requested == "ffmpeg-libvpx":
        if not ffmpeg_bin or not ffmpeg_has_encoder("libvpx"):
            raise RuntimeError("Requested encoder 'ffmpeg-libvpx' is not available.")
        return "ffmpeg-libvpx", ffmpeg_bin

    if cwebp_bin:
        return "cwebp", cwebp_bin
    if ffmpeg_bin and ffmpeg_has_encoder("libwebp"):
        return "ffmpeg-libwebp", ffmpeg_bin
    if ffmpeg_bin and ffmpeg_has_encoder("libvpx"):
        return "ffmpeg-libvpx", ffmpeg_bin
    raise RuntimeError(
        "No WebP encoder available. Install `webp` (providing `cwebp`) or `ffmpeg` with `libwebp`/`libvpx`."
    )


def quality_to_vp8_quantizer(quality: int) -> int:
    clamped = max(1, min(100, quality))
    # Map WebP quality (1..100) to ffmpeg libvpx quantizer (4..63):
    # q=90 -> 22 (high-detail original), q=78 -> 45 (compact crisp thumb).
    return max(4, min(63, round((100 - clamped) * 1.9 + 3)))


def encode_webp_via_libvpx(
    ffmpeg_bin: str,
    src: Path,
    dst: Path,
    quality: int,
    max_width: int | None,
) -> None:
    vp8_q = quality_to_vp8_quantizer(quality)
    filters: list[str] = []
    if max_width is not None:
        filters.append(f"scale='min({max_width},iw)':-1:flags=lanczos")
    filters.append("format=yuv420p")
    vf = ",".join(filters)

    ivf_path = dst.with_suffix(".ivf")
    try:
        cmd = [
            ffmpeg_bin,
            "-y",
            "-v",
            "error",
            "-i",
            str(src),
            "-vf",
            vf,
            "-frames:v",
            "1",
            "-c:v",
            "libvpx",
            "-quality",
            "good",
            "-cpu-used",
            "4",
            "-threads",
            "1",
            "-qmin",
            str(vp8_q),
            "-qmax",
            str(vp8_q),
            "-b:v",
            "20M",
            "-f",
            "ivf",
            str(ivf_path),
        ]
        proc = subprocess.run(cmd, capture_output=True, text=True, check=False)
        if proc.returncode != 0:
            raise RuntimeError(f"ffmpeg libvpx failed for {src.name}: {proc.stderr.strip()}")
        ivf = ivf_path.read_bytes()
        if len(ivf) < 44 or ivf[:4] != b"DKIF":
            raise RuntimeError(f"Unexpected IVF output for {src.name}")
        frame_size = struct.unpack_from("<I", ivf, 32)[0]
        vp8_payload = ivf[44 : 44 + frame_size]
        if len(vp8_payload) != frame_size or frame_size < 10 or vp8_payload[3:6] != b"\x9d\x01\x2a":
            raise RuntimeError(f"Invalid VP8 keyframe payload for {src.name}")
        pad = b"\x00" if (frame_size % 2 == 1) else b""
        riff_body = b"WEBP" + b"VP8 " + struct.pack("<I", frame_size) + vp8_payload + pad
        webp_bytes = b"RIFF" + struct.pack("<I", len(riff_body)) + riff_body
        dst.write_bytes(webp_bytes)
    finally:
        if ivf_path.exists():
            ivf_path.unlink()


def encode_webp(
    encoder_kind: str,
    encoder_bin: str,
    src: Path,
    dst: Path,
    quality: int,
    max_width: int | None,
    src_width: int,
) -> tuple[int, int]:
    if encoder_kind == "cwebp":
        cmd = [encoder_bin, "-quiet", "-q", str(quality), "-m", "4"]
        if max_width is not None and src_width > max_width:
            cmd.extend(["-resize", str(max_width), "0"])
        cmd.extend([str(src), "-o", str(dst)])
        proc = subprocess.run(cmd, capture_output=True, text=True, check=False)
        if proc.returncode != 0:
            raise RuntimeError(f"cwebp failed for {src.name}: {proc.stderr.strip()}")
    elif encoder_kind == "ffmpeg-libwebp":
        cmd = [encoder_bin, "-y", "-v", "error", "-i", str(src)]
        if max_width is not None:
            cmd.extend(["-vf", f"scale='min({max_width},iw)':-1:flags=lanczos"])
        cmd.extend([
            "-frames:v",
            "1",
            "-c:v",
            "libwebp",
            "-quality",
            str(quality),
            "-compression_level",
            "4",
            str(dst),
        ])
        proc = subprocess.run(cmd, capture_output=True, text=True, check=False)
        if proc.returncode != 0:
            raise RuntimeError(f"ffmpeg libwebp failed for {src.name}: {proc.stderr.strip()}")
    elif encoder_kind == "ffmpeg-libvpx":
        encode_webp_via_libvpx(encoder_bin, src, dst, quality, max_width)
    else:
        raise RuntimeError(f"Unsupported encoder kind: {encoder_kind}")

    return validate_webp_bytes(dst.read_bytes(), str(dst))


def resolve_source_image(source_dir: Path, raw_image: str) -> Path:
    source_root = source_dir.resolve()
    rel = raw_image.strip().lstrip("/")
    if not rel:
        raise ValueError("Empty image path in cases.json")
    candidates = [
        source_root / "data" / rel,
        source_root / rel,
        source_root / "data" / "images" / Path(rel).name,
    ]
    for candidate in candidates:
        resolved = candidate.resolve()
        try:
            resolved.relative_to(source_root)
        except ValueError:
            continue
        if resolved.is_file():
            return resolved
    raise FileNotFoundError(f"Image file not found for {raw_image!r} under {source_root}")


def load_upstream_cases(source_dir: Path, limit: int) -> tuple[list[PreparedCase], list[str]]:
    cases_path = source_dir / "data" / "cases.json"
    if not cases_path.is_file():
        raise FileNotFoundError(f"Missing cases.json at {cases_path}")
    raw_doc = json.loads(cases_path.read_text(encoding="utf-8"))
    if isinstance(raw_doc, dict):
        raw_cases = raw_doc.get("cases")
    elif isinstance(raw_doc, list):
        raw_cases = raw_doc
    else:
        raw_cases = None
    if not isinstance(raw_cases, list) or not raw_cases:
        raise ValueError(f"Invalid or empty cases list in {cases_path}")

    if limit > 0:
        raw_cases = raw_cases[:limit]

    prepared: list[PreparedCase] = []
    seen_numbers: set[int] = set()
    unknown_categories: set[str] = set()

    for idx, entry in enumerate(raw_cases):
        if not isinstance(entry, dict):
            raise ValueError(f"Case entry #{idx} is not a JSON object")
        raw_id = entry.get("id")
        if isinstance(raw_id, bool) or not isinstance(raw_id, int) or raw_id <= 0:
            raise ValueError(f"Case entry #{idx} has invalid integer id: {raw_id!r}")
        if raw_id in seen_numbers:
            raise ValueError(f"Duplicate case id in cases.json: {raw_id}")
        seen_numbers.add(raw_id)

        title = str(entry.get("title") or "").strip()
        prompt = str(entry.get("prompt") or "").strip()
        raw_image = str(entry.get("image") or "").strip()
        if not title:
            raise ValueError(f"Case {raw_id} has empty title")
        if not prompt:
            raise ValueError(f"Case {raw_id} has empty prompt")
        if not raw_image:
            raise ValueError(f"Case {raw_id} has empty image path")

        raw_category = str(entry.get("category") or "").strip()
        category, known = map_category(raw_category)
        if not known and raw_category:
            unknown_categories.add(raw_category)

        file_name = f"case-{raw_id}.webp"
        if not MEDIA_FILENAME_RE.match(file_name):
            raise ValueError(f"Generated filename fails media regex: {file_name}")

        source_image = resolve_source_image(source_dir, raw_image)
        tags = merge_tags(entry.get("styles"), entry.get("scenes"))
        source_label = str(entry.get("sourceLabel") or "").strip()
        source_url = str(entry.get("sourceUrl") or "").strip()

        prepared.append(
            PreparedCase(
                case_number=raw_id,
                item_id=f"builtin-{raw_id}",
                title=title,
                prompt=prompt,
                category=category,
                tags=tags,
                featured=bool(entry.get("featured", False)),
                source_image=source_image,
                file_name=file_name,
                source_label=source_label,
                source_url=source_url,
            )
        )

    return prepared, sorted(unknown_categories)


def resolve_upstream_ref(source_dir: Path, explicit_ref: str) -> str:
    if explicit_ref.strip():
        return explicit_ref.strip()
    try:
        proc = subprocess.run(
            ["git", "-C", str(source_dir), "rev-parse", "HEAD"],
            capture_output=True,
            text=True,
            check=False,
        )
        if proc.returncode == 0 and proc.stdout.strip():
            return proc.stdout.strip()
    except OSError:
        pass
    return "unknown"


def build_license_text(source_dir: Path, upstream_repo: str, upstream_ref: str) -> str:
    upstream_license = ""
    for candidate_name in ("LICENSE", "LICENSE.txt", "LICENSE.md"):
        candidate = source_dir / candidate_name
        if candidate.is_file():
            upstream_license = candidate.read_text(encoding="utf-8").strip()
            break
    if not upstream_license:
        upstream_license = FALLBACK_MIT_LICENSE.strip()

    header = (
        f"Lingshu Desktop Prompt Template Pack Attribution\n"
        f"Upstream repository: https://github.com/{upstream_repo}\n"
        f"Upstream commit: {upstream_ref}\n"
        f"Original per-case source attributions are preserved in manifest.json.\n"
        f"\n"
        f"{'-' * 72}\n\n"
    )
    return header + upstream_license + "\n"


def encode_single_case(
    case: PreparedCase,
    thumbs_dir: Path,
    originals_dir: Path,
    encoder_kind: str,
    encoder_bin: str,
    thumb_width: int,
    thumb_quality: int,
    orig_quality: int,
) -> EncodedCase:
    src_w, _ = read_image_dimensions(case.source_image)
    thumb_path = thumbs_dir / case.file_name
    original_path = originals_dir / case.file_name

    orig_w, orig_h = encode_webp(
        encoder_kind=encoder_kind,
        encoder_bin=encoder_bin,
        src=case.source_image,
        dst=original_path,
        quality=orig_quality,
        max_width=None,
        src_width=src_w,
    )
    t_w, t_h = encode_webp(
        encoder_kind=encoder_kind,
        encoder_bin=encoder_bin,
        src=case.source_image,
        dst=thumb_path,
        quality=thumb_quality,
        max_width=thumb_width,
        src_width=src_w,
    )
    aspect_ratio = normalize_aspect_ratio(orig_w, orig_h)
    return EncodedCase(
        case=case,
        thumb_path=thumb_path,
        original_path=original_path,
        thumb_width=t_w,
        thumb_height=t_h,
        natural_width=orig_w,
        natural_height=orig_h,
        aspect_ratio=aspect_ratio,
        thumb_bytes=thumb_path.stat().st_size,
        original_bytes=original_path.stat().st_size,
    )


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as fh:
        for chunk in iter(lambda: fh.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def verify_built_artifacts(zip_path: Path, release_json_path: Path, expected_case_count: int) -> dict[str, object]:
    if not zip_path.is_file():
        raise RuntimeError(f"Self-check failed: missing zip at {zip_path}")
    if not release_json_path.is_file():
        raise RuntimeError(f"Self-check failed: missing release manifest at {release_json_path}")

    release_doc = json.loads(release_json_path.read_text(encoding="utf-8"))
    actual_size = zip_path.stat().st_size
    actual_sha = sha256_file(zip_path)

    if release_doc.get("schemaVersion") != 1:
        raise RuntimeError(f"Self-check failed: unexpected release schemaVersion={release_doc.get('schemaVersion')}")
    if release_doc.get("zipFileName") != zip_path.name:
        raise RuntimeError("Self-check failed: zipFileName mismatch")
    if release_doc.get("sizeBytes") != actual_size:
        raise RuntimeError(f"Self-check failed: sizeBytes mismatch ({release_doc.get('sizeBytes')} != {actual_size})")
    if release_doc.get("sha256") != actual_sha or len(actual_sha) != 64:
        raise RuntimeError("Self-check failed: SHA-256 mismatch")
    if release_doc.get("caseCount") != expected_case_count:
        raise RuntimeError("Self-check failed: release caseCount mismatch")

    total_uncompressed = 0
    thumbs_bytes = 0
    originals_bytes = 0
    with zipfile.ZipFile(zip_path, "r") as zf:
        infos = zf.infolist()
        if len(infos) > MAX_ZIP_ENTRIES:
            raise RuntimeError(f"Self-check failed: zip entry count {len(infos)} exceeds {MAX_ZIP_ENTRIES}")

        entry_map: dict[str, zipfile.ZipInfo] = {}
        for info in infos:
            name = info.filename
            if info.is_dir() or name.startswith("/") or ".." in Path(name).parts:
                raise RuntimeError(f"Self-check failed: unsafe or directory zip entry: {name!r}")
            if info.compress_type != zipfile.ZIP_STORED:
                raise RuntimeError(f"Self-check failed: entry {name} is not ZIP_STORED")
            if info.file_size <= 0:
                raise RuntimeError(f"Self-check failed: zero-byte zip entry: {name}")
            if info.file_size > MAX_ZIP_FILE_BYTES:
                raise RuntimeError(f"Self-check failed: entry {name} exceeds 20 MiB ({info.file_size} bytes)")
            allowed = (
                name in ("manifest.json", "LICENSE.txt")
                or bool(ZIP_ALLOWED_THUMB_RE.match(name))
                or bool(ZIP_ALLOWED_ORIGINAL_RE.match(name))
            )
            if not allowed:
                raise RuntimeError(f"Self-check failed: entry violates backend allowlist: {name}")
            if name in entry_map:
                raise RuntimeError(f"Self-check failed: duplicate zip entry: {name}")
            entry_map[name] = info
            total_uncompressed += info.file_size
            if name.startswith("thumbs/"):
                thumbs_bytes += info.file_size
            elif name.startswith("originals/"):
                originals_bytes += info.file_size

        if total_uncompressed > MAX_ZIP_TOTAL_BYTES:
            raise RuntimeError(
                f"Self-check failed: total uncompressed size {total_uncompressed} exceeds {MAX_ZIP_TOTAL_BYTES}"
            )
        if "manifest.json" not in entry_map or "LICENSE.txt" not in entry_map:
            raise RuntimeError("Self-check failed: manifest.json or LICENSE.txt missing from zip")

        license_text = zf.read("LICENSE.txt").decode("utf-8").strip()
        if "MIT License" not in license_text:
            raise RuntimeError("Self-check failed: LICENSE.txt missing MIT License notice")

        manifest = json.loads(zf.read("manifest.json").decode("utf-8"))
        if manifest.get("schemaVersion") != 1:
            raise RuntimeError("Self-check failed: manifest schemaVersion != 1")
        if manifest.get("packVersion") != release_doc.get("packVersion"):
            raise RuntimeError("Self-check failed: manifest/release packVersion mismatch")
        items = manifest.get("items")
        if not isinstance(items, list) or len(items) != expected_case_count or manifest.get("caseCount") != len(items):
            raise RuntimeError("Self-check failed: manifest items count mismatch")

        expected_entries = {"manifest.json", "LICENSE.txt"}
        seen_ids: set[str] = set()
        for item in items:
            item_id = item.get("id")
            if not isinstance(item_id, str) or not item_id or item_id in seen_ids:
                raise RuntimeError(f"Self-check failed: invalid or duplicate item id {item_id!r}")
            seen_ids.add(item_id)
            if item.get("category") not in CANONICAL_CATEGORIES:
                raise RuntimeError(f"Self-check failed: invalid category {item.get('category')!r} for {item_id}")
            if item.get("aspectRatio") not in VALID_ASPECT_RATIOS:
                raise RuntimeError(f"Self-check failed: invalid aspectRatio {item.get('aspectRatio')!r} for {item_id}")

            thumb_file = item.get("thumbFile", "")
            orig_file = item.get("originalFile", "")
            if not MEDIA_FILENAME_RE.match(thumb_file) or not MEDIA_FILENAME_RE.match(orig_file):
                raise RuntimeError(f"Self-check failed: invalid media filenames for {item_id}")

            thumb_entry = f"thumbs/{thumb_file}"
            orig_entry = f"originals/{orig_file}"
            if thumb_entry not in entry_map or orig_entry not in entry_map:
                raise RuntimeError(f"Self-check failed: missing thumb/original entry for {item_id}")
            expected_entries.add(thumb_entry)
            expected_entries.add(orig_entry)

            tw, th = validate_webp_bytes(zf.read(thumb_entry), thumb_entry)
            ow, oh = validate_webp_bytes(zf.read(orig_entry), orig_entry)
            if (tw, th) != (item.get("thumbWidth"), item.get("thumbHeight")):
                raise RuntimeError(f"Self-check failed: thumb dimensions mismatch for {item_id}")
            if (ow, oh) != (item.get("naturalWidth"), item.get("naturalHeight")):
                raise RuntimeError(f"Self-check failed: natural dimensions mismatch for {item_id}")

        extra_entries = set(entry_map.keys()) - expected_entries
        if extra_entries:
            raise RuntimeError(f"Self-check failed: unexpected extra entries in zip: {sorted(extra_entries)[:5]}")

    return {
        "zipBytes": actual_size,
        "sha256": actual_sha,
        "thumbsBytes": thumbs_bytes,
        "originalsBytes": originals_bytes,
        "totalUncompressedBytes": total_uncompressed,
        "entryCount": len(expected_entries),
        "caseCount": expected_case_count,
    }


def shallow_clone_upstream(upstream_repo: str, dest_dir: Path) -> None:
    repo_url = f"https://github.com/{upstream_repo}.git"
    print(f"[clone] Shallow cloning {repo_url} -> {dest_dir} ...", flush=True)
    proc = subprocess.run(
        ["git", "clone", "--depth", "1", repo_url, str(dest_dir)],
        check=False,
    )
    if proc.returncode != 0:
        raise RuntimeError(f"git clone failed for {repo_url} (exit {proc.returncode})")


def build_arg_parser() -> argparse.ArgumentParser:
    default_version = datetime.now(timezone.utc).strftime("%Y.%m.%d")
    parser = argparse.ArgumentParser(
        description="Build Lingshu Desktop prompt template pack (.zip + prompt-templates-release.json)."
    )
    parser.add_argument(
        "--pack-version",
        default=default_version,
        help=f"Pack version tag used in zip filename and manifests (default: {default_version}).",
    )
    parser.add_argument(
        "--release-repo",
        default="",
        help="GitHub owner/repo hosting the Release (default: inferred from non-BeefTV git origin).",
    )
    parser.add_argument(
        "--release-tag",
        default=DEFAULT_RELEASE_TAG,
        help=f"Fixed Release tag name (default: {DEFAULT_RELEASE_TAG}).",
    )
    parser.add_argument(
        "--download-base-url",
        default="",
        help="Optional explicit base URL for downloadUrl (overrides --release-repo, useful for local E2E mock servers).",
    )
    parser.add_argument(
        "--upstream-repo",
        default=DEFAULT_UPSTREAM_REPO,
        help=f"Upstream prompt dataset GitHub repo (default: {DEFAULT_UPSTREAM_REPO}).",
    )
    parser.add_argument(
        "--upstream-ref",
        default="",
        help="Optional explicit upstream commit SHA (default: git rev-parse HEAD of --source-dir).",
    )
    parser.add_argument(
        "--source-dir",
        default="",
        help="Optional path to local clone of awesome-gpt-image-2. If omitted, shallow clones into a temp dir.",
    )
    parser.add_argument(
        "--out-dir",
        default=DEFAULT_OUT_DIR,
        help=f"Output directory for .zip and prompt-templates-release.json (default: {DEFAULT_OUT_DIR}).",
    )
    parser.add_argument("--thumb-width", type=int, default=DEFAULT_THUMB_WIDTH, help="Thumbnail max width in px (default: 600).")
    parser.add_argument("--thumb-quality", type=int, default=DEFAULT_THUMB_QUALITY, help="Thumbnail WebP quality 1-100 (default: 78).")
    parser.add_argument("--orig-quality", type=int, default=DEFAULT_ORIG_QUALITY, help="Original WebP quality 1-100 (default: 90).")
    parser.add_argument("--concurrency", type=int, default=DEFAULT_CONCURRENCY, help="Parallel image encoding workers (default: 6).")
    parser.add_argument("--notes", default="", help="Optional release notes string for prompt-templates-release.json.")
    parser.add_argument("--limit", type=int, default=0, help="Optional max cases to process (0 = all).")
    parser.add_argument(
        "--encoder",
        choices=("auto", "cwebp", "ffmpeg-libwebp", "ffmpeg-libvpx"),
        default="auto",
        help="WebP encoder backend (default: auto).",
    )
    return parser


def main(argv: list[str] | None = None) -> int:
    parser = build_arg_parser()
    args = parser.parse_args(argv)

    pack_version = args.pack_version.strip()
    if not PACK_VERSION_RE.match(pack_version):
        raise SystemExit(f"ERROR: Invalid --pack-version: {pack_version!r}")
    if args.thumb_width <= 0:
        raise SystemExit("ERROR: --thumb-width must be > 0")
    if not (1 <= args.thumb_quality <= 100) or not (1 <= args.orig_quality <= 100):
        raise SystemExit("ERROR: --thumb-quality and --orig-quality must be in 1..100")
    if args.concurrency <= 0:
        raise SystemExit("ERROR: --concurrency must be > 0")

    repo_root = Path(__file__).resolve().parent.parent
    release_repo = normalize_release_repo(args.release_repo) if args.release_repo.strip() else detect_origin_release_repo(repo_root)
    release_tag = args.release_tag.strip()
    if not release_tag:
        raise SystemExit("ERROR: --release-tag cannot be empty")

    encoder_kind, encoder_bin = detect_encoder(args.encoder)
    print(f"[init] Encoder: {encoder_kind} ({encoder_bin})", flush=True)

    with tempfile.TemporaryDirectory(prefix="lingshu-template-pack-build-") as temp_root_str:
        temp_root = Path(temp_root_str)
        if args.source_dir.strip():
            source_dir = Path(args.source_dir).expanduser().resolve()
            if not source_dir.is_dir():
                raise SystemExit(f"ERROR: --source-dir does not exist: {source_dir}")
        else:
            source_dir = temp_root / "upstream"
            shallow_clone_upstream(args.upstream_repo, source_dir)

        upstream_ref = resolve_upstream_ref(source_dir, args.upstream_ref)
        cases, unknown_categories = load_upstream_cases(source_dir, args.limit)
        if unknown_categories:
            print(
                f"[warn] Unmapped upstream categories defaulted to 'scene': {', '.join(unknown_categories)}",
                file=sys.stderr,
                flush=True,
            )

        print(
            f"[encode] Processing {len(cases)} cases (thumb <= {args.thumb_width}px q={args.thumb_quality}, "
            f"original q={args.orig_quality}, concurrency={args.concurrency}) ...",
            flush=True,
        )

        thumbs_dir = temp_root / "thumbs"
        originals_dir = temp_root / "originals"
        thumbs_dir.mkdir(parents=True, exist_ok=True)
        originals_dir.mkdir(parents=True, exist_ok=True)

        encoded_by_id: dict[str, EncodedCase] = {}
        completed = 0
        total = len(cases)
        with ThreadPoolExecutor(max_workers=args.concurrency) as pool:
            futures = {
                pool.submit(
                    encode_single_case,
                    case,
                    thumbs_dir,
                    originals_dir,
                    encoder_kind,
                    encoder_bin,
                    args.thumb_width,
                    args.thumb_quality,
                    args.orig_quality,
                ): case
                for case in cases
            }
            for future in as_completed(futures):
                encoded = future.result()
                encoded_by_id[encoded.case.item_id] = encoded
                completed += 1
                if completed % 50 == 0 or completed == total:
                    print(f"[encode] {completed}/{total} completed", flush=True)

        # Preserve deterministic case order matching source cases.json
        ordered_encoded = [encoded_by_id[case.item_id] for case in cases]
        now_iso = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")

        manifest_items: list[dict[str, object]] = []
        for enc in ordered_encoded:
            item: dict[str, object] = {
                "id": enc.case.item_id,
                "caseNumber": enc.case.case_number,
                "title": enc.case.title,
                "prompt": enc.case.prompt,
                "category": enc.case.category,
                "tags": enc.case.tags,
                "featured": enc.case.featured,
                "thumbFile": enc.case.file_name,
                "originalFile": enc.case.file_name,
                "thumbWidth": enc.thumb_width,
                "thumbHeight": enc.thumb_height,
                "naturalWidth": enc.natural_width,
                "naturalHeight": enc.natural_height,
                "aspectRatio": enc.aspect_ratio,
            }
            if enc.case.source_label:
                item["sourceLabel"] = enc.case.source_label
            if enc.case.source_url:
                item["sourceUrl"] = enc.case.source_url
            manifest_items.append(item)

        manifest_doc: dict[str, object] = {
            "schemaVersion": 1,
            "packVersion": pack_version,
            "upstreamRepo": args.upstream_repo,
            "upstreamRef": upstream_ref,
            "generatedAt": now_iso,
            "caseCount": len(manifest_items),
            "items": manifest_items,
        }
        manifest_bytes = (json.dumps(manifest_doc, ensure_ascii=False, indent=2) + "\n").encode("utf-8")
        license_bytes = build_license_text(source_dir, args.upstream_repo, upstream_ref).encode("utf-8")

        out_dir = Path(args.out_dir).expanduser().resolve()
        out_dir.mkdir(parents=True, exist_ok=True)
        zip_name = f"lingshu-prompt-templates-v{pack_version}.zip"
        zip_path = out_dir / zip_name
        zip_tmp = out_dir / f".{zip_name}.tmp.{os.getpid()}"

        print(f"[pack] Writing ZIP_STORED archive -> {zip_path} ...", flush=True)
        try:
            with zipfile.ZipFile(zip_tmp, "w", compression=zipfile.ZIP_STORED) as zf:
                zf.writestr("manifest.json", manifest_bytes)
                zf.writestr("LICENSE.txt", license_bytes)
                for enc in ordered_encoded:
                    zf.write(enc.thumb_path, arcname=f"thumbs/{enc.case.file_name}")
                for enc in ordered_encoded:
                    zf.write(enc.original_path, arcname=f"originals/{enc.case.file_name}")
            os.replace(zip_tmp, zip_path)
        finally:
            if zip_tmp.exists():
                zip_tmp.unlink()

        zip_size = zip_path.stat().st_size
        zip_sha256 = sha256_file(zip_path)

        if args.download_base_url.strip():
            download_url = f"{args.download_base_url.strip().rstrip('/')}/{zip_name}"
        elif release_repo:
            download_url = f"https://github.com/{release_repo}/releases/download/{release_tag}/{zip_name}"
        else:
            download_url = ""
            print(
                "[note] No --release-repo, --download-base-url, or non-BeefTV git origin configured; "
                "downloadUrl left empty in prompt-templates-release.json.",
                flush=True,
            )

        notes = args.notes.strip() or (
            f"收录 {len(manifest_items)} 条高质量生图提示词模板，含缩略图与原分辨率高清图。"
        )
        release_doc = {
            "schemaVersion": 1,
            "packVersion": pack_version,
            "upstreamRepo": args.upstream_repo,
            "upstreamRef": upstream_ref,
            "caseCount": len(manifest_items),
            "zipFileName": zip_name,
            "downloadUrl": download_url,
            "sizeBytes": zip_size,
            "sha256": zip_sha256,
            "publishedAt": now_iso,
            "notes": notes,
        }
        release_json_path = out_dir / "prompt-templates-release.json"
        release_tmp = out_dir / f".prompt-templates-release.json.tmp.{os.getpid()}"
        try:
            release_tmp.write_text(
                json.dumps(release_doc, ensure_ascii=False, indent=2) + "\n",
                encoding="utf-8",
            )
            os.replace(release_tmp, release_json_path)
        finally:
            if release_tmp.exists():
                release_tmp.unlink()

    print("[verify] Running built-in archive and manifest self-verification ...", flush=True)
    summary = verify_built_artifacts(zip_path, release_json_path, expected_case_count=len(manifest_items))
    mb = 1024 * 1024
    print(
        f"[done] Verified pack v{pack_version}: {summary['caseCount']} cases, "
        f"{summary['entryCount']} zip entries, "
        f"thumbs={summary['thumbsBytes'] / mb:.2f} MiB, "
        f"originals={summary['originalsBytes'] / mb:.2f} MiB, "
        f"zip={summary['zipBytes'] / mb:.2f} MiB",
        flush=True,
    )
    print(f"[done] SHA-256: {summary['sha256']}", flush=True)
    print(f"[done] Zip:     {zip_path}", flush=True)
    print(f"[done] Release: {release_json_path}", flush=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
