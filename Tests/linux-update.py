"""Exercise the packaged updater and an APT upgrade on a disposable Ubuntu CI runner."""
import hashlib
import io
import json
import subprocess
import sys
import tempfile
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, "/usr/lib/inkleaf")
import updater

package = Path(sys.argv[1]).resolve()
data = package.read_bytes()
version = subprocess.check_output(["dpkg-deb", "-f", package, "Version"], text=True).strip()
name = "InkLeaf-" + version + "-linux-amd64.deb"
digest = hashlib.sha256(data).hexdigest()
release = dict(tag_name="v" + version, published_at="2026-12-01", draft=False, prerelease=True,
               body="## 功能更新\n\n- 多文档标签\n\n## 问题修复\n\n- 保存修改\n\n## 首次安装\n\n- 测试",
               assets=[dict(name=name, size=len(data), state="uploaded", digest="sha256:" + digest,
                            browser_download_url=updater.DOWNLOADS + "v" + version + "/" + name)])
assert updater.version_tuple("1.10.0") > updater.version_tuple("1.9.99")
assert updater.select_release([release], version) is None
assert updater.select_release([dict(release, draft=True)], "0.0.1") is None
with patch.object(updater, "open_url", return_value=io.BytesIO(json.dumps([release]).encode())):
    offer = updater.latest_release("0.0.1")
assert offer["notes"] == "功能更新\n• 多文档标签\n\n问题修复\n• 保存修改"
with tempfile.TemporaryDirectory() as name:
    root = Path(name)
    def run(*args):
        subprocess.run(args, check=True)
    (root / "bad").mkdir()
    with patch.object(updater, "open_url", return_value=io.BytesIO(data)):
        try:
            updater.verified_download(dict(offer, digest="0" * 64), root / "bad")
        except ValueError:
            pass
        else:
            raise AssertionError("wrong hash was accepted")
    with patch.object(updater, "open_url", return_value=io.BytesIO(data)):
        install = updater.verified_download(offer, root)
    backup = root / "baseline"
    run("dpkg-deb", "-R", str(package), str(backup))
    control = backup / "DEBIAN/control"
    control.write_text(control.read_text().replace("Version: " + version + "\n", "Version: 0.0.1\n"))
    original = root / "baseline.deb"
    run("dpkg-deb", "--build", "--root-owner-group", str(backup), str(original))
    run("sudo", "-n", "dpkg", "-i", str(original))
    command = updater.install_command(install)
    assert command[:2] == ["/usr/bin/pkexec", "/usr/bin/apt-get"]
    run("sudo", "-n", *command[1:])
    installed = subprocess.check_output(["dpkg-query", "-W", "-f=${Version}", "inkleaf"], text=True)
    assert installed == version
    for filename in ["copyright", "NOTICE"]:
        assert (Path("/usr/share/doc/inkleaf") / filename).is_file()
print("PASS verified release selection, update notes, digest rejection and actual APT in-place upgrade")
