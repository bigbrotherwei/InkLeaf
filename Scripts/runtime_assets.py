"""Select the editor assets used by all three desktop packages."""
import argparse
from pathlib import Path
import shutil

ROOT = Path(__file__).resolve().parents[1]

# InkLeaf uses KaTeX, WOFF2, Simplified Chinese, the light document theme,
# and GitHub highlighting. Keep all languages, renderers and license files.
SELECTED = {
    "js/i18n": "zh_CN.js",
    "js/icons": "ant.js",
    "css/content-theme": "light.css",
    "js/highlight.js/styles": "github.min.css",
}


def include_asset(relative):
    path = relative.as_posix()
    prefix = "Vendor/vditor/dist/"
    if not path.startswith(prefix) or "LICENSE" in path:
        return True
    vendor = path[len(prefix):]
    if vendor.startswith("js/mathjax/"):
        return False
    if vendor.startswith("js/katex/fonts/") and relative.suffix in (".ttf", ".woff"):
        return False
    for folder, selected in SELECTED.items():
        if vendor.startswith(folder + "/"):
            return vendor == folder + "/" + selected
    return True


def runtime_files():
    for folder in ("Web", "Vendor"):
        for source in sorted((ROOT / folder).rglob("*")):
            relative = source.relative_to(ROOT)
            if any(part.startswith(".") for part in relative.parts) or not source.is_file():
                continue
            if include_asset(relative):
                yield relative


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--copy", type=Path)
    args = parser.parse_args()
    for relative in runtime_files():
        if args.copy:
            target = args.copy / relative
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(ROOT / relative, target)
        else:
            print(relative.as_posix())
