#!/usr/bin/env bash
# Install pi-stuff plus the third-party Pi packages and skills it is used with.
# Idempotent; safe to re-run. Usage: scripts/bootstrap.sh
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

command -v pi >/dev/null || { echo "pi not found on PATH" >&2; exit 1; }

packages=(
  "$root"
  "git:github.com/obra/superpowers"
  "https://github.com/cathrynlavery/diagram-design"
  "git:github.com/prime-radiant-inc/toolsmith"
)

for pkg in "${packages[@]}"; do
  echo "==> pi install $pkg"
  pi install "$pkg"
done

# roborev skills are not a Pi package; the roborev CLI installs them itself.
if ! command -v roborev >/dev/null; then
  echo "roborev is not installed."
  if command -v brew >/dev/null && [[ -t 0 ]]; then
    read -r -p "Install it with 'brew install kenn-io/tap/roborev'? [y/N] " answer
    if [[ "$answer" =~ ^[Yy]$ ]]; then
      brew install kenn-io/tap/roborev
    fi
  else
    echo "Install it manually (brew install kenn-io/tap/roborev), then re-run." >&2
  fi
fi

if command -v roborev >/dev/null; then
  echo "==> roborev skills -> ~/.agents/skills"
  roborev agent skills install --path "$HOME/.agents/skills" --agent claude
else
  echo "Skipping roborev skills." >&2
fi
