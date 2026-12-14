#!/bin/bash
# Sets up a new Mac with dev-tools in one command:
#
#   /bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/bbotiroff/dev-tools/master/bootstrap.sh)"
#
# Run it with bash -c as above, not `curl … | bash`: through a pipe, stdin is
# this script, so sudo and Homebrew's installer cannot ask for your password.
#
# In order, each skipped when already done (so it is safe to run again):
#   1. asks for your password once and keeps sudo fresh until it ends
#   2. installs Homebrew, which brings the Xcode Command Line Tools (git)
#   3. clones dev-tools into ~/Workspace/dev-tools, or fast-forwards it
#   4. runs its install.sh, which lists what failed and what is left to do
set -euo pipefail

DEV_TOOLS_REPO="${DEV_TOOLS_REPO:-https://github.com/bbotiroff/dev-tools.git}"
DEV_TOOLS_DIR="$HOME/Workspace/dev-tools"

say()  { printf '\033[0;34m==>\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33mWarning:\033[0m %s\n' "$*" >&2; }
die()  { printf '\033[0;31mError:\033[0m %s\n' "$*" >&2; exit 1; }

check_macos() {
  [[ "$(uname -s)" == "Darwin" ]] || die "dev-tools sets up macOS only."
}

keep_sudo() {
  say "Your password is asked once, for Homebrew and the apps it installs."
  sudo -v || die "sudo is needed to install Homebrew and the apps."
  # Refresh sudo's timestamp until this script exits ($$ is this script, also in the subshell).
  ( while kill -0 "$$" 2>/dev/null; do sudo -n true 2>/dev/null; sleep 50; done ) &
}

# Puts brew on this script's PATH: a fresh install is not on it yet.
find_brew() {
  local brew
  for brew in /opt/homebrew/bin/brew /usr/local/bin/brew; do
    if [[ -x "$brew" ]]; then
      eval "$("$brew" shellenv)"
      return 0
    fi
  done
  return 1
}

install_brew() {
  if find_brew; then
    say "Homebrew is installed"
    return 0
  fi
  say "Installing Homebrew and the Xcode Command Line Tools"
  NONINTERACTIVE=1 /bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)"
  find_brew || die "Homebrew was installed, but brew is in neither /opt/homebrew nor /usr/local."
}

check_git() {
  # Without the Command Line Tools, /usr/bin/git only opens an install dialog.
  xcode-select -p >/dev/null 2>&1 \
    || die "The Xcode Command Line Tools are missing: run xcode-select --install, then this again."
}

fetch_repo() {
  if [[ -d "$DEV_TOOLS_DIR/.git" ]]; then
    say "Updating $DEV_TOOLS_DIR"
    git -C "$DEV_TOOLS_DIR" pull --ff-only \
      || warn "Could not fast-forward $DEV_TOOLS_DIR: going on with the files already there."
  elif [[ -e "$DEV_TOOLS_DIR" ]]; then
    die "$DEV_TOOLS_DIR exists but is not a git checkout: move it aside, then run this again."
  else
    say "Cloning dev-tools into $DEV_TOOLS_DIR"
    mkdir -p "$(dirname "$DEV_TOOLS_DIR")"
    git clone "$DEV_TOOLS_REPO" "$DEV_TOOLS_DIR"
  fi
}

main() {
  check_macos
  keep_sudo
  install_brew
  check_git
  fetch_repo
  say "Running $DEV_TOOLS_DIR/install.sh"
  local status=0
  bash "$DEV_TOOLS_DIR/install.sh" || status=$?
  exit "$status"
}

# A test can set DEV_TOOLS_NO_MAIN=1, source this file and call one function.
# (A BASH_SOURCE check would not work: under bash -c there is no source file.)
[[ -n "${DEV_TOOLS_NO_MAIN:-}" ]] || main "$@"
