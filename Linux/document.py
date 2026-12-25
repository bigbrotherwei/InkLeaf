import base64
import codecs
import hashlib
import time
import os
import re
import stat
import tempfile
import uuid
from pathlib import Path
from urllib.parse import quote


IMAGE_TYPES = {".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif",
               ".webp": "image/webp", ".avif": "image/avif", ".bmp": "image/bmp", ".svg": "image/svg+xml"}


def parent_image(directory, request):
    """Resolve only the parent steps specified by a relative image reference."""
    depth, _, tail = request.partition("/")
    if (not re.fullmatch(r"[1-9][0-9]{0,8}", depth) or int(depth) > len(directory.parents)
            or Path(tail).suffix.lower() not in IMAGE_TYPES):
        raise ValueError("图片相对路径无效")
    path = directory.parents[int(depth) - 1]
    for part in tail.split("/"):
        if part in ("", ".", "..") or "\\" in part or "\x00" in part:
            raise ValueError("图片路径无效")
        path = path / part
        if path.is_symlink():
            raise ValueError("图片路径不能经过符号链接")
    if not path.is_file():
        raise ValueError("图片文件不存在")
    return path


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


class LocalVersions:
    def __init__(self, path):
        base = Path(os.getenv("XDG_DATA_HOME", Path.home() / ".local/share")) / "inkleaf/history"
        key = hashlib.sha256(str(path.resolve()).encode()).hexdigest()
        self.folder = Path(os.getenv("INKLEAF_HISTORY_DIR", base)) / key

    def ids(self):
        return sorted((file.name for file in self.folder.glob("*.md")
                       if file.name[:13].isdigit() and not file.is_symlink()), reverse=True)

    def read(self, key):
        if key in self.ids():
            return (self.folder / key).read_text(encoding="utf-8")

    def storage(self, remove=None):
        usage = dict(current=0, currentBytes=0, all=0, allBytes=0, removed=0)
        root = self.folder.parent
        if root.is_symlink() or not root.exists():
            return usage
        for bucket in root.iterdir():
            if not re.fullmatch(r"[0-9a-f]{64}", bucket.name) or bucket.is_symlink() or not bucket.is_dir():
                continue
            current = bucket == self.folder
            for item in bucket.iterdir():
                if not re.fullmatch(r"[0-9]{13}-(save|reload|restore)-[a-f0-9]{32}\.md", item.name):
                    continue
                info = item.lstat()
                if not stat.S_ISREG(info.st_mode):
                    continue
                if remove == "all" or (remove == "current" and current):
                    item.unlink()
                    usage["removed"] += 1
                else:
                    for key in (("all", "current") if current else ("all",)):
                        usage[key] += 1
                        usage[key + "Bytes"] += info.st_size
        return usage

    def record(self, text, kind):
        self.folder.mkdir(mode=0o700, parents=True, exist_ok=True)
        existing = self.ids()
        if existing and self.read(existing[0]) == text:
            return
        now = max(time.time_ns() // 1000000, int(existing[0][:13]) + 1 if existing else 0)
        write_atomically(self.folder / f"{now}-{kind}-{uuid.uuid4().hex}.md", text.encode())
        for old in existing[29:]:
            (self.folder / old).unlink(missing_ok=True)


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

    def encoded(self, text):
        return self.original if text == self.saved else self.bom + text.replace("\n", self.newline).encode(self.encoding)

    def save(self, destination, text):
        data = self.encoded(text)
        write_atomically(destination, data)
        self.path, self.original, self.saved = destination, data, text

    def export_base(self, destination):
        if not self.path:
            return ""
        relative = os.path.relpath(self.path.parent, destination.parent.resolve())
        return "" if relative == "." else quote(relative) + "/"

    def selected_image(self, source):
        source = source.resolve()
        if not source.is_file() or source.suffix.lower() not in IMAGE_TYPES:
            raise ValueError("请选择支持的图片文件。")
        if self.path and self.path.parent in source.parents:
            return source.relative_to(self.path.parent).as_posix()
        return self.store_image(source.name, source.read_bytes(), source.suffix.lower())

    def transferred_image(self, name, data_url):
        if not isinstance(name, str) or not isinstance(data_url, str):
            raise ValueError("无法读取图片。")
        header, _, payload = data_url.partition(",")
        extensions = [ext for ext, mime in IMAGE_TYPES.items() if header.lower() == "data:" + mime + ";base64"]
        if not extensions or not payload:
            raise ValueError("不支持这种图片格式。")
        extension = Path(name).suffix.lower()
        data = base64.b64decode(payload, validate=True)
        return self.store_image(name, data, extension if extension in extensions else extensions[0])

    def store_image(self, name, data, extension):
        if not self.path:
            raise ValueError("请先保存 Markdown 文档，再插入本地图片。")
        # The name comes from the clipboard or drop. Only write into a real
        # sibling directory, and never reuse or follow an existing filename.
        folder = self.path.parent / (self.path.stem + ".assets")
        folder.mkdir(mode=0o755, exist_ok=True)
        directory = os.open(folder, os.O_DIRECTORY | os.O_NOFOLLOW)
        try:
            stem = re.sub(r"[\\/:*?\"<>|\x00-\x1f]", "_", Path(name).stem).strip(" .")[:44] or "image"
            filename = stem + "-" + uuid.uuid4().hex[:12] + extension
            fd = os.open(filename, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o644, dir_fd=directory)
            try:
                with os.fdopen(fd, "wb") as image:
                    image.write(data)
            except OSError:
                os.unlink(filename, dir_fd=directory)
                raise
        finally:
            os.close(directory)
        return (Path(folder.name) / filename).as_posix()
