#!/usr/bin/env bash
# Deploy the host and the optional bundled package; does not activate Pi-GTS.
set -euo pipefail
EXTENSION_SOURCE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
EXTENSION_TARGET="${PREFIX:-/usr/local}/share/pimfx/extensions"
install -d "$EXTENSION_TARGET"
install -m644 "$EXTENSION_SOURCE/host.py" "$EXTENSION_TARGET/host.py"
cmake -S "$EXTENSION_SOURCE/pigts/native" -B "$EXTENSION_SOURCE/pigts/native/build" -DCMAKE_BUILD_TYPE=Release -DBUILD_TESTING=OFF
cmake --build "$EXTENSION_SOURCE/pigts/native/build" -j 2
python3 -I -B "$EXTENSION_SOURCE/pack.py" "$EXTENSION_TARGET/pigts.pimfx-extension" --native "$EXTENSION_SOURCE/pigts/native/build/libpigts_detector.so"
chmod 644 "$EXTENSION_TARGET/pigts.pimfx-extension"
