"""Validate a published desktop release and update the pinned download links."""
import argparse
import base64
import json
from pathlib import Path
import re


SUFFIXES = (".dmg", "-windows-x64.zip", "-linux-amd64.deb")
FILES = ("README.md", "docs/index.html")
VERSION = r"[0-9]+\.[0-9]+\.[0-9]+"


def version_key(version):
    if not re.fullmatch(VERSION, version):
        raise ValueError(f"Invalid release version: {version}")
    return tuple(map(int, version.split(".")))


def installer_urls(repository, version):
    prefix = f"https://github.com/{repository}/releases/download/v{version}/InkLeaf-{version}"
    return [prefix + suffix for suffix in SUFFIXES]


def manifest(repository, tag, release):
    version_key(tag[1:])
    if not tag.startswith("v") or release["tag_name"] != tag or release["draft"] or not release["published_at"]:
        raise ValueError(f"{tag} is not a published release")
    for url in installer_urls(repository, tag[1:]):
        name = url.rsplit("/", 1)[1]
        matches = [a for a in release["assets"] if a["name"] == name]
        if len(matches) != 1:
            raise ValueError(f"Expected one asset named {name}")
        asset = matches[0]
        if (asset["state"] != "uploaded" or asset["browser_download_url"] != url
                or asset["size"] <= 0 or not re.fullmatch(r"sha256:[a-f0-9]{64}", asset["digest"] or "")):
            raise ValueError(f"Unexpected download metadata for {name}")
        yield url, asset["size"], asset["digest"][7:]


def pinned_version(text, repository):
    prefix = re.escape(f"https://github.com/{repository}/releases/download/v")
    versions = re.findall(prefix + rf"({VERSION})/InkLeaf-\1\.dmg", text)
    if len(versions) != 1:
        raise ValueError("Expected one primary Mac installer link")
    return versions[0]


def replace_once(text, old, new):
    if text.count(old) != 1:
        raise ValueError(f"Missing or ambiguous download field: {old}")
    return text.replace(old, new, 1)


def render(path, text, repository, old, version, preview):
    for before, after in zip(installer_urls(repository, old), installer_urls(repository, version)):
        text = replace_once(text, before, after)
    if path == "README.md":
        for pattern in ('href="#下载与安装">下载 {}<', '| {} 安装包 |', 'sudo apt install ./InkLeaf-{}-linux-amd64.deb'):
            text = replace_once(text, pattern.format(old), pattern.format(version))
    else:
        status = re.findall(r'<span id="release-note" role="status">((?:测试版|正式版) ' + re.escape(old) + r')</span>', text)
        if len(status) != 1:
            raise ValueError("Missing or ambiguous homepage version label")
        prefix = '<span id="release-note" role="status">'
        text = replace_once(text, prefix + status[0] + "</span>", prefix + ("测试版 " if preview else "正式版 ") + version + "</span>")
    return text


def changes(directory, repository, tag, preview):
    result = []
    for path in FILES:
        text = (directory / path).read_text(encoding="utf-8")
        pinned = pinned_version(text, repository)
        if version_key(pinned) > version_key(tag[1:]):
            raise SystemExit(3)  # A newer release already owns the public downloads.
        updated = render(path, text, repository, pinned, tag[1:], preview)
        if updated != text:
            result.append({"path": path, "contents": base64.b64encode(updated.encode()).decode("ascii")})
    return result


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("mode", choices=("manifest", "changes", "live"))
    p.add_argument("repository")
    p.add_argument("tag")
    p.add_argument("release", type=Path)
    p.add_argument("path", type=Path, nargs="?")
    args = p.parse_args()
    release = json.loads(args.release.read_text())
    assets = list(manifest(args.repository, args.tag, release))
    if args.mode == "manifest":
        for record in assets:
            print(*record, sep="\t")
    elif args.mode == "changes":
        print(json.dumps(changes(args.path, args.repository, args.tag, release["prerelease"])))
    else:
        page = args.path.read_text(encoding="utf-8")
        current = pinned_version(page, args.repository)
        if version_key(current) < version_key(args.tag[1:]):
            raise SystemExit(1)
        # A newer publication may have completed while this Pages build was queued.
        complete = all(url in page for url in installer_urls(args.repository, current))
        if current == args.tag[1:]:
            complete = complete and render(FILES[1], page, args.repository, current, current, release["prerelease"]) == page
        if not complete:
            raise SystemExit(1)


if __name__ == "__main__":
    main()
