#!/bin/zsh
set -eu
# Run the script's cleanup even if errexit fires inside run_suite.
setopt POSIX_TRAPS
cd "${0:A:h}/.."
mkdir -p .build
module_cache=$(mktemp -d "${TMPDIR:-/tmp}/inkleaf-test-modules.XXXXXXXX")
trap 'rm -rf -- "$module_cache"' EXIT
run_suite() {
    local report
    if ! report=$("$1" "$PWD"); then
        print -r -- "$report"
        return 1
    fi
    print -r -- "$report"
    if [[ "$report" != *"PASS · "* ]]; then
        print -u2 -- "$1 在完成验证前退出"
        return 1
    fi
}
sources=(Sources/MarkdownDocument.swift Sources/WebResources.swift Sources/DocumentTabBar.swift Sources/EditorWindow.swift)
swiftc -swift-version 5 -parse-as-library -module-cache-path "$module_cache" \
    "${sources[@]}" \
    Tests/verify.swift Tests/code-conversion.swift Tests/code-selection.swift Tests/code-highlight.swift \
    Tests/table-resize.swift Tests/table-delete.swift Tests/prose-history.swift Tests/table-interactions.swift Tests/save-notice.swift \
    Tests/reading-position.swift -o .build/verify
run_suite .build/verify
swiftc -swift-version 5 -parse-as-library -module-cache-path "$module_cache" \
    "${sources[@]}" Sources/AppUpdater.swift Tests/document-close.swift -o .build/verify-close
run_suite .build/verify-close
swiftc -swift-version 5 -parse-as-library -module-cache-path "$module_cache" \
    "${sources[@]}" Tests/document-refresh.swift -o .build/verify-refresh
run_suite .build/verify-refresh
swiftc -swift-version 5 -parse-as-library -module-cache-path "$module_cache" \
    "${sources[@]}" Tests/image-refresh.swift -o .build/verify-image-refresh
run_suite .build/verify-image-refresh
swiftc -swift-version 5 -parse-as-library -module-cache-path "$module_cache" \
    Tests/finder-open.swift -o .build/verify-finder-open
run_suite .build/verify-finder-open
swiftc -swift-version 5 -parse-as-library -module-cache-path "$module_cache" \
    "${sources[@]}" Tests/settings-window.swift -o .build/verify-settings
run_suite .build/verify-settings
swiftc -swift-version 5 -parse-as-library -module-cache-path "$module_cache" \
    "${sources[@]}" Tests/export-document.swift -o .build/verify-export
run_suite .build/verify-export
