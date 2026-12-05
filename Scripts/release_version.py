"""Use the marketing version in release names while preserving legacy two-part download URLs."""
import argparse
import re


def release_slug(version, build):
    if not re.fullmatch(r"[0-9]+(?:\.[0-9]+){0,2}", version) or not re.fullmatch(r"[1-9][0-9]*", str(build)):
        raise ValueError("Expected a numeric version and a positive integer build")
    return version if version.count(".") == 2 else f"{version}-{build}"


def release_title(version, build):
    slug = release_slug(version, build)
    return f"轻页 {version}" if slug == version else f"轻页 {version}（构建 {build}）"


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("field", choices=["tag", "title"])
    parser.add_argument("version")
    parser.add_argument("build")
    args = parser.parse_args()
    try:
        print("v" + release_slug(args.version, args.build) if args.field == "tag" else release_title(args.version, args.build))
    except ValueError as error:
        parser.exit(1, f"{error}\n")
