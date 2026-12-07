#!/bin/bash
set -eu
cd "$(dirname "$0")/.."
mkdir -p .build/copy-regression
clang -fobjc-arc -c Tests/mac-copy-pasteboard.m -o .build/copy-regression/pasteboard.o
fixtures=$(mktemp -d)
trap 'rm -rf "$fixtures"' EXIT
python3 Tests/document-copy-fixtures.py "$fixtures"
swiftc -swift-version 5 -parse-as-library -module-cache-path .build/copy-regression/modules \
    Sources/{EditorWindow,MarkdownDocument,DocumentTabBar,WebResources}.swift Tests/table-resize.swift Tests/{mac-document-copy,mac-heading-copy,mac-scroll-paint}.swift \
    .build/copy-regression/pasteboard.o -o .build/copy-regression/mac-document-copy
resources=$PWD
if [[ $# -gt 0 && $1 != --* ]]; then resources=$1; shift; fi
modes=(local inline)
for arg in "$@"; do
    if [[ $arg == --scroll-paint || $arg == --window-input ]]; then modes=(local); fi
done
for mode in "${modes[@]}"; do
    .build/copy-regression/mac-document-copy "$resources" "$fixtures/$mode.md" "$@"
done
