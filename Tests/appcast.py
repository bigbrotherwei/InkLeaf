"""Exercise the release workflow's Sparkle feed generator."""
import base64
import json
from pathlib import Path
import plistlib
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest
from xml.dom import minidom
from importlib.util import module_from_spec, spec_from_file_location

scripts = Path(__file__).resolve().parents[1] / "Scripts"
sys.path.insert(0, str(scripts))
from appcast import Appcast, SPARKLE, build_of, elements, field

spec = spec_from_file_location("update_appcast", scripts / "update-appcast.py")
generator = module_from_spec(spec)
spec.loader.exec_module(generator)
repo = "example/InkLeaf"
empty = f'<rss version="2.0" xmlns:sparkle="{SPARKLE}"><channel><title>InkLeaf</title></channel></rss>'


def fixture(build, minimum="13.0"):
    tag = f"v1.0-{build}"
    dmg = f"InkLeaf-1.0-{build}.dmg"
    info = {"CFBundleShortVersionString": "1.0", "CFBundleVersion": str(build), "LSMinimumSystemVersion": minimum}
    release = {"draft": False, "prerelease": True, "tag_name": tag, "published_at": "2026-12-05T08:00:00Z",
        "html_url": f"https://github.com/{repo}/releases/tag/{tag}", "assets": [{"state": "uploaded", "size": 100,
        "name": dmg, "browser_download_url": f"https://github.com/{repo}/releases/download/{tag}/{dmg}"}]}
    return release, info, repo


def manual(build, minimum="13.0"):
    return generator.release_item(*fixture(build, minimum))


def signed(build):
    return minidom.parseString(f'''<item xmlns:sparkle="{SPARKLE}"><title>Signed</title>
      <description><![CDATA[<p>Signed release</p>]]></description>
      <enclosure sparkle:version="{build}" sparkle:edSignature="signature" length="42" url="https://example.org/app.zip"/>
      <sparkle:deltas><enclosure sparkle:deltaFrom="1" sparkle:edSignature="delta"/></sparkle:deltas>
    </item>''').documentElement


class AppcastTests(unittest.TestCase):
    def test_release_signature_binds_to_exact_published_dmg(self):
        signature = base64.b64encode(bytes(range(64))).decode()
        release, info, repository = fixture(32)
        asset = release["assets"][0]
        asset["digest"] = "sha256:" + "ab" * 32
        proof = {"length": asset["size"], "sha256": "ab" * 32, "signature": signature}
        with TemporaryDirectory() as tmp:
            base = Path(tmp)
            index, manifest, plist, signing = (base / name for name in ("feed.xml", "release.json", "Info.plist", "signature.json"))
            index.write_text(empty)
            plist.write_bytes(plistlib.dumps(info))
            manifest.write_text(json.dumps(release))
            signing.write_text(json.dumps(proof))
            command = [sys.executable, str(scripts / "update-appcast.py"), "--repository", repository,
                       "--appcast", str(index), "--release-json", str(manifest), "--info-plist", str(plist)]
            signed_command = [*command, "--signature-file", str(signing)]

            def invoke(args, succeeds):
                run = subprocess.run(args, capture_output=True, text=True)
                self.assertEqual(run.returncode == 0, succeeds, run.stderr)

            invoke(command, True)
            invoke([*signed_command, "--check"], False)
            invoke(signed_command, True)
            original = index.read_bytes()
            item, = Appcast(original).items
            enclosure, = elements(item, "enclosure")
            self.assertEqual(enclosure.getAttribute("url"), asset["browser_download_url"])
            self.assertEqual(enclosure.getAttribute("length"), str(asset["size"]))
            self.assertEqual(enclosure.getAttribute("type"), "application/octet-stream")
            self.assertEqual(enclosure.getAttributeNS(SPARKLE, "edSignature"), signature)
            for args in ([*signed_command, "--check"], signed_command, command):
                invoke(args, True)
                self.assertEqual(index.read_bytes(), original)
            for invalid in (None, {}, {**proof, "sha256": None}, {**proof, "length": True},
                            {**proof, "sha256": "cd" * 32}, {**proof, "length": 101},
                            {**proof, "signature": "not base64"}, {**proof, "signature": "YQ=="},
                            {**proof, "signature": base64.b64encode(bytes(64)).decode()}):
                with self.subTest(proof=invalid):
                    signing.write_text(json.dumps(invalid))
                    invoke(signed_command, False)
                    self.assertEqual(index.read_bytes(), original)
            signing.write_text(json.dumps(proof))
            del asset["digest"]
            manifest.write_text(json.dumps(release))
            invoke(signed_command, False)
            self.assertEqual(index.read_bytes(), original)

    def test_manual_link_and_repeat(self):
        feed = Appcast(empty)
        self.assertTrue(feed.put(manual(30)))
        original = feed.xml()
        feed = Appcast(original)
        item = feed.items[0]
        self.assertEqual(build_of(item), 30)
        self.assertEqual(field(item, "shortVersionString", SPARKLE), "1.0")
        self.assertEqual(field(item, "minimumSystemVersion", SPARKLE), "13.0")
        self.assertEqual(field(item, "link"), fixture(30)[0]["assets"][0]["browser_download_url"])
        self.assertEqual(field(item, "pubDate"), "Sat, 05 Dec 2026 08:00:00 GMT")
        self.assertFalse(elements(item, "enclosure"))
        self.assertFalse(field(item, "channel", SPARKLE))
        self.assertFalse(feed.put(manual(30)))
        self.assertEqual(feed.xml(), original)

    def test_old_systems_signed_updates_and_out_of_order_jobs(self):
        feed = Appcast(empty)
        for item in (signed(24), manual(29), manual(31, "14.0"), manual(30), manual(32, "14.0")):
            self.assertTrue(feed.put(item))
        self.assertFalse(feed.put(manual(28)))
        self.assertFalse(feed.put(manual(31, "14.0")))
        self.assertEqual([build_of(i) for i in feed.items], [32, 30, 24])
        self.assertTrue(feed.put(signed(32)))
        self.assertFalse(feed.put(manual(32, "14.0")))
        self.assertRaises(ValueError, feed.put, signed(32))
        result = Appcast(feed.xml())
        self.assertEqual([build_of(i) for i in result.items], [32, 30, 24])
        self.assertEqual(result.items[-1].toxml(), signed(24).toxml())
        self.assertEqual(result.items[0].toxml(), signed(32).toxml())

    def test_unpublished_or_mismatched_archive_rejected(self):
        for change in ({"draft": True}, {"tag_name": "v1.0-29"}, {"assets": []}, {"html_url": "https://other.test/"}):
            release, info, repository = fixture(30)
            self.assertRaises(ValueError, generator.release_item, {**release, **change}, info, repository)
        for change in ({"browser_download_url": "https://other.test/"}, {"state": "new"}, {"size": 0}):
            release, info, repository = fixture(30)
            release["assets"][0].update(change)
            self.assertRaises(ValueError, generator.release_item, release, info, repository)


if __name__ == "__main__":
    unittest.main()
