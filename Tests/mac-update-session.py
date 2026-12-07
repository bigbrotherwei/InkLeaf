"""Install a signed local update over a running, uniquely identified InkLeaf fixture."""
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from uuid import uuid4
import os
import plistlib
import subprocess
import tempfile
import threading
import time

root = Path(__file__).resolve().parents[1]
with tempfile.TemporaryDirectory(prefix="inkleaf-session-") as directory:
    work = Path(directory)
    sdk = Path(subprocess.check_output([root / "Dependencies/fetch-sparkle.sh"], text=True).strip())
    public = work / "feed"
    public.mkdir()
    server = ThreadingHTTPServer(("127.0.0.1", 0), partial(SimpleHTTPRequestHandler, directory=str(public)))
    threading.Thread(target=server.serve_forever, daemon=True).start()
    origin = f"http://127.0.0.1:{server.server_port}/"
    identifier = "local.inkleaf.update-fixture." + uuid4().hex
    old = work / "installed/轻页.app"
    new = work / "new/轻页.app"
    key = work / "test-key"
    cache = root / ".build/update-session/modules"
    env = {**os.environ, "CLANG_MODULE_CACHE_PATH": str(cache)}

    def run(*args, **kwargs):
        return subprocess.run(list(map(str, args)), check=True, env=env, **kwargs)

    executable = old / "Contents/MacOS/InkLeaf"
    executable.parent.mkdir(parents=True)
    run("clang", "-fobjc-arc", "-F", sdk, "-c", root / "Tests/mac-update-driver.m", "-o", work / "driver.o")
    run("swiftc", "-swift-version", "5", "-module-cache-path", cache, "-D", "INKLEAF_UPDATES", "-F", sdk,
        "-framework", "Sparkle", "-Xlinker", "-rpath", "-Xlinker", "@executable_path/../Frameworks",
        *sorted((root / "Sources").glob("*.swift")), work / "driver.o", "-o", executable)
    run("ditto", sdk / "Sparkle.framework", old / "Contents/Frameworks/Sparkle.framework")
    for assets in ["Web", "Vendor"]:
        run("ditto", root / assets, old / "Contents/Resources" / assets)
    run("ditto", root / "Resources", old / "Contents/Resources")
    swift = """import CryptoKit
import Foundation
let key = Curve25519.Signing.PrivateKey()
try key.rawRepresentation.base64EncodedString().write(toFile:CommandLine.arguments[1], atomically:true, encoding:.utf8)
print(key.publicKey.rawRepresentation.base64EncodedString())"""
    public_key = run("swift", "-e", swift, key, capture_output=True, text=True).stdout.strip()
    key.chmod(0o600)
    info = plistlib.loads((root / "Info.plist").read_bytes())
    info.update(CFBundleIdentifier=identifier, CFBundleVersion="101", CFBundleShortVersionString="1.9.1",
                SUFeedURL=origin + "appcast.xml", SUPublicEDKey=public_key, SUEnableAutomaticChecks=False,
                SUAllowsAutomaticUpdates=False, InkLeafSessionTest=str(work))
    info.setdefault("NSAppTransportSecurity", {})["NSAllowsLocalNetworking"] = True
    (old / "Contents/Info.plist").write_bytes(plistlib.dumps(info))
    run("codesign", "--force", "--sign", "-", old)
    run("ditto", old, new)
    info.update(CFBundleVersion="102", CFBundleShortVersionString="1.9.2")
    (new / "Contents/Info.plist").write_bytes(plistlib.dumps(info))
    run("codesign", "--force", "--sign", "-", new)
    run("ditto", "-c", "-k", "--sequesterRsrc", "--keepParent", new, public / "InkLeaf-session.zip")
    run(sdk / "bin/generate_appcast", "--ed-key-file", key, "--maximum-deltas", "0", "--download-url-prefix",
        origin, "-o", public / "appcast.xml", public)
    try:
        run("open", "-n", old)
        result = work / "result"
        for _ in range(150):
            if result.exists():
                break
            time.sleep(1)
        installed = plistlib.loads((old / "Contents/Info.plist").read_bytes())["CFBundleVersion"]
        message = result.read_text() if result.exists() else "Timed out waiting for updated application"
        if installed != "102" or message != "PASS":
            trace = work / "trace"
            raise RuntimeError(f"{message}, installed build {installed}\n{trace.read_text() if trace.exists() else ''}")
        if not (work / "cancelled").exists():
            raise RuntimeError("The dirty-document Cancel check did not run")
        pid = int((work / "relaunched-pid").read_text())
        for _ in range(100):
            try:
                os.kill(pid, 0)
            except ProcessLookupError:
                break
            time.sleep(.1)
        else:
            raise RuntimeError("Updated process did not quit cleanly")
        (work / "ordinary").touch()
        run("open", "-n", old)
        for _ in range(100):
            if (work / "ordinary-result").is_file():
                break
            time.sleep(.1)
        if not (work / "ordinary-result").is_file():
            raise RuntimeError("Ordinary launch after update did not pass")
        print("PASS · Sparkle replaced the running app, relaunched it and restored the original windows and tabs")
    finally:
        # Only ever terminate processes identified by this throwaway bundle ID.
        subprocess.run(["osascript", "-l", "JavaScript", "-e",
            "ObjC.import('AppKit'); $.NSRunningApplication.runningApplicationsWithBundleIdentifier('" +
            identifier + "').valueForKey('forceTerminate')"], capture_output=True)
        subprocess.run(["defaults", "delete", identifier], capture_output=True)
        server.shutdown()
        server.server_close()
