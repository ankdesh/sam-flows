#!/usr/bin/env bash
set -euo pipefail

script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
needs_node=false
for argument in "$@"; do
  case "$argument" in
    start|restart) needs_node=true ;;
    -h|--help|--dry-run) needs_node=false; break ;;
  esac
done
if "$needs_node"; then
  source "$script_dir/check-node.sh"
fi
exec python3 "$script_dir/serve_all.py" "$@"
