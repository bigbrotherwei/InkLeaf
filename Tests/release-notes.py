"""Verify that a release's Markdown and Sparkle notes come from the same short list."""
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest
from xml.dom import minidom

scripts = Path(__file__).resolve().parents[1] / "Scripts"
sys.path.insert(0, str(scripts))
from release_notes import notes_html, read_notes, set_description


class ReleaseNotesTests(unittest.TestCase):
    def test_notes_render_as_escaped_bullets_and_round_trip(self):
        with TemporaryDirectory() as tmp:
            path = Path(tmp)
            markdown = "## 功能更新\n\n- 支持 C++ 和 A&B。\n\n## 问题修复\n\n- 修复 <table> 的显示。\n"
            (path / "v1.0-40.md").write_text(markdown)
            notes = read_notes("v1.0-40", path)
            item = minidom.parseString("<item><description>旧提示</description></item>").documentElement
            set_description(item, notes)
            restored = minidom.parseString(item.toxml()).getElementsByTagName("description")
            self.assertEqual(len(restored), 1)
            html = restored[0].firstChild.data
            self.assertEqual(html, notes_html(notes))
            self.assertIn("<li>支持 C++ 和 A&amp;B。</li>", html)
            self.assertIn("<li>修复 &lt;table&gt; 的显示。</li>", html)
            self.assertIn("<h3>功能更新</h3><ul>", html)
            self.assertIn("</ul><h3>问题修复</h3><ul>", html)
            self.assertEqual(subprocess.check_output([sys.executable, scripts / "release_notes.py",
                "v1.0-40", "--notes-dir", path], text=True), markdown)

    def test_release_tag_uses_public_patch_version(self):
        with TemporaryDirectory() as tmp:
            path = Path(tmp)
            (path / "v1.0.33.md").write_text("## 功能更新\n- 更新版本命名。\n")
            self.assertEqual(read_notes("v1.0.33", path), {"功能更新": ["更新版本命名。"]})

    def test_missing_empty_and_non_bullet_notes(self):
        with TemporaryDirectory() as tmp:
            path = Path(tmp)
            for invalid in (None, "", "-  ", "安装说明", "- 一条没有标题的说明", "## 功能更新\n-  ",
                            "## 其他\n- 一条说明", "## 问题修复\n- 首项\n## 问题修复\n- 次项"):
                if invalid is not None:
                    (path / "v1.0-40.md").write_text(invalid)
                with self.assertRaises(ValueError):
                    read_notes("v1.0-40", path)

    def test_fix_only_release(self):
        with TemporaryDirectory() as tmp:
            path = Path(tmp)
            (path / "v1.0-41.md").write_text("## 问题修复\n- 修复链接提示被挡住的问题。\n")
            html = notes_html(read_notes("v1.0-41", path))
            self.assertNotIn("功能更新", html)
            self.assertIn("<h3>问题修复</h3>", html)


if __name__ == "__main__":
    unittest.main()
