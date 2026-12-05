#!/usr/bin/env python3
"""Encode editor captures and pointer movements. Requires Pillow and FFmpeg with libx264."""

import argparse
from bisect import bisect_right
import json
import math
import os
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory

from PIL import Image, ImageDraw, ImageFilter


ROOT = Path(__file__).resolve().parents[2]
SCENES = ("table", "diagram", "search", "code", "notes")
SIZE = (960, 540)
FPS = 24


def pointer_stamp():
    # Keep a white keyline on the dark pointer so it reads over either code or paper.
    scale = 4
    mask = Image.new("L", (22 * scale, 29 * scale))
    path = [(3, 2), (3, 21), (8, 17), (12, 25), (16, 23), (12, 15), (20, 15)]
    path = [(x * scale, y * scale) for x, y in path]
    ImageDraw.Draw(mask).polygon(path, fill=255)
    stamp = Image.new("RGBA", mask.size)
    shadow = mask.filter(ImageFilter.GaussianBlur(scale)).point(lambda value: value // 4)
    stamp.paste((0, 0, 0, 255), (0, scale), shadow)
    pen = ImageDraw.Draw(stamp)
    pen.polygon(path, fill=(40, 44, 48, 255))
    pen.line(path + path[:1], fill=(255, 255, 255, 255), width=scale, joint="curve")
    return stamp.resize((22, 29), Image.Resampling.LANCZOS)


def point(event):
    pos = event.get("cursor")
    if pos is None:
        return None
    if isinstance(pos, dict):
        pos = (pos["x"], pos["y"])
    x, y = map(float, pos)
    if not (0 <= x <= SIZE[0] and 0 <= y <= SIZE[1]):
        raise ValueError(f"Pointer outside the editor: {pos}")
    return x, y


def point_at(events, index, time):
    start = point(events[index])
    if start is None or index + 1 == len(events):
        return start
    end = point(events[index + 1])
    if end is None:
        return start
    # The pointer arrives when the captured control changes state. Hold the
    # previous target briefly so a long pause doesn't become slow cursor drift.
    arrives = events[index + 1]["time"]
    travel = min(arrives - events[index]["time"], 0.18 + math.dist(start, end) / 890, 0.62)
    progress = max(0, 1 - (arrives - time) / travel)
    eased = progress ** 2 * (3 - 2 * progress)
    return tuple(a + (b - a) * eased for a, b in zip(start, end))


def paint_click(frame, where, elapsed):
    progress = elapsed / 0.35
    diameter = 44
    scale = 3
    badge = Image.new("RGBA", (diameter * scale, diameter * scale))
    pen = ImageDraw.Draw(badge)
    r = (5 + 14 * (1 - (1 - progress) ** 2)) * scale
    center = diameter / 2 * scale
    pen.ellipse((center-r, center-r, center+r, center+r),
                outline=(35, 114, 213, round(175 * (1 - progress))), width=scale * 2)
    badge = badge.resize((diameter, diameter), Image.Resampling.LANCZOS)
    frame.paste(badge, tuple(round(v - diameter / 2) for v in where), badge)


def encode(scene, args):
    folder = args.frames / scene
    events = json.loads((folder / "manifest.json").read_text())
    times = [event["time"] for event in events]
    if not times or times[0] != 0 or any(a >= b for a, b in zip(times, times[1:])):
        raise ValueError(f"{scene}: timeline must start at zero and advance strictly")
    duration = events[-1].get("duration", times[-1] + 1)
    if duration <= times[-1]:
        raise ValueError(f"{scene}: end the clip after the final captured operation")
    captures = []
    for index in range(len(events)):
        with Image.open(folder / f"{index}.png") as image:
            if image.size not in (SIZE, (SIZE[0] * 2, SIZE[1] * 2)):
                raise ValueError(f"{scene}/{index}: unexpected size {image.size}")
            captures.append(image.convert("RGB").resize(SIZE, Image.Resampling.LANCZOS))
    stamp = pointer_stamp()
    clicks = [(event["time"], point(event)) for event in events if event.get("click") and point(event)]
    args.output.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(dir=args.output) as temporary:
        video = Path(temporary) / f"{scene}.mp4"
        poster = video.with_suffix(".webp")
        command = [args.ffmpeg, "-nostdin", "-v", "error", "-f", "rawvideo", "-pixel_format", "rgb24",
                   "-video_size", f"{SIZE[0]}x{SIZE[1]}", "-framerate", str(FPS), "-i", "pipe:0",
                   "-an", "-c:v", "libx264", "-preset", "medium", "-crf", "19",
                   "-vf", "scale=out_color_matrix=bt709:out_range=tv,format=yuv420p",
                   "-color_primaries", "bt709", "-color_trc", "bt709", "-colorspace", "bt709",
                   "-movflags", "+faststart", str(video)]
        with subprocess.Popen(command, stdin=subprocess.PIPE) as encoder:
            try:
                for number in range(math.ceil(duration * FPS)):
                    time = number / FPS
                    index = bisect_right(times, time) - 1
                    frame = captures[index].copy()
                    for clicked_at, where in clicks:
                        if 0 <= time - clicked_at < 0.35:
                            paint_click(frame, where, time - clicked_at)
                    position = point_at(events, index, time)
                    if position:
                        x, y = position
                        frame.paste(stamp, (round(x) - 3, round(y) - 2), stamp)
                    encoder.stdin.write(frame.tobytes())
            finally:
                encoder.stdin.close()
            if encoder.wait() != 0:
                raise RuntimeError(f"FFmpeg failed to encode {scene}")
        selected = next((i for i, e in enumerate(events) if e.get("poster")), len(events) - 1)
        captures[selected].save(poster, lossless=True, method=6)
        subprocess.run([args.ffmpeg, "-v", "error", "-xerror", "-i", str(video),
                        "-f", "null", "-"], check=True)
        for output in (video, poster):
            os.replace(output, args.output / output.name)
        if scene == "diagram":
            with Image.open(folder / "window.png") as window:
                preview = Path(temporary) / "diagram-window.webp"
                window.convert("RGB").resize((1768, 1224), Image.Resampling.LANCZOS).save(preview, "WEBP", quality=94, method=6)
                os.replace(preview, args.output.parent / "diagram.webp")
    print(f"{scene}: {duration:.2f}s, {SIZE[0]}×{SIZE[1]}, {FPS} fps")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("scenes", nargs="*", default=list(SCENES))
    parser.add_argument("--frames", type=Path, default=ROOT / ".build/site-films/frames")
    parser.add_argument("--output", type=Path, default=ROOT / "docs/assets/demos")
    parser.add_argument("--ffmpeg", default=os.environ.get("FFMPEG", "ffmpeg"))
    arguments = parser.parse_args()
    for scene_name in arguments.scenes:
        if scene_name not in SCENES:
            parser.error(f"unknown scene: {scene_name}")
        encode(scene_name, arguments)
