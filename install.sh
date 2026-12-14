#!/bin/bash
# Installs dev-tools on this Mac. bootstrap.sh runs it on a new machine, and it
# is safe to run again. A step that fails does not stop the others: the
# failures are listed at the end and make the exit status non-zero.

bbotiroffProfileFullPath="$( cd "$( dirname "${BASH_SOURCE[0]}" )" >/dev/null 2>&1 && pwd )"

# Native installs (Claude Code, Herdr's herdr-app link) put their commands here.
export PATH="$HOME/.local/bin:$PATH"

FAILED=()
NEXT_STEPS=()

# step "name" command [args…]: runs one step and records it if it fails.
step() {
  local name="$1"; shift
  echo
  echo "==> $name"
  if ! "$@"; then
    FAILED+=("$name")
    echo "⚠ $name failed"
  fi
}

# Puts brew on this script's PATH: right after a first install it is not on it yet.
findBrew() {
  local brew
  for brew in /opt/homebrew/bin/brew /usr/local/bin/brew; do
    if [[ -x "$brew" ]]; then
      eval "$("$brew" shellenv)"
      return 0
    fi
  done
  return 1
}

installBrew() {
  if ! findBrew; then
    /bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)" || return 1
    findBrew || return 1
  fi

  # Login shells (zsh reads ~/.zprofile) get brew on their PATH; added once.
  local line file
  line="eval \"\$($(command -v brew) shellenv)\""
  for file in ~/.zprofile ~/.bash_profile; do
    touch "$file"
    grep -qF "$line" "$file" || echo "$line" >> "$file"
  done
}

installPackages() {
  brew bundle --file="$bbotiroffProfileFullPath/Brewfile" --no-upgrade
}

setBBotiroffBashProfile() {
  profileString="source $bbotiroffProfileFullPath/bbotiroff-profile.sh"

  touch ~/.bash_profile

  if ! grep -q "$profileString" ~/.bash_profile 2>/dev/null ; then
    echo "export BBOTIROFF_DEV_TOOL_PATH=$bbotiroffProfileFullPath" >> ~/.bash_profile
    echo "$profileString" >> ~/.bash_profile
  fi
}

setBBotiroffZshProfile() {
  profileString="source $bbotiroffProfileFullPath/zsh/.zshrc"

  touch ~/.zshrc
  mkdir -p ~/Workspace
  mkdir -p ~/.nvm  # zsh/.zshrc loads nvm with NVM_DIR=~/.nvm

  if ! grep -q "$profileString" ~/.zshrc 2>/dev/null ; then
    local prefix
    prefix="$(brew --prefix 2>/dev/null || echo /opt/homebrew)"

    echo "export BBOTIROFF_DEV_TOOL_PATH=$bbotiroffProfileFullPath" >> ~/.zshrc
    echo "$profileString" >> ~/.zshrc

    # The zsh plugins (installed from the Brewfile) have to be at the end of the file
    echo "source $prefix/share/zsh-autosuggestions/zsh-autosuggestions.zsh" >> ~/.zshrc
    echo "source $prefix/share/zsh-syntax-highlighting/zsh-syntax-highlighting.zsh" >> ~/.zshrc
    echo "source $prefix/share/zsh-history-substring-search/zsh-history-substring-search.zsh" >> ~/.zshrc
    echo "source $prefix/share/zsh-navigation-tools/zsh-navigation-tools.plugin.zsh" >> ~/.zshrc
  fi
}

installClaudeCode() {
  # The native install (~/.local/bin/claude, first on PATH) keeps itself up to date.
  # Another claude found first (Homebrew, npm, an app's copy) may be too old to read
  # the plugin marketplace, so the native one is installed in front of it.
  local native="$HOME/.local/bin/claude"
  if [[ -x "$native" ]]; then
    echo "✓ Claude Code is installed: $("$native" --version 2>/dev/null)"
    "$native" update </dev/null || echo "⚠ claude update failed: going on with this version"
    return 0
  fi
  local other
  other="$(command -v claude 2>/dev/null)"
  if [[ -n "$other" ]]; then
    echo "Found $other ($("$other" --version 2>/dev/null)): installing the native Claude Code in front of it"
  fi
  curl -fsSL https://claude.ai/install.sh | bash && [[ -x "$native" ]]
}

