#!/bin/sh
# A throw-away BoardRipper server for tests/deep-link-live.spec.ts: its
# library is the public KiCad samples, copied under names that exercise the
# board lookup (an Apple board with two files, a model with two boards, a
# number written without its hyphen, a model code, a phone).
#
#   scripts/lookup-live-server.sh [dir]        PORT=11437 by default
#   cd src/frontend && LOOKUP_LIVE=1 VITE_PORT=18184 BACKEND_PORT=11437 \
#     npx playwright test tests/deep-link-live.spec.ts
#
# The spec starts the scan itself. Stop the server with Ctrl-C; the folder
# (a new temp dir unless given) is left for you to remove.
set -eu
ROOT=$(cd "$(dirname "$0")/.." && pwd)
DIR=${1:-$(mktemp -d)}
PORT=${PORT:-11437}
K="$ROOT/samples/kicad"

mkdir -p "$DIR/data" "$DIR/static" "$DIR/lib/Apple" "$DIR/lib/Lenovo" "$DIR/lib/asus" "$DIR/lib/phones/iPhone13ProMAX"
# Only tomu-fpga and starfish are used: the other public samples (text,
# dimensions) are parser fixtures with no parts and do not open as boards.
cp "$K/tomu-fpga.kicad_pcb" "$DIR/lib/Apple/820-02016.kicad_pcb"
cp "$K/starfish.kicad_pcb"  "$DIR/lib/Apple/820-02016_V1.0.kicad_pcb"
cp "$K/tomu-fpga.kicad_pcb" "$DIR/lib/Apple/820-02020.kicad_pcb"
cp "$K/starfish.kicad_pcb"  "$DIR/lib/Apple/A2338 820-02773(M2) boardview.kicad_pcb"
cp "$K/tomu-fpga.kicad_pcb" "$DIR/lib/Lenovo/HY568_NMD711R20_View.kicad_pcb"
cp "$K/tomu-fpga.kicad_pcb" "$DIR/lib/asus/GA503QS_2.0.kicad_pcb"
cp "$K/tomu-fpga.kicad_pcb" "$DIR/lib/phones/iPhone13ProMAX/iPhone13ProMax Boardview.kicad_pcb"

(cd "$ROOT/src/backend" && go build -o "$DIR/server" .)
echo "lookup test server: http://127.0.0.1:$PORT  (library $DIR/lib)"
cd "$DIR"
PORT=$PORT BIND_HOST=127.0.0.1 DATA_DIR="$DIR/data" LIBRARY_DIR="$DIR/lib" STATIC_DIR="$DIR/static" \
  BOARDDB_PATH="$ROOT/Board Database/boards.db" exec ./server
