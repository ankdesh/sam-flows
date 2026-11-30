#!/usr/bin/env bash
set -euo pipefail

script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
root="$(cd -- "$script_dir/.." && pwd)"
cd -- "$root"

install_browser=false
install_python=false
for argument in "$@"; do
  case "$argument" in
    --browser) install_browser=true ;;
    --python-host) install_python=true ;;
    -h|--help)
      echo "Usage: scripts/setup-all.sh [--browser] [--python-host]"
      exit 0 ;;
    *) echo "Unknown option: $argument" >&2; exit 2 ;;
  esac
done

source "$script_dir/check-node.sh"
for tool in npm python3 "${CC:-cc}" flock; do
  if ! command -v "$tool" >/dev/null; then
    echo "Install $tool." >&2
    exit 1
  fi
done
python3 -c 'import sys; sys.exit("Install Python 3.12 or later.") if sys.version_info < (3, 12) else None'

echo "Installing Sam-flows from the npm lockfile."
npm ci
echo "Building the workflow editor and executors."
npm run build:editor

if "$install_python"; then
  python3 -m venv .workflow-state/python
  .workflow-state/python/bin/python -m pip install ./python
fi
if "$install_browser"; then
  npm exec -- playwright install chromium
fi

echo "Setup complete. Start the editor with scripts/serve-all.sh start."
