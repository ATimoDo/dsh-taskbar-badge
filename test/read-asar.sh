#!/usr/bin/env bash
# Read a file inside the installed app.asar without hard-coding the product directory name.
# usage: read-asar.sh <path-relative-to-asar-root>
set -euo pipefail
APP=""
for d in /d/Apps/DeepSeek*/; do APP="$d"; done
if [ -z "$APP" ]; then echo "app directory not found" >&2; exit 1; fi
EXE=""
for f in "$APP"*.exe; do
  case "$f" in *[Uu]ninstall*) continue;; esac
  EXE="$f"
done
if [ -z "$EXE" ]; then echo "executable not found" >&2; exit 1; fi
REL="$1"
ELECTRON_RUN_AS_NODE=1 "$EXE" -e '
const fs = require("fs");
const file = process.argv[1] + "/resources/app.asar/" + process.argv[2];
process.stdout.write(fs.readFileSync(file, "utf8"));
' "$APP" "$REL"