setupClaudeCode() {
  echo "Setting up Claude Code configuration..."

  # Create .claude directory if it doesn't exist
  mkdir -p ~/.claude

  # Copy statusline script
  if [ -f "$bbotiroffProfileFullPath/claude/statusline-command.sh" ]; then
    cp "$bbotiroffProfileFullPath/claude/statusline-command.sh" ~/.claude/statusline-command.sh
    chmod +x ~/.claude/statusline-command.sh
    echo "✓ Claude Code statusline script installed"
  fi

  # Setup settings.json: settings.defaults.json (plugins, model, …) fills what is
  # missing, existing settings win over it, and the template (statusLine) wins over both.
  local defaults="$bbotiroffProfileFullPath/claude/settings.defaults.json"
  local template="$bbotiroffProfileFullPath/claude/settings.json.template"
  local settings="$HOME/.claude/settings.json"
  if ! command -v jq &> /dev/null; then
    echo "⚠ jq not found: add $template and $defaults to $settings by hand"
    return 1
  fi
  if [ -f "$settings" ]; then
    cp "$settings" "$settings.backup"
    if jq -s '.[0] * .[1] * .[2]' "$defaults" "$settings" "$template" > "$settings.tmp"; then
      mv "$settings.tmp" "$settings"
      echo "✓ Claude Code settings updated (existing settings preserved)"
    else
      rm -f "$settings.tmp"
      echo "⚠ Could not merge $settings (is it valid JSON?)"
      return 1
    fi
  else
    jq -s '.[0] * .[1]' "$defaults" "$template" > "$settings" || return 1
    echo "✓ Claude Code settings created"
  fi

  # Install user-level skills
  if [ -d "$bbotiroffProfileFullPath/claude/skills" ]; then
    mkdir -p ~/.claude/skills
    local skill_path
    for skill_path in "$bbotiroffProfileFullPath/claude/skills"/*/; do
      [ -d "$skill_path" ] || continue
      local skill_name; skill_name=$(basename "$skill_path")
      cp -R "$skill_path" "$HOME/.claude/skills/$skill_name"
      echo "✓ Installed skill: $skill_name"
    done
  fi

  echo "✓ Claude Code setup complete!"
}

setupClaudePlugins() {
  bash "$bbotiroffProfileFullPath/claude/install-plugins.sh"
}

setupReviewMe() {
  # The review-me plugin (and the engine of the Herdr app's review mod) builds
  # offline, from the module cache: this is the one download it needs.
  local plugin="$bbotiroffProfileFullPath/herdr/plugins/review-me"
  command -v go >/dev/null 2>&1 || { echo "⚠ go is not installed"; return 1; }
  (cd "$plugin" && go mod download) || return 1
  command -v herdr >/dev/null 2>&1 || return 0
  # Link it into Herdr once; herdr/gui/install.sh rebuilds it on later runs.
  if herdr plugin list 2>/dev/null | grep -F "bbotiroff.herdr-review-me" | grep -qF "[local:$plugin]"; then
    echo "✓ review-me is linked into Herdr"
  else
    make -C "$plugin" link || return 1
  fi
}

setupHerdrApp() {
  # The Herdr desktop app's mods. The app makes its home folder on its first
  # launch, so open it once and wait for the folder.
  local appHome="${HERDR_APP_HOME:-$HOME/.config/herdr-app}"
  if [[ ! -d "$appHome" ]] && open -a Herdr 2>/dev/null; then
    echo "Opened Herdr once, so it makes $appHome (if macOS asks, choose Open)..."
    local i
    for i in $(seq 60); do
      [[ -d "$appHome" ]] && break
      sleep 1
    done
  fi
  if [[ ! -d "$appHome" ]]; then
    NEXT_STEPS+=("Open Herdr once, then run dtu: it installs the Herdr app's mods")
    return 0
  fi
  bash "$bbotiroffProfileFullPath/herdr/gui/install.sh"
}

summary() {
  echo
  if [[ ${#FAILED[@]} -eq 0 ]]; then
    echo "✓ dev-tools are installed."
  else
    echo "⚠ dev-tools are installed, except for these steps (run install.sh again to retry):"
    printf '   - %s\n' "${FAILED[@]}"
  fi
  echo
  echo "Left to do by hand:"
  local next
  for next in \
    "Reopen your terminal" \
    "${NEXT_STEPS[@]}" \
    "gh auth login, then gh auth setup-git: GitHub sign-in for git and gh" \
    "claude: sign in to Claude Code" \
    "git config --global user.name / user.email" \
    "Copy your SSH keys (~/.ssh) and AWS config (~/.aws) from the old Mac"; do
    [[ -n "$next" ]] && echo "   - $next"
  done
}

step "Homebrew" installBrew
step "Brewfile packages and apps" installPackages
step "bash profile" setBBotiroffBashProfile
step "zsh profile" setBBotiroffZshProfile
step "Claude Code" installClaudeCode
step "Claude Code settings and skills" setupClaudeCode
step "Claude Code plugins" setupClaudePlugins
step "review-me plugin" setupReviewMe
step "Herdr app mods" setupHerdrApp
summary

[[ ${#FAILED[@]} -eq 0 ]]
