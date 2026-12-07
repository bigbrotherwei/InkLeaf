"""Release pinning is scoped, monotonic, complete and repeatable."""
import base64
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "Scripts"))
from release_downloads import FILES, changes, installer_urls, manifest, pinned_version, render
import release_commit


class DownloadPins(unittest.TestCase):
    repo = "bigbrotherwei/InkLeaf"

    @patch.object(release_commit, "api")
    def test_local_release_commits_use_authenticated_noreply_and_fast_forward(self, api):
        api.side_effect = [{"login": "reader", "id": 42}, {"tree": {"sha": "old-tree"}},
                           {"sha": "tree"}, {"sha": "commit"}, {}]
        files = [{"path": "README.md", "contents": base64.b64encode("轻页".encode()).decode()}]
        self.assertEqual(release_commit.publish(self.repo, "main", "head", "Update", files, False), "commit")
        commit = api.call_args_list[3].args[1]
        self.assertEqual(commit["author"], {"name": "reader", "email": "42+reader@users.noreply.github.com"})
        self.assertEqual(commit["author"], commit["committer"])
        self.assertEqual(commit["parents"], ["head"])
        self.assertEqual(api.call_args_list[2].args[1]["tree"][0]["content"], "轻页")
        self.assertEqual(api.call_args.args, ("repos/" + self.repo + "/git/refs/heads/main",
                                             {"sha": "commit", "force": False}, "PATCH"))

    @patch.object(release_commit, "api")
    def test_hosted_release_commits_retain_verified_bot_identity(self, api):
        api.return_value = {"data": {"createCommitOnBranch": {"commit": {"oid": "published"}}}}
        self.assertEqual(release_commit.publish(self.repo, "main", "head", "Update", [], True), "published")
        api.assert_called_once()
        self.assertEqual(api.call_args.args[0], "graphql")
        self.assertEqual(api.call_args.args[1]["variables"]["input"]["expectedHeadOid"], "head")

    def test_render_retries_preserve_history_and_refuse_downgrades(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "docs").mkdir()
            for path in FILES:
                text = (ROOT / path).read_text()
                old = pinned_version(text, self.repo)
                start = render(path, text, self.repo, old, "1.2.9", True)
                (root / path).write_text(start + "\n<!-- archived screenshot v1.2.9 -->")
            updates = changes(root, self.repo, "v1.2.10", False)
            self.assertEqual([u["path"] for u in updates], list(FILES))
            for update in updates:
                text = base64.b64decode(update["contents"]).decode()
                self.assertIn("<!-- archived screenshot v1.2.9 -->", text)
                self.assertTrue(all(url in text for url in installer_urls(self.repo, "1.2.10")))
                (root / update["path"]).write_text(text)
            self.assertIn("正式版 1.2.10", (root / FILES[1]).read_text())
            self.assertEqual(changes(root, self.repo, "v1.2.10", False), [])
            with self.assertRaises(SystemExit) as skipped:
                changes(root, self.repo, "v1.2.9", True)
            self.assertEqual(skipped.exception.code, 3)

    def test_only_complete_public_releases_with_expected_assets(self):
        urls = installer_urls(self.repo, "1.2.10")
        assets = [dict(name=url.split("/")[-1], state="uploaded", browser_download_url=url,
                       digest="sha256:" + "f" * 64, size=38) for url in urls]
        release = dict(published_at="2026-01-01", draft=False, tag_name="v1.2.10", assets=assets)
        self.assertEqual([r[0] for r in manifest(self.repo, "v1.2.10", release)], urls)
        for invalid in (dict(draft=True), dict(published_at=None), dict(tag_name="v1.2.9"),
                        dict(assets=assets[:-1]), dict(assets=assets + assets),
                        dict(assets=assets[:2] + [dict(assets[2], digest="")]),
                        dict(assets=assets[:2] + [dict(assets[2], browser_download_url="https://example.org/")])):
            with self.subTest(invalid=invalid), self.assertRaises(ValueError):
                list(manifest(self.repo, "v1.2.10", dict(release, **invalid)))


if __name__ == "__main__":
    unittest.main()
