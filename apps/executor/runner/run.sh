#!/bin/sh
set -eu
umask 077
if [ "$1" = selftest ]; then
  python3 --version && node --version && g++ --version
  exit 0
fi
printf '%s' "$PEER_SOURCE" | base64 -d > source
unset PEER_SOURCE
case "$1" in
 python) exec python3 -I -B source ;;
 javascript) exec node --no-addons --max-old-space-size=64 source ;;
 cpp) g++ -std=c++20 -O0 -pipe -x c++ source -o program && exec ./program ;;
 *) exit 64 ;;
esac
