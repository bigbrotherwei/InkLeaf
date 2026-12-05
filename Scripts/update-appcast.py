#!/usr/bin/env python3
"""Generate a Sparkle item for the DMG of a published GitHub desktop release."""
import argparse
import base64
import datetime
from email.utils import format_datetime
import json
from pathlib import Path
import plistlib
import re
from xml.dom import minidom

from appcast import Appcast, SPARKLE
from release_version import release_slug, release_title
from release_notes import NOTES_DIR, read_notes, set_description


def signed_enclosure(doc, asset, proof_path):
    proof = json.loads(proof_path.read_bytes())
    if not isinstance(proof, dict):
        raise ValueError("Expected a JSON object containing the DMG signature, length and SHA-256")
    digest = proof.get("sha256")
    if (not isinstance(digest, str) or not re.fullmatch(r"[a-fA-F0-9]{64}", digest)
            or asset.get("digest") != "sha256:" + digest.lower()):
        raise ValueError("The signed DMG's SHA-256 differs from the published asset")
    if type(proof.get("length")) is not int or proof["length"] != asset["size"]:
        raise ValueError("The signed DMG's length differs from the published asset")
    signature = proof.get("signature")
    if not isinstance(signature, str):
        raise ValueError("Missing DMG Ed25519 signature")
    raw = base64.b64decode(signature, validate=True)
    if len(raw) != 64 or base64.b64encode(raw).decode("ascii") != signature:
        raise ValueError("Invalid DMG Ed25519 signature")
    enclosure = doc.createElement("enclosure")
    enclosure.setAttribute("url", asset["browser_download_url"])
    enclosure.setAttribute("length", str(asset["size"]))
    enclosure.setAttribute("type", "application/octet-stream")
    enclosure.setAttributeNS(SPARKLE, "sparkle:edSignature", signature)
    return enclosure


def release_item(release, info, repository, signature_file=None, *, notes=None):
    version, build = info["CFBundleShortVersionString"], info["CFBundleVersion"]
    minimum = info["LSMinimumSystemVersion"]
    if not re.fullmatch(r"\d+(?:\.\d+){1,2}", version) or not re.fullmatch(r"[1-9][0-9]*", build) or not re.fullmatch(r"\d+(?:\.\d+)*", minimum):
        raise ValueError("Invalid version, build or minimum macOS version in Info.plist")
    if info.get("SURequireSignedFeed"):
        raise ValueError("The application's feed requires a private feed signature")
    slug = release_slug(version, build)
    tag = "v" + slug
    release_url = f"https://github.com/{repository}/releases/tag/{tag}"
    if release.get("draft") is not False or release.get("tag_name") != tag or release.get("html_url") != release_url:
        raise ValueError(f"Expected the published release {release_url}")
    name = f"InkLeaf-{slug}.dmg"
    download = f"https://github.com/{repository}/releases/download/{tag}/{name}"
    matches = [asset for asset in release.get("assets", []) if asset.get("name") == name]
    if len(matches) != 1:
        raise ValueError("Expected one versioned Mac DMG in the published release")
    asset = matches[0]
    if (asset.get("state") != "uploaded" or type(asset.get("size")) is not int or asset["size"] <= 0
            or asset.get("browser_download_url") != download):
        raise ValueError("The published Mac DMG is incomplete or has an unexpected URL")
    date = datetime.datetime.fromisoformat(release["published_at"].replace("Z", "+00:00"))
    if date.tzinfo is None:
        raise ValueError("Release timestamp must include a timezone")
    doc = minidom.Document()
    item = doc.createElement("item")
    item.setAttribute("data-inkleaf", "signed-dmg" if signature_file else "manual-download")
    for key, value in (("title", release_title(version, build)), ("sparkle:version", build),
                       ("sparkle:shortVersionString", version), ("sparkle:minimumSystemVersion", minimum),
                       ("pubDate", format_datetime(date.astimezone(datetime.timezone.utc), usegmt=True)),
                       ("link", download)):
        item.appendChild(doc.createTextNode("\n      "))
        node = doc.createElementNS(SPARKLE, key) if key.startswith("sparkle:") else doc.createElement(key)
        node.appendChild(doc.createTextNode(value))
        item.appendChild(node)
    item.appendChild(doc.createTextNode("\n      "))
    set_description(item, read_notes(tag) if notes is None else notes)
    if signature_file:
        item.appendChild(doc.createTextNode("\n      "))
        item.appendChild(signed_enclosure(doc, asset, signature_file))
    item.appendChild(doc.createTextNode("\n    "))
    return item


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repository", required=True)
    parser.add_argument("--release-json", required=True, type=Path)
    parser.add_argument("--notes-dir", type=Path, default=NOTES_DIR)
    parser.add_argument("--signature-file", type=Path, help="JSON proof for the signed DMG with signature, length, sha256")
    parser.add_argument("--info-plist", type=Path, default=Path("Info.plist"))
    parser.add_argument("--appcast", required=True, type=Path)
    parser.add_argument("--check", action="store_true", help="Verify the item in an existing feed without writing it")
    args = parser.parse_args()
    release = json.loads(args.release_json.read_bytes())
    item = release_item(release, plistlib.loads(args.info_plist.read_bytes()), args.repository, args.signature_file,
                        notes=read_notes(release["tag_name"], args.notes_dir))
    feed = Appcast(args.appcast.read_bytes())
    if feed.put(item):
        if args.check:
            raise SystemExit("This release is missing from the published feed")
        args.appcast.write_bytes(feed.xml())


if __name__ == "__main__":
    main()
