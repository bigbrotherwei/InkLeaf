#!/usr/bin/env python3
"""Prepare and verify InkLeaf's three GitHub Release assets on macOS."""
import argparse
import base64
import binascii
import ipaddress
import os
from pathlib import Path
import plistlib
import re
import subprocess
import sys
import tempfile
from urllib.parse import urlsplit
import xml.etree.ElementTree as ET
from appcast import Appcast, build_of, elements
from release_version import release_slug
from release_notes import NOTES_DIR, notes_html, read_notes

ROOT = Path(__file__).resolve().parents[1]
SPARKLE_NS = "{http://www.andymatuschak.org/xml-namespaces/sparkle}"


def require(condition, message):
    if not condition:
        raise ValueError(message)


def run(*args, **kwargs):
    return subprocess.run([str(arg) for arg in args], check=True, **kwargs)


def https_feed(value):
    url = urlsplit(value)
    host = url.hostname or ""
    require(url.scheme == "https" and url.port != 0 and "." in host and url.path.strip("/") and
            not url.username and not url.password and not url.fragment and
            not re.search(r"[\s<>\\]", value),
            "Feed must be a public HTTPS URL with a path and no embedded credentials.")
    require(host not in {"example.com", "example.org", "example.net", "localhost"} and
            not host.endswith((".example.com", ".example.org", ".example.net", ".example", ".invalid", ".test", ".localhost", ".local")),
            "Replace the placeholder or local feed host with your published host.")
    try:
        ip = ipaddress.ip_address(host)
    except ValueError:
        return value
    require(ip.is_global, "The feed IP must be publicly routable.")
    return value


def build_number(value):
    require(re.fullmatch(r"[1-9][0-9]*", value or ""), "Expected a positive integer build number.")
    return int(value)


def read_items(path):
    root = ET.parse(path).getroot()
    items = root.findall("./channel/item")
    require(root.tag == "rss" and items, f"No RSS update items in {path}.")
    return items


def item_value(item, name):
    tag = SPARKLE_NS + name
    enclosure = item.find("enclosure")
    return item.findtext(tag) or (enclosure.get(tag) if enclosure is not None else None)


