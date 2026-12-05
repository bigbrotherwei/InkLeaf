#!/usr/bin/env python3
"""Sign the tested macOS DMG and produce public metadata for the appcast publisher."""
import argparse
import hashlib
import json
from pathlib import Path
import plistlib
import subprocess
import tempfile

from release_version import release_slug

ROOT = Path(__file__).resolve().parents[1]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--dmg", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--ed-key-file", choices=["-"], help="Read the signing key from standard input in CI")
    args = parser.parse_args()
    info = plistlib.loads((ROOT / "Info.plist").read_bytes())
    slug = release_slug(info["CFBundleShortVersionString"], info["CFBundleVersion"])
    expected = f"InkLeaf-{slug}.dmg"
    if args.dmg.name != expected or not args.dmg.is_file():
        parser.error(f"Expected the tested release DMG named {expected}")
    if args.output.suffix != ".json" or args.output.resolve() == args.dmg.resolve():
        parser.error("Write the public signing metadata to a separate JSON file")

    sdk = Path(subprocess.check_output([ROOT / "Dependencies/fetch-sparkle.sh"], text=True).strip())
    credentials = ["--ed-key-file", "-"] if args.ed_key_file else ["--account", "InkLeaf"]
    signature = subprocess.check_output([sdk / "bin/sign_update", *credentials, "-p", args.dmg], text=True).strip()
    public_key = (ROOT / "Dependencies/sparkle-public-key.txt").read_text().strip()
    subprocess.run(["/usr/bin/swift", ROOT / "Scripts/verify-update.swift", public_key, args.dmg, signature], check=True)
    data = args.dmg.read_bytes()
    receipt = {"signature": signature, "length": len(data), "sha256": hashlib.sha256(data).hexdigest()}
    args.output.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(mode="w", dir=args.output.parent, delete=False) as temp:
        json.dump(receipt, temp, indent=2)
        temp.write("\n")
    Path(temp.name).replace(args.output)


if __name__ == "__main__":
    main()
