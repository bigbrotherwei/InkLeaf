"""Exercise the exact informational-feed generator used by the release workflow."""
from pathlib import Path
import sys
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
    return generator.informational_item(*fixture(build, minimum))


def signed(build):
    return minidom.parseString(f'''<item xmlns:sparkle="{SPARKLE}"><title>Signed</title>
      <description><![CDATA[<p>Signed release</p>]]></description>
      <enclosure sparkle:version="{build}" sparkle:edSignature="signature" length="42" url="https://example.org/app.zip"/>
      <sparkle:deltas><enclosure sparkle:deltaFrom="1" sparkle:edSignature="delta"/></sparkle:deltas>
    </item>''').documentElement


class AppcastTests(unittest.TestCase):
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
            self.assertRaises(ValueError, generator.informational_item, {**release, **change}, info, repository)
        for change in ({"browser_download_url": "https://other.test/"}, {"state": "new"}, {"size": 0}):
            release, info, repository = fixture(30)
            release["assets"][0].update(change)
            self.assertRaises(ValueError, generator.informational_item, release, info, repository)


if __name__ == "__main__":
    unittest.main()
