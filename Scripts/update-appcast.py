#!/usr/bin/env python3
"""Publishable informational Sparkle item for an already public GitHub desktop release."""
import argparse
import datetime
from email.utils import format_datetime
import json
from pathlib import Path
import plistlib
import re
from xml.dom import minidom

from appcast import Appcast, SPARKLE


def informational_item(release, info, repository):
    version, build = info["CFBundleShortVersionString"], info["CFBundleVersion"]
    minimum = info["LSMinimumSystemVersion"]
    if not re.fullmatch(r"\d+(?:\.\d+){1,2}", version) or not re.fullmatch(r"[1-9][0-9]*", build) or not re.fullmatch(r"\d+(?:\.\d+)*", minimum):
        raise ValueError("Invalid version, build or minimum macOS version in Info.plist")
    if info.get("SURequireSignedFeed"):
        raise ValueError("The application's feed requires a private feed signature")
    tag = f"v{version}-{build}"
    release_url = f"https://github.com/{repository}/releases/tag/{tag}"
    if release.get("draft") is not False or release.get("tag_name") != tag or release.get("html_url") != release_url:
        raise ValueError(f"Expected the published release {release_url}")
    name = f"InkLeaf-{version}-{build}.dmg"
    download = f"https://github.com/{repository}/releases/download/{tag}/{name}"
    if not any(asset.get("name") == name and asset.get("state") == "uploaded" and asset.get("size", 0) > 0
               and asset.get("browser_download_url") == download for asset in release.get("assets", [])):
        raise ValueError("The published release is missing its versioned Mac DMG")
    date = datetime.datetime.fromisoformat(release["published_at"].replace("Z", "+00:00"))
    if date.tzinfo is None:
        raise ValueError("Release timestamp must include a timezone")
    doc = minidom.Document()
    item = doc.createElement("item")
    item.setAttribute("data-inkleaf", "manual-download")
    for key, value in (("title", f"轻页 {version}（构建 {build}）"), ("sparkle:version", build),
                       ("sparkle:shortVersionString", version), ("sparkle:minimumSystemVersion", minimum),
                       ("pubDate", format_datetime(date.astimezone(datetime.timezone.utc), usegmt=True)),
                       ("description", "打开下载链接获取此版本的 Mac 安装包，然后将轻页拖入「应用程序」。"),
                       ("link", download)):
        item.appendChild(doc.createTextNode("\n      "))
        node = doc.createElementNS(SPARKLE, key) if key.startswith("sparkle:") else doc.createElement(key)
        node.appendChild(doc.createTextNode(value))
        item.appendChild(node)
    item.appendChild(doc.createTextNode("\n    "))
    return item


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repository", required=True)
    parser.add_argument("--release-json", required=True, type=Path)
    parser.add_argument("--info-plist", type=Path, default=Path("Info.plist"))
    parser.add_argument("--appcast", required=True, type=Path)
    parser.add_argument("--check", action="store_true", help="Verify the item in an existing feed without writing it")
    args = parser.parse_args()
    item = informational_item(json.loads(args.release_json.read_bytes()), plistlib.loads(args.info_plist.read_bytes()), args.repository)
    feed = Appcast(args.appcast.read_bytes())
    if feed.put(item):
        if args.check:
            raise SystemExit("This release is missing from the published feed")
        args.appcast.write_bytes(feed.xml())


if __name__ == "__main__":
    main()
