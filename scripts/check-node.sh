# Source this file before launching Node commands.
sam_flows_check_node() {
  node -e 'const [major, minor] = process.versions.node.split(".").map(Number); process.exit(major > 24 || (major === 24 && minor >= 9) ? 0 : 1)' 2>/dev/null
}

if ! sam_flows_check_node && [[ -s "${NVM_DIR:-$HOME/.nvm}/nvm.sh" ]]; then
  # nvm may inspect optional environment variables.
  set +u
  source "${NVM_DIR:-$HOME/.nvm}/nvm.sh" --no-use
  nvm use 24 >/dev/null 2>&1 || true
  set -u
fi

if ! sam_flows_check_node; then
  echo "Install Node.js 24.9 or later." >&2
  exit 1
fi
