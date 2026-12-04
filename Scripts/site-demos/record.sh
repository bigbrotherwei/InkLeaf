#!/bin/zsh
# From a macOS checkout, run Scripts/site-demos/record.sh [table diagram search code notes].
# Requires Xcode Command Line Tools, Python 3/Pillow and FFmpeg with libx264 (or set FFMPEG).
set -eu
cd "${0:A:h:h:h}"
work=.build/site-films
mkdir -p "$work"
python3 - <<'PY'
from PIL import Image, ImageOps
with Image.open('docs/assets/coast.jpg') as photo:
    crop = ImageOps.fit(photo, (485, 160), centering=(.53, .62))
    crop.save('.build/site-films/coast-sample.jpg', quality=86)
PY
swiftc -swift-version 5 -parse-as-library -module-cache-path "$work/swift-modules" \
    Sources/MarkdownDocument.swift Sources/WebResources.swift Sources/DocumentTabBar.swift \
    Sources/EditorWindow.swift Scripts/site-demos/capture.swift -o "$work/capture"
if (( $# == 0 )); then set -- table diagram search code notes; fi
"$work/capture" "$@"
python3 Scripts/site-demos/encode.py "$@"
