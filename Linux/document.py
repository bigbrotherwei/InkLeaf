import codecs
import os
import re
import stat
import tempfile
from pathlib import Path


def write_atomically(destination, data):
    destination = Path(destination).resolve()
    with tempfile.NamedTemporaryFile(dir=destination.parent, prefix=".inkleaf-", delete=False) as output:
        pending = Path(output.name)
        try:
            if destination.exists():
                os.fchmod(output.fileno(), stat.S_IMODE(destination.stat().st_mode))
            output.write(data)
            output.flush()
            os.fsync(output.fileno())
            output.close()
            os.replace(pending, destination)
        finally:
            pending.unlink(missing_ok=True)


class Document:
    def __init__(self, path=None):
        self.path = Path(path).resolve() if path else None
        self.original = self.path.read_bytes() if self.path else b""
        self.bom, self.encoding = b"", "utf-8"
        for marker, encoding in ((codecs.BOM_UTF32_LE, "utf-32-le"), (codecs.BOM_UTF32_BE, "utf-32-be"),
                                 (codecs.BOM_UTF8, "utf-8"), (codecs.BOM_UTF16_LE, "utf-16-le"),
                                 (codecs.BOM_UTF16_BE, "utf-16-be")):
            if self.original.startswith(marker):
                self.bom, self.encoding = marker, encoding
                break
        raw = self.original[len(self.bom):].decode(self.encoding)
        if "\0" in raw:
            raise ValueError("这个文件不是支持的 Markdown 文本。")
        separator = re.search(r"\r\n|\r|\n", raw)
        self.newline = separator.group() if separator else "\n"
        self.saved = raw.replace("\r\n", "\n").replace("\r", "\n")

    def externally_changed(self, destination):
        return self.path == destination and (not destination.exists() or destination.read_bytes() != self.original)

    def save(self, destination, text):
        data = self.original if text == self.saved else self.bom + text.replace("\n", self.newline).encode(self.encoding)
        write_atomically(destination, data)
        self.path, self.original, self.saved = destination, data, text