def prepare(args):
    repo = args.repository
    require(re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9-]*/[a-zA-Z0-9_][a-zA-Z0-9_.-]*", repo) and
            repo.lower() not in {"owner/repo", "owner/repository"},
            "Provide the release repository as OWNER/REPOSITORY.")
    owner, project = repo.split("/")
    site = f"https://{owner.lower()}.github.io"
    default_feed = f"{site}/appcast.xml" if project.lower() == f"{owner.lower()}.github.io" else f"{site}/{project}/appcast.xml"
    feed = https_feed(args.feed_url or default_feed)
    app = args.app.resolve()
    require(app.name == "轻页.app", "Choose the built bundle named 轻页.app.")
    if args.ed_key_file and args.ed_key_file != "-":
        require(app not in Path(args.ed_key_file).resolve().parents, "The signing key must be outside the archived app.")
    with (app / "Contents/Info.plist").open("rb") as source:
        info = plistlib.load(source)
    require(info.get("CFBundleIdentifier") == "local.inkleaf.editor", "Unexpected application bundle identifier.")
    version = info.get("CFBundleShortVersionString", "")
    require(re.fullmatch(r"[0-9]+(?:\.[0-9]+){0,2}", version), "Expected a numeric marketing version, e.g. 1.2.0.")
    build = build_number(info.get("CFBundleVersion"))
    require(info.get("SUFeedURL") == feed, "The built app's SUFeedURL differs from the intended release feed.")
    key = info.get("SUPublicEDKey", "")
    require(isinstance(key, str) and len(base64.b64decode(key, validate=True)) == 32,
            "Missing or invalid SUPublicEDKey in the app.")
    framework = app / "Contents/Frameworks/Sparkle.framework/Sparkle"
    require(framework.is_file(), "No embedded Sparkle framework.")
    binary = app / "Contents/MacOS" / info["CFBundleExecutable"]
    for executable in (binary, framework):
        slices = run("/usr/bin/lipo", "-archs", executable, capture_output=True, text=True).stdout.split()
        require({"arm64", "x86_64"} <= set(slices), f"Missing universal architecture in {executable.name}.")
    linked = run("/usr/bin/otool", "-L", binary, capture_output=True, text=True).stdout
    require("@rpath/Sparkle.framework/" in linked, "The app executable does not link to Sparkle.")
    run("/usr/bin/codesign", "--verify", "--deep", "--strict", app)
    if not args.test_build:
        signature = run("/usr/bin/codesign", "-dvv", app, capture_output=True, text=True).stderr
        require("Authority=Developer ID Application:" in signature and re.search(r"flags=0x[0-9a-f]+\([^)]*\bruntime\b", signature),
                "Production builds must use a Developer ID Application signature and hardened runtime. "
                "Use --test-build only for an explicitly identified test release.")
        run("/usr/bin/codesign", "--verify", "--strict",
            "-R=anchor apple generic and certificate leaf[field.1.2.840.113635.100.6.1.13] exists", app)
        run("/usr/bin/xcrun", "stapler", "validate", app)
    history = Appcast(args.previous_appcast.read_bytes()) if args.previous_appcast else None
    if history:
        previous = max((build_of(item) for item in history.items), default=0)
        signed = max((build_of(item) for item in history.items if elements(item, "enclosure")), default=0)
        require(build >= previous and build > signed, f"Build {build} must exceed the last downloadable build ({signed}) and cannot precede build {previous}.")

    slug = release_slug(version, build)
    tag = "v" + slug
    description = notes_html(read_notes(tag, args.notes_dir))
    archive_name = f"InkLeaf-{slug}.zip"
    prefix = f"https://github.com/{repo}/releases/download/{tag}/"
    out = (args.output or ROOT / ".build" / "releases" / tag).resolve()
    require(app not in out.parents and out != app, "Place the release output outside the archived app.")
    require(not out.exists() or (out.is_dir() and not any(out.iterdir())), f"Output directory must be new or empty: {out}")
    out.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix=".inkleaf-release-", dir=out.parent) as temp:
        stage = Path(temp)
        archives = stage / "archives"
        archives.mkdir()
        archive = archives / archive_name
        archive.with_suffix(".html").write_text(description, encoding="utf-8")
        run("/usr/bin/ditto", "-c", "-k", "--sequesterRsrc", "--keepParent", app, archive)
        sdk_bin = args.sparkle_bin
        if sdk_bin is None:
            sdk = run(ROOT / "Dependencies/fetch-sparkle.sh", capture_output=True, text=True).stdout.strip()
            sdk_bin = Path(sdk) / "bin"
        signer = sdk_bin / "generate_appcast"
        credentials = ["--ed-key-file", args.ed_key_file] if args.ed_key_file else ["--account", args.account]
        run(signer, *credentials, "--maximum-deltas", "0", "--embed-release-notes", "--download-url-prefix", prefix,
            "-o", archives / "appcast.xml", archives)
        feed_path = archives / "appcast.xml"
        items = read_items(feed_path)
        require(len(items) == 1 and item_value(items[0], "version") == str(build) and
                item_value(items[0], "shortVersionString") == version, "Generated feed version differs from the app.")
        require(items[0].findtext("description", "").strip() == description and
                items[0].find(SPARKLE_NS + "releaseNotesLink") is None, "Release notes were not embedded in the feed.")
        enclosure = items[0].find("enclosure")
        require(enclosure is not None and enclosure.get("url") == prefix + archive_name and
                enclosure.get("length") == str(archive.stat().st_size), "Generated enclosure URL or length is incorrect.")
        ed_signature = enclosure.get(SPARKLE_NS + "edSignature", "")
        require(len(base64.b64decode(ed_signature, validate=True)) == 64, "The update archive lacks an Ed25519 signature.")
        run("/usr/bin/swift", str(ROOT / "Scripts/verify-update.swift"), key, archive, ed_signature)
        if history:
            history.put(Appcast(feed_path.read_bytes()).items[0])
            feed_path.write_bytes(history.xml())
        ready = stage / "ready"
        ready.mkdir()
        archive.rename(ready / archive_name)
        feed_path.rename(ready / "appcast.xml")
        os.link(ready / archive_name, ready / "InkLeaf-macOS.zip")
        # POSIX rename can atomically replace an empty destination directory.
        ready.rename(out)
    print(f"Verified build {build} for {feed}\nGitHub Release tag: {tag}\nPrepared assets: {out}")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--app", type=Path, default=ROOT / "轻页.app")
    parser.add_argument("--repository", required=True, help="GitHub OWNER/REPOSITORY")
    parser.add_argument("--feed-url", help="Published HTTPS feed URL; defaults to this repository's GitHub Pages.")
    parser.add_argument("--output", type=Path, help="New or empty asset directory; defaults to .build/releases/TAG.")
    parser.add_argument("--notes-dir", type=Path, default=NOTES_DIR, help="Directory of per-version release notes.")
    parser.add_argument("--sparkle-bin", type=Path, help="Override the official Sparkle tools pinned by this project.")
    auth = parser.add_mutually_exclusive_group()
    auth.add_argument("--ed-key-file", help="Sparkle private key file, or - for stdin.")
    auth.add_argument("--account", default="ed25519", help="Sparkle signing account in the macOS Keychain.")
    old = parser.add_mutually_exclusive_group(required=True)
    old.add_argument("--first-release", action="store_true", help="No feed has been published for this app yet.")
    old.add_argument("--previous-appcast", type=Path, help="Last published appcast for the build-number check.")
    parser.add_argument("--test-build", action="store_true", help="Allow an ad hoc signed test build.")
    try:
        prepare(parser.parse_args())
    except (OSError, ValueError, KeyError, binascii.Error, ET.ParseError, subprocess.CalledProcessError) as error:
        sys.exit(f"Release preparation failed: {error}")


if __name__ == "__main__":
    main()
