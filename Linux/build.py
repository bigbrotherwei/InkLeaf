"""Build the amd64 Debian archive using only the Python standard library."""
import argparse
import io
import os
import re
import sys
import tarfile
import tempfile
from pathlib import Path


ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "Scripts"))
from release_version import release_slug


def tar_entry(archive, name, data, mode=0o644):
    parent = Path(name).parent
    directories = [parent, *parent.parents]
    for directory in reversed(directories):
        if directory == Path("."):
            continue
        dirname = "./" + directory.as_posix()
        if dirname in archive.getnames():
            continue
        folder = tarfile.TarInfo(dirname)
        folder.type, folder.mode = tarfile.DIRTYPE, 0o755
        folder.uname = folder.gname = "root"
        archive.addfile(folder)
    entry = tarfile.TarInfo("./" + name)
    entry.size, entry.mode = len(data), mode
    entry.uname = entry.gname = "root"
    archive.addfile(entry, io.BytesIO(data))


def ar_entry(output, name, data):
    header = f"{name:<16}{0:<12}{0:<6}{0:<6}{'100644':<8}{len(data):<10}`\n"
    output.write(header.encode("ascii"))
    output.write(data)
    if len(data) % 2:
        output.write(b"\n")


def build(version, number, directory):
    public_version = release_slug(version, number)
    destination = directory / f"InkLeaf-{public_version}-linux-amd64.deb"
    directory.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=directory) as staging:
        data_tar = Path(staging) / "data.tar.xz"
        total_size = 0
        with tarfile.open(data_tar, "w:xz", format=tarfile.GNU_FORMAT) as archive:
            for name in ("LICENSE", "NOTICE"):
                tar_entry(archive, "usr/share/doc/inkleaf/" + ("copyright" if name == "LICENSE" else name),
                          (ROOT / name).read_bytes())
            for folder in ("Web", "Vendor"):
                for path in sorted((ROOT / folder).rglob("*")):
                    if not path.is_file() or path.name.startswith("."):
                        continue
                    data = path.read_bytes()
                    tar_entry(archive, "usr/share/inkleaf/" + path.relative_to(ROOT).as_posix(), data)
                    total_size += len(data)
            for name in ("document.py", "inkleaf.py", "clipboard.js", "updater.py"):
                tar_entry(archive, "usr/lib/inkleaf/" + name, (ROOT / "Linux" / name).read_bytes())
            tar_entry(archive, "usr/share/applications/inkleaf.desktop", (ROOT / "Linux/inkleaf.desktop").read_bytes())
            for size in (16, 32, 128, 256, 512):
                icon = ROOT / f"Artwork/LightPage.iconset/icon_{size}x{size}.png"
                tar_entry(archive, f"usr/share/icons/hicolor/{size}x{size}/apps/inkleaf.png", icon.read_bytes())
                total_size += icon.stat().st_size
            tar_entry(archive, "usr/share/inkleaf/version", f"{public_version}\n".encode())
            tar_entry(archive, "usr/bin/inkleaf", b'#!/bin/sh\nexec /usr/bin/python3 -B /usr/lib/inkleaf/inkleaf.py "$@"\n', 0o755)

        control = f"""Package: inkleaf
Version: {public_version}
Architecture: amd64
Maintainer: InkLeaf contributors <bigbrotherwei@users.noreply.github.com>
Section: editors
Priority: optional
Installed-Size: {(total_size + 1023) // 1024}
Depends: pkexec | policykit-1, python3 (>= 3.8), python3-gi, python3-gi-cairo, gir1.2-gtk-3.0, gir1.2-webkit2-4.1 (>= 2.40) | gir1.2-webkit2-4.0 (>= 2.38.6)
Homepage: https://github.com/bigbrotherwei/InkLeaf
Description: InkLeaf desktop Markdown editor
 Edit Markdown visually with tables, images, diagrams and syntax highlighting.
"""
        control_tar = io.BytesIO()
        with tarfile.open(fileobj=control_tar, mode="w:xz", format=tarfile.GNU_FORMAT) as archive:
            tar_entry(archive, "control", control.encode())
        pending = Path(staging) / destination.name
        with pending.open("wb") as output:
            output.write(b"!<arch>\n")
            ar_entry(output, "debian-binary", b"2.0\n")
            ar_entry(output, "control.tar.xz", control_tar.getvalue())
            ar_entry(output, "data.tar.xz", data_tar.read_bytes())
        os.replace(pending, destination)
    print(destination.resolve())


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--version", required=True)
    parser.add_argument("--build", required=True, type=int)
    parser.add_argument("--output", required=True, type=Path)
    args = parser.parse_args()
    if not re.fullmatch(r"\d+\.\d+(?:\.\d+)?", args.version) or not 1 <= args.build <= 65535:
        parser.error("invalid version/build number")
    build(args.version, args.build, args.output)
