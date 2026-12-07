#!/bin/bash
set -eu
cd "$(dirname "$0")/.."
exec python3 Tests/mac-update-session.py
