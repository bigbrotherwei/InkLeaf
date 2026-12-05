#!/usr/bin/env python3
"""Exercise adjacent release builds, signing, local update discovery and archive integrity."""
import functools
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import os
from pathlib import Path
import plistlib
import shutil
import subprocess
import tempfile
import threading
from urllib.request import urlopen
from uuid import uuid4
import xml.etree.ElementTree as ET

ROOT = Path(__file__).resolve().parents[1]
REPO = "inkleaf-verification/desktop"
FEED = "https://inkleaf-verification.github.io/desktop/appcast.xml"
NS = "{http://www.andymatuschak.org/xml-namespaces/sparkle}"


def test_installer(work, sdk, keyfile, probe, run, old_app, new_app):
    fixture = work / "installer"
    public = fixture / "http"
    public.mkdir(parents=True)
    server = ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(SimpleHTTPRequestHandler, directory=str(public)))
    worker = threading.Thread(target=server.serve_forever, daemon=True)
    worker.start()
    origin = f"http://127.0.0.1:{server.server_port}/"
    # Isolate Sparkle's process lookup, preferences, and swap target from any
    # installed copies of InkLeaf. Nothing in this fixture is published.
    identifier = "local.inkleaf.update-fixture." + uuid4().hex
    app_name = "轻页.app"
    try:
        for version, source in [("101", old_app), ("102", new_app)]:
            clone = fixture / version / app_name
            run("/usr/bin/ditto", source, clone)
            metadata = clone / "Contents/Info.plist"
            info = plistlib.loads(metadata.read_bytes())
            info.update(CFBundleIdentifier=identifier, SUFeedURL=origin+"appcast.xml")
            info.setdefault("NSAppTransportSecurity", {})["NSAllowsLocalNetworking"] = True
            metadata.write_bytes(plistlib.dumps(info))
            run("/usr/bin/codesign", "--force", "--sign", "-", clone)
        versioned = "InkLeaf-fixture-" + uuid4().hex + ".zip"
        run("/usr/bin/ditto", "-c", "-k", "--sequesterRsrc", "--keepParent",
            fixture / "102" / app_name, public / versioned)
        run(sdk / "bin/generate_appcast", "--ed-key-file", keyfile, "--maximum-deltas", "0",
            "--download-url-prefix", origin, "-o", public / "appcast.xml", public)
        target = fixture / "101" / app_name
        run(probe, target, origin+"appcast.xml", "102", origin+versioned, "--install", timeout=55)
        installed = plistlib.loads((target / "Contents/Info.plist").read_bytes())
        if installed["CFBundleVersion"] != "102" or installed["CFBundleIdentifier"] != identifier:
            raise RuntimeError("The old app path did not receive the expected build from Sparkle.")
        run("/usr/bin/codesign", "--verify", "--deep", "--strict", target)
    finally:
        server.shutdown()
        server.server_close()
        worker.join()


