"""Exercise a retry against a published release without writing to GitHub."""
import hashlib
import json
import os
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory
import unittest


ROOT = Path(__file__).resolve().parents[1]
SHA = "1" * 40
TAG = "v1.1.7"


class PublishedReleaseTest(unittest.TestCase):
    def test_retry_preserves_public_assets(self):
        with TemporaryDirectory() as directory:
            work = Path(directory)
            (work / "Scripts").symlink_to(ROOT / "Scripts", target_is_directory=True)
            (work / "dist").mkdir()
            assets = []
            for suffix in (".dmg", "-windows-x64.zip", "-linux-amd64.deb"):
                name = "InkLeaf-1.1.7" + suffix
                data = name.encode()
                (work / "dist" / name).write_bytes(data)
                assets.append(dict(name=name, state="uploaded", digest="sha256:" + hashlib.sha256(data).hexdigest()))
            commands = {
                "git": f'test "$1" = ls-remote && printf "%s\\t%s\\n" "{SHA}" "refs/tags/{TAG}"',
                "gh": 'if [[ " $* " == *" --paginate "* ]]; then cat release.json; else touch mutation; exit 1; fi',
            }
            for name, command in commands.items():
                executable = work / name
                executable.write_text("#!/usr/bin/env bash\n" + command + "\n")
                executable.chmod(0o755)
            marker = f"<!-- inkleaf-desktop:{SHA} -->"
            release = dict(tag_name=TAG, draft=False, body=marker, assets=assets)
            env = dict(os.environ, PATH=str(work) + os.pathsep + os.environ["PATH"], VERSION="1.1.7",
                       BUILD_NUMBER="41", GITHUB_REPOSITORY="example/inkleaf", GITHUB_SHA=SHA)

            def retry():
                (work / "release.json").write_text(json.dumps([[release]]))
                result = subprocess.run(["bash", "Scripts/publish-desktop.sh"], cwd=work, env=env,
                                        capture_output=True, text=True)
                self.assertFalse((work / "mutation").exists(), result.stderr)
                return result.returncode

            self.assertEqual(retry(), 0)
            release["body"] = "another commit"
            self.assertNotEqual(retry(), 0)
            release["body"] = marker
            digest = assets[0]["digest"]
            assets[0]["digest"] = "sha256:" + "0" * 64
            self.assertNotEqual(retry(), 0)

            # A staged draft must have all three matching files before promotion.
            release.update(id=123, draft=True)
            (work / "gh").write_text("""#!/usr/bin/env bash
if [[ " $* " == *" --paginate "* ]]; then cat release.json
elif [[ " $* " == *" --method PATCH "* ]]; then echo "$*" > patch
else jq '.[0][0]' release.json
fi
""")
            env["STABLE_RELEASE"] = "true"
            self.assertNotEqual(retry(), 0)
            self.assertFalse((work / "patch").exists())
            assets[0]["digest"] = digest
            for stable, preview, latest in (("true", "false", "true"), ("false", "true", "false")):
                env["STABLE_RELEASE"] = stable
                self.assertEqual(retry(), 0)
                patch = (work / "patch").read_text()
                self.assertIn("-F draft=false", patch)
                self.assertIn("-F prerelease=" + preview, patch)
                self.assertIn("-f make_latest=" + latest, patch)
                (work / "patch").unlink()


if __name__ == "__main__":
    unittest.main()
