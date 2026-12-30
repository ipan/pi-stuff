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

# Install the workflow packages from editable checkouts, not Pi's Git cache.
github_dir="$HOME/Github"
mkdir -p "$github_dir"

for repo in greenfield iterative-development; do
  checkout="$github_dir/$repo"
  if [[ ! -e "$checkout" ]]; then
    git clone "https://github.com/ivan-pan-tfs/$repo.git" "$checkout"
  fi
  packages+=("$checkout")
done

for pkg in "${packages[@]}"; do
  echo "==> pi install $pkg"
  pi install "$pkg"
done

# roborev skills are not a Pi package; the roborev CLI installs them itself.
# Official install paths (https://roborev.io/docs/installation/):
# macOS -> Homebrew core; Linux -> install script (~/.local/bin).
if ! command -v roborev >/dev/null; then
  echo "roborev is not installed."
  if [[ "$(uname -s)" == "Darwin" ]] && command -v brew >/dev/null; then
    install_cmd='brew install roborev'
  else
    install_cmd='curl -fsSL https://roborev.io/install.sh | bash'
  fi
  if [[ -t 0 ]]; then
    read -r -p "Install it with '$install_cmd'? [y/N] " answer
    if [[ "$answer" =~ ^[Yy]$ ]]; then
      bash -c "$install_cmd"
      export PATH="$HOME/.local/bin:$PATH"
    fi
  else
    echo "Install it manually ($install_cmd), then re-run." >&2
  fi
fi

if command -v roborev >/dev/null; then
  echo "==> roborev skills -> ~/.agents/skills"
  roborev agent skills install --path "$HOME/.agents/skills" --agent claude
else
  echo "Skipping roborev skills." >&2
fi