def main():
    with tempfile.TemporaryDirectory(prefix="inkleaf-update-test-") as temporary:
        work = Path(temporary)
        home = work / "preferences"
        home.mkdir()
        env = dict(os.environ, CFFIXED_USER_HOME=str(home), CLANG_MODULE_CACHE_PATH=str(work / "modules"))
        # Never inherit a release maintainer's Developer ID, version, feed or signing account.
        env.update(INKLEAF_SIGN_IDENTITY="-", INKLEAF_FEED_URL=FEED)

        def run(*args, **kwargs):
            return subprocess.run([str(arg) for arg in args], cwd=ROOT, env=env, check=True, **kwargs)

        sdk = Path(run("./Dependencies/fetch-sparkle.sh", capture_output=True, text=True).stdout.strip())
        keyfile = work / "temporary-ed-key"
        keygen = """
import CryptoKit
import Foundation
let key = Curve25519.Signing.PrivateKey()
let path = CommandLine.arguments[1]
guard FileManager.default.createFile(atPath: path,
    contents: Data(key.rawRepresentation.base64EncodedString().utf8),
    attributes: [.posixPermissions: 0o600]) else { exit(1) }
print(key.publicKey.rawRepresentation.base64EncodedString())
"""
        env["INKLEAF_UPDATE_PUBLIC_KEY"] = run("/usr/bin/swift", "-e", keygen, keyfile,
            capture_output=True, text=True).stdout.strip()
        previous_feed = None
        notes_dir = work / "ReleaseNotes"
        notes_dir.mkdir()
        summaries = {"101": ("功能更新", "支持在表格中拖选多个单元格。"),
                     "102": ("问题修复", "修复撤销编辑后跳到文档顶部的问题。")}
        versions = {"101": ("1.9", "v1.9-101"), "102": ("1.9.1", "v1.9.1")}
        for build, (heading, summary) in summaries.items():
            version, tag = versions[build]
            (notes_dir / f"{tag}.md").write_text(f"## {heading}\n- {summary}\n", encoding="utf-8")
            output = work / ("build-" + build)
            env.update(INKLEAF_OUTPUT_DIR=str(output), INKLEAF_VERSION=version, INKLEAF_BUILD_NUMBER=build)
            run("./build.sh", "--release")
            assets = work / ("assets-" + build)
            params = [ROOT / "Scripts/prepare-release.py", "--repository", REPO, "--app", output / "轻页.app",
                      "--ed-key-file", keyfile, "--sparkle-bin", sdk / "bin", "--notes-dir", notes_dir,
                      "--test-build", "--output", assets]
            run(*params, *(["--previous-appcast", previous_feed] if previous_feed else ["--first-release"]))
            previous_feed = assets / "appcast.xml"
        entries = ET.parse(previous_feed).findall("./channel/item")
        if [entry.findtext(NS + "version") for entry in entries] != ["102", "101"]:
            raise RuntimeError("Missing ZIP release history in merged appcast.")
        for entry in entries:
            number = entry.findtext(NS + "version")
            heading, summary = summaries[number]
            version, tag = versions[number]
            enclosure = entry.find("enclosure")
            url = f"https://github.com/{REPO}/releases/download/{tag}/InkLeaf-{tag[1:]}.zip"
            if entry.findtext(NS + "shortVersionString") != version or enclosure is None or enclosure.get("url") != url:
                raise RuntimeError(f"Unexpected public version or URL for build {number}.")
            description = entry.findtext("description", "")
            if heading not in description or summary not in description or entry.find(NS + "releaseNotesLink") is not None:
                raise RuntimeError(f"Release notes missing from the ZIP update window: {summary}")
        repeated = subprocess.run([*map(str, params[:-2]), "--output", str(work / "duplicate"),
                                   "--previous-appcast", str(previous_feed)], env=env, capture_output=True, text=True)
        if repeated.returncode == 0 or "must exceed" not in repeated.stderr:
            raise RuntimeError("Republishing the same build was not rejected.")
        production = [str(arg) for arg in params[:-2] if arg != "--test-build"]
        unsigned = subprocess.run([*production, "--first-release", "--output", str(work / "production")],
                                  env=env, capture_output=True, text=True)
        if unsigned.returncode == 0 or "Developer ID" not in unsigned.stderr:
            raise RuntimeError("A test signature was accepted for production distribution.")
        archive = assets / "InkLeaf-1.9.1.zip"
        if archive.read_bytes() != (assets / "InkLeaf-macOS.zip").read_bytes():
            raise RuntimeError("Latest-download alias differs from the versioned artifact.")

        probe = work / "discovery"
        run("/usr/bin/clang", "-fobjc-arc", "-F", sdk, "-framework", "Sparkle", "-framework", "AppKit",
            "-Wl,-rpath," + str(sdk), ROOT / "Tests/release-discovery.m", "-o", probe)
        item = ET.parse(previous_feed).find("./channel/item/enclosure")
        permanent = f"https://github.com/{REPO}/releases/download/v1.9.1/{archive.name}"
        if item is None or item.get("url") != permanent:
            raise RuntimeError("Unexpected release enclosure.")
        old = work / "build-101/轻页.app"
        downloaded = work / "download.zip"
        server = ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(SimpleHTTPRequestHandler, directory=str(assets)))
        try:
            threading.Thread(target=server.serve_forever, daemon=True).start()
            local = f"http://127.0.0.1:{server.server_port}/"
            run(probe, old, local + "appcast.xml", "102", permanent, timeout=35)
            with urlopen(local + archive.name, timeout=10) as response, downloaded.open("wb") as destination:
                shutil.copyfileobj(response, destination)
        finally:
            server.shutdown()
            server.server_close()
        old_key = plistlib.loads((old / "Contents/Info.plist").read_bytes())["SUPublicEDKey"]
        verify = ["/usr/bin/swift", ROOT / "Scripts/verify-update.swift", old_key, downloaded, item.get(NS+"edSignature")]
        run(*verify)
        unpacked = work / "unpacked"
        run("/usr/bin/ditto", "-x", "-k", downloaded, unpacked)
        installed = unpacked / "轻页.app"
        run("/usr/bin/codesign", "--verify", "--deep", "--strict", installed)
        info = plistlib.loads((installed / "Contents/Info.plist").read_bytes())
        if info["CFBundleVersion"] != "102" or info["SUPublicEDKey"] != old_key or info["SUFeedURL"] != FEED:
            raise RuntimeError("Extracted application metadata differs from the expected update.")
        with downloaded.open("ab") as destination:
            destination.write(b"modified")
        tampered = subprocess.run(list(map(str, verify)), env=env, capture_output=True, text=True)
        if tampered.returncode == 0 or "does not match" not in tampered.stderr:
            raise RuntimeError("The previous build's key did not reject the tampered archive.")
        test_installer(work, sdk, keyfile, probe, run, old, work / "build-102/轻页.app")
        print("PASS · Sparkle installed build 102 over the isolated copy of build 101")
        print("PASS · real Sparkle 101 → 102 discovery, intact archive verification, tamper and duplicate-build rejection")


if __name__ == "__main__":
    main()
