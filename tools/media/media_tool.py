"""Convert a local media file, or publish a downloadable original for a YouTube link."""
from __future__ import annotations

import argparse
import functools
import hashlib
import http.server
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
from urllib.parse import parse_qs, urlsplit

ROOT = Path(__file__).resolve().parent
VIDEO_ID = re.compile(r"[a-zA-Z0-9_-]{11}")
YT_HOSTS = {"youtube.com", "www.youtube.com", "m.youtube.com", "music.youtube.com"}


def youtube_id(value: str) -> str:
    value = value.strip()
    url = urlsplit(value if "://" in value else "https://" + value)
    if url.scheme not in ("https", "http") or url.username or url.password or url.port:
        raise ValueError("올바른 유튜브 영상 주소를 넣어 주세요.")
    path = url.path.strip("/").split("/")
    identity = ""
    if url.hostname in {"youtu.be", "www.youtu.be"} and len(path) == 1:
        identity = path[0]
    elif url.hostname in YT_HOSTS:
        if path == ["watch"]:
            values = parse_qs(url.query).get("v", [])
            identity = values[0] if len(values) == 1 else ""
        elif len(path) == 2 and path[0] in ("shorts", "embed", "live"):
            identity = path[1]
    if not VIDEO_ID.fullmatch(identity):
        raise ValueError("일반 영상, Shorts 또는 youtu.be 영상 주소가 필요합니다.")
    return identity


def run_media(command: str, args: list[str]) -> str:
    if not shutil.which(command):
        raise ValueError(f"{command} 실행 파일이 필요합니다. FFmpeg를 설치하고 PATH에 추가하세요.")
    result = subprocess.run([command, "-v", "error", *args], capture_output=True, text=True,
                            errors="replace", check=False)
    if result.returncode:
        raise ValueError(result.stderr.strip() or f"{command} 처리에 실패했습니다.")
    return result.stdout


def local_file(path: Path) -> Path:
    path = path.expanduser().resolve(strict=True)
    if not path.is_file():
        raise ValueError("원본 미디어 파일을 선택해 주세요.")
    return path


def make_mp3(source: Path, output: Path, title: str = "", credit: str = "", reference: str = "") -> None:
    args = ["-nostdin", "-y", "-protocol_whitelist", "file,pipe", "-i", str(source),
            "-map", "0:a:0", "-vn", "-map_metadata", "-1", "-c:a", "libmp3lame",
            "-b:a", "192k", "-ar", "44100", "-ac", "2", "-id3v2_version", "3"]
    for name, value in [("title", title), ("copyright", credit), ("comment", reference)]:
        if value:
            args.extend(["-metadata", f"{name}={value}"])
    run_media("ffmpeg", [*args, "-f", "mp3", str(output)])


def convert(args) -> None:
    source = local_file(args.file)
    dest = (args.output or source.with_suffix(".mp3")).expanduser().resolve()
    if dest == source or dest.suffix.lower() != ".mp3":
        raise ValueError("원본과 다른 .mp3 출력 경로를 지정하세요.")
    dest.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=dest.parent) as temp:
        ready = Path(temp) / "audio.mp3"
        make_mp3(source, ready, source.stem)
        if args.replace:
            os.replace(ready, dest)
        else:
            # Linking is atomic and fails if another job created this output.
            os.link(ready, dest)
    print(dest)


def digest(path: Path) -> str:
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()[:20]


def register(args) -> None:
    identity = youtube_id(args.url)
    source = local_file(args.file)
    if source.suffix.lower() != ".mp4" or not args.title.strip():
        raise ValueError("공개할 MP4 파일과 영상 제목이 필요합니다.")
    if args.credit_url:
        link = urlsplit(args.credit_url)
        if link.scheme != "https" or not link.netloc or link.username or link.password:
            raise ValueError("출처는 https 주소로 지정하세요.")
    info = json.loads(run_media("ffprobe", ["-protocol_whitelist", "file,pipe", "-show_format",
                                            "-show_streams", "-of", "json", str(source)]))
    streams = info["streams"]
    if ("mp4" not in info["format"]["format_name"].split(",") or
            not any(s["codec_type"] == "video" and not s.get("disposition", {}).get("attached_pic") for s in streams) or
            not any(s["codec_type"] == "audio" for s in streams)):
        raise ValueError("영상 트랙과 오디오 트랙이 있는 MP4를 지정하세요.")
    for folder in ("media", "entries"):
        (ROOT / folder).mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(dir=ROOT) as temp:
        work = Path(temp)
        video, audio = work / "original.mp4", work / "audio.mp3"
        shutil.copyfile(source, video)
        make_mp3(video, audio, args.title.strip(), args.credit, args.credit_url)
        entry = {"title": args.title.strip(), "credit": args.credit, "creditUrl": args.credit_url,
                 "seconds": round(float(info["format"]["duration"]), 2)}
        for label, asset in [("video", video), ("audio", audio)]:
            key = f"media/{identity}-{digest(asset)}{asset.suffix}"
            entry[label] = key
            entry[label + "Bytes"] = asset.stat().st_size
            os.replace(asset, ROOT / key)
        manifest = work / "entry.json"
        manifest.write_text(json.dumps(entry, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        # Publish metadata last. Existing visitors can finish downloads of older versions.
        os.replace(manifest, ROOT / "entries" / f"{identity}.json")
    print(f"등록 완료 · {identity} · {args.title}")


def serve(args) -> None:
    handler = functools.partial(http.server.SimpleHTTPRequestHandler, directory=str(ROOT))
    with http.server.ThreadingHTTPServer((args.host, args.port), handler) as server:
        print(f"http://{args.host}:{server.server_port}/", flush=True)
        server.serve_forever()


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(required=True)
    convert_cmd = sub.add_parser("convert", help="기기의 미디어 파일을 192 kbps MP3로 변환")
    convert_cmd.add_argument("file", type=Path)
    convert_cmd.add_argument("output", type=Path, nargs="?")
    convert_cmd.add_argument("--replace", action="store_true", help="기존 출력 MP3 교체")
    convert_cmd.set_defaults(action=convert)
    reg = sub.add_parser("register", help="배포할 수 있는 MP4와 MP3를 영상 주소에 연결")
    reg.add_argument("url")
    reg.add_argument("file", type=Path)
    reg.add_argument("--title", required=True)
    reg.add_argument("--credit", default="")
    reg.add_argument("--credit-url", default="")
    reg.set_defaults(action=register)
    web = sub.add_parser("serve", help="이 도구를 로컬 HTTP에서 열기")
    web.add_argument("--port", type=int, default=8000)
    web.add_argument("--host", default="127.0.0.1")
    web.set_defaults(action=serve)
    args = parser.parse_args()
    try:
        args.action(args)
    except (OSError, ValueError, subprocess.SubprocessError) as exc:
        parser.exit(1, f"{exc}\n")
    except KeyboardInterrupt:
        return


if __name__ == "__main__":
    main()
