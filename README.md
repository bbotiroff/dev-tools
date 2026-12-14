# 🛠️ Dev-Tools

A comprehensive macOS development environment setup with enhanced shell features, git workflow improvements, and modern developer tooling.

## 📋 Table of Contents

- [Overview](#overview)
- [⚠️ Important: Installation Location](#️-important-installation-location)
- [Prerequisites](#prerequisites)
- [Installation](#installation)
- [Updating](#updating)
- [Features](#features)
- [Command Reference](#command-reference)
- [What Gets Installed](#what-gets-installed)
- [Troubleshooting](#troubleshooting)
- [Contributing](#contributing)

## Overview

Dev-Tools is a curated collection of shell enhancements, git shortcuts, and development utilities designed to supercharge your macOS development workflow. It provides:

- ⚡ **Lightning-fast git operations** with smart shortcuts
- 🌳 **Advanced worktree management** for parallel development
- 🎨 **Beautiful, informative shell prompts** with git integration
- 🤖 **Claude Code integration** with custom status line
- 📦 **One-command installation** of essential dev tools
- 🔄 **Smart update system** with automatic backups

## ⚠️ Important: Installation Location

> **CRITICAL**: This project **MUST** be cloned to `~/Workspace/dev-tools`

The installation scripts and shell configurations are hardcoded to expect the dev-tools in this exact location. Installing elsewhere will cause the setup to fail.

```bash
# ✅ CORRECT location
~/Workspace/dev-tools

# ❌ WRONG locations
~/dev-tools
~/Documents/dev-tools
/usr/local/dev-tools
```

## Prerequisites

- macOS on Apple Silicon (the Herdr app needs it; the rest also runs on Intel, untested)
- Admin access (for Homebrew installation)
- Terminal access (Terminal.app, iTerm2, or similar)

## Installation

### New Mac: one command

```bash
/bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/bbotiroff/dev-tools/master/bootstrap.sh)"
```

`bootstrap.sh` asks for your password once, installs Homebrew (which brings the Xcode Command Line Tools and git), clones this repo to `~/Workspace/dev-tools` and runs `install.sh`. Use `bash -c` as shown rather than `curl … | bash`: through a pipe, the password prompts don't work.

`install.sh` doesn't stop at a failed step. At the end it lists the steps that failed and what is left to do by hand:
- `gh auth login`, then `gh auth setup-git`
- `claude`, to sign in to Claude Code
- `git config --global user.name` and `user.email`
- copy `~/.ssh` and `~/.aws` from the old Mac
- open Herdr once and run `dtu`, if the Herdr app hadn't started during the install

Both scripts are safe to run again; a second run retries what failed.

### Manual installation

Git has to be installed first (`xcode-select --install`).

1. **Create the Workspace directory** (if it doesn't exist):
   ```bash
   mkdir -p ~/Workspace
   ```

2. **Clone the repository to the CORRECT location**:
   ```bash
   cd ~/Workspace
   git clone https://github.com/bbotiroff/dev-tools.git
   cd dev-tools
   ```

3. **Run the installation script**:
   ```bash
   bash install.sh
   ```

4. **Restart your terminal** or source your profile:
   ```bash
   source ~/.zshrc
   ```

The installation will:
- Install Homebrew (if not present)
- Install the CLI tools and applications in the `Brewfile`
- Configure your shell with enhancements
- Set up git shortcuts and worktree management
- Install Claude Code, its statusline, skills and plugins
- Build the review-me plugin and install the Herdr app's mods

## Updating

### For Existing Installations

If you already have dev-tools installed and want to apply the latest updates:

#### Option 1: Quick Update (Recommended)
```bash
devtools-update
# or use the short alias
dtu
```

#### Option 2: Manual Update
```bash
cd ~/Workspace/dev-tools
bash update.sh
```

The update process will:
- ✅ Pull latest changes from git
- ✅ Install any missing formulae from the `Brewfile` (apps are installed only by `install.sh`)
- ✅ Install Claude Code plugins listed in `claude/settings.defaults.json`
- ✅ Fix configuration issues
- ✅ Create backups before making changes
- ✅ Validate the installation

## Features

### 🚀 Git Shortcuts

Enhanced git workflow with smart commands:

| Command | Description |
|---------|-------------|
| `gs` | Git status |
| `gb` | Git branch list |
| `gd` | Git diff |
| `gpush` | Push current branch with upstream |
| `gnb <name>` | Create and switch to new branch |
| `gnbb <name>` | Create branch with "bbotirov/" prefix |
| `gbs <name>` | Smart branch switch (create if doesn't exist) |
| `gcall <msg>` | Add all files and commit |
| `gdeletebranches` | Delete all local branches except main ones |

### 🌳 Worktree CLI

Advanced git worktree management with the `wt` command:

| Command | Description |
|---------|-------------|
| `wt add <name>` | Create new worktree with full project copy |
| `wt list` | List all active worktrees |
| `wt rm <name>` | Remove specific worktree |
| `wt clean` | Remove ALL worktrees (use with caution!) |
| `wt help` | Show worktree help |

**Features:**
- Automatically opens new terminal in worktree
- Copies all files including .gitignore'd ones
- Progress indicators for all operations
- Cross-platform terminal support

### ⌨️ Keyboard Shortcuts

| Shortcut | Action |
|----------|---------|
| `Ctrl+G` | Navigate to ~/Workspace |
| `Option+Enter` | Insert newline without executing |

### 🎨 Shell Enhancements

- **Git-aware prompt** showing branch and dirty state
- **Colored output** for ls, grep, and man pages
- **Enhanced tab completion** with visual styling
- **10,000 command history** with search
- **Base64 utilities** (`baseen`/`basede`)

### 🤖 Claude Code Integration

Custom statusline (`~/.claude/statusline-command.sh`). The main row shows, left-to-right:
- `user@dir` — bold cyan user + bold blue path (with `~` for `$HOME`)
- Git branch + dirty flag `*` + ahead/behind arrows `↑N`/`↓N`
- Model name in magenta, e.g. `[Opus 4.8]`
- Reasoning-effort badge when set, e.g. `[xhigh]`
- Language badge — Node `vXX/pkgmgr` (JS/TS), `go X.Y[/framework]` (Go), or `dotnet X.Y[/framework]` (.NET)
- AWS profile (when `$AWS_PROFILE` or `$AWS_VAULT` is set)
- Output style name (when non-default)

Below the main row, two columns joined by a dim `│`: limits on the left, money on the right.

```
Context  ▆▆▆▁▁▁▁▁▁▁  30%  296k / 1.0M  │ Session    $11.78   open 1h 7m · +382 / −2
Week     ▆▁▁▁▁▁▁▁▁▁   9%  Dec 10 10am  │ Today      $91.80
  8% Fable · ~1% Opus 5.5              │ This week  $91.80   since Dec 3 11:19am
Fable    ▆▆▁▁▁▁▁▁▁▁  16%  of 50% week  │ Cache      100% hit · warm until 11:20pm
```

Bars are 10 cells, `▆` used and a dim `▁` free: green < 50%, yellow 50–84%, **red ≥ 85% used**. `▆` stops short of the top of the line, so bars on neighbouring rows don't merge. When the terminal is narrower than both columns (`$COLUMNS`), the right column prints under the left one. A cell whose data is missing is left out.

**Left column — limits**
- **Context** — this session's context window, in tokens (exact `total_input_tokens` when given, else derived from `used_percentage`).
- **5 hours** and **Week** — read straight from Claude Code's stdin (`rate_limits.*`), with the reset time; appear only for Pro/Max subscribers after the first API response, and only for windows the plan has (some plans have no 5-hour window). Weekly limits come as percentages only: there are no token totals behind them. The week's figure is the newer of Claude Code's and the cached response's (they can lag each other).
- **The week by model** — one line under Week, by share of the week, each percentage and name in the model's colour (Opus orchid, Sonnet blue, Haiku green, Fable orange, others grey). A model with its own weekly window (Fable) shows Anthropic's exact share of the week (`used_percent_of_weekly`). Every other model is an **estimate** (`~21% Opus 5.5`): the rest of the weekly percentage split by each model's spend this week, tracked for Today / This week (so it starts counting when tracking does). Use with no tracked spend to split it by shows as a grey `~N% Other models`.
- **Per-model weekly windows** (e.g. **Fable**) — its own bar, with the share of the week it may use (`of 50% week`, from `weekly_scoped_shares`). These are *not* in the stdin payload, so they are fetched out-of-band from `GET /api/oauth/usage` (OAuth token from the macOS keychain) and cached at `~/.claude/cache/statusline-usage.json`. The render path never makes a network call: it reads the cache instantly and forks a detached refresh when the cache is older than 60s. Consequences: a per-model row is **absent on a cold start** and appears within one `refreshInterval`, and its number can lag reality by up to ~a minute. Rows the server reports drive the list, so Opus/Sonnet windows would appear automatically if added. Set `CLAUDE_STATUSLINE_NO_FETCH=1` to disable the fetch entirely.

**Right column — money**
- **Session** — this session's cost at API prices (not a plan's bill), how long it has been open, and lines added and removed, from stdin's `cost`.
- **Today** and **This week** — every session's spend (the week follows the weekly limit's reset), from Claude Code's own per-session cost: each redraw adds how much its session's cost grew since its last redraw to an hourly bucket in `~/.claude/cache/statusline-cost.tsv` (0600, two weeks kept, shared by all sessions under a lock). A session first seen only sets its starting point, so spend from before tracking isn't counted; until tracking is a week old the row says `since …`. Sessions without a status line (`claude -p`) aren't counted.
- **Cache** — the prompt cache's hit rate over the session's requests and when the 1-hour cache goes cold; once cold it says so in yellow, with how much the next send writes again, from stdin's `prompt_cache`.

Context/token data reads Claude Code's native `context_window` JSON fields — no estimation. `settings.json.template` also sets `refreshInterval: 10` (seconds) so the bars tick while idle, not only on redraw events. The `update.sh` script keeps the script in sync and merges only the `statusLine` block into your `~/.claude/settings.json`, preserving any other personal keys (plugins, voice, etc.).

### 🔧 Development Tools

Quick access to tools:

| Alias | Description |
|-------|-------------|
| `devtool` | Open dev-tools in VS Code |
| `devtool update` | Pull latest changes and run `update.sh` (same as `dtu`) |
| `devtool help` | Show `devtool` subcommand usage |
| `k` | kubectl shortcut |
| `dcup` | docker-compose up |
| `dcupd` | docker-compose up -d |
| `ll` | Detailed list with hidden files |

## Command Reference

### Complete Git Functions

| Function | Usage | Description |
|----------|-------|-------------|
| `parse_git_branch()` | Automatic | Shows git branch in prompt |
| `gpush()` | `gpush` | Push with upstream tracking |
| `gnb()` | `gnb feature-x` | Create and switch branch |
| `gnbb()` | `gnbb feature-x` | Create bbotirov/feature-x |
| `gs()` | `gs` | Git status |
| `gd()` | `gd` | Git diff |
| `gb()` | `gb` | List branches |
| `gbs()` | `gbs main` | Smart branch switch |
| `gcall()` | `gcall "message"` | Add all and commit |
| `gdeletebranches()` | `gdeletebranches` | Clean local branches |

### Utility Functions

| Function | Usage | Description |
|----------|-------|-------------|
| `baseen()` | `baseen "text"` | Base64 encode |
| `basede()` | `basede "encoded"` | Base64 decode |
| `find_man()` | `find_man ls "sort"` | Search man pages |
| `devtools-update()` | `devtools-update` | Update dev-tools |

## What Gets Installed

The list lives in the `Brewfile`; Claude Code comes from its own installer.

### CLI Tools
- `kubectx` - Kubernetes context switcher
- `awscli` & `awscli-local` - AWS command line interface
- `minikube` - Local Kubernetes
- `helm` - Kubernetes package manager
- `azure-cli` - Azure CLI
- `jq` - JSON processor
- `k9s` - Kubernetes CLI UI
- `node`, `nodenv` & `nvm` - Node.js management
- `fzf` - fuzzy finder (`aws-ctx`, `brunoc`)
- `gh` - GitHub CLI (`ghs` is `gh stack`)
- `go` - builds the review-me plugin
- `herdr` - Herdr in the terminal

### Applications
- Visual Studio Code, with the Bruno extension (the engine of the bruno-client mod)
- Docker Desktop
- Postman
- Another Redis Desktop Manager
- PowerShell
- 1Password
- Google Chrome
- MongoDB Compass
- Herdr (the desktop app)
- Bruno
- Claude Code (native installer, in `~/.local/bin`)

### Claude Code
- The statusline (`claude/statusline-command.sh`) and the skills in `claude/skills`
- The plugins and preferences in `claude/settings.defaults.json`. They only fill in what your `~/.claude/settings.json` doesn't already set, so a model or plugin you change locally stays changed after `dtu`. To turn a listed plugin off, set it to `false`.

### Zsh Plugins
- `zsh-autosuggestions` - Fish-like autosuggestions
- `zsh-syntax-highlighting` - Syntax highlighting
- `zsh-history-substring-search` - History search
- `zsh-navigation-tools` - Navigation utilities

## Troubleshooting

### Common Issues

**Issue: Command not found after installation**
```bash
source ~/.zshrc
```

**Issue: Worktree commands not working**
- Ensure you're in a git repository
- Check that you have at least one commit

**Issue: Update fails with git errors**
- Commit or stash your local changes
- Run `git status` in ~/Workspace/dev-tools

**Issue: Zsh plugins not working**
```bash
brew reinstall zsh-autosuggestions zsh-syntax-highlighting
source ~/.zshrc
```

### Validation

Check if everything is installed correctly:
```bash
cd ~/Workspace/dev-tools
bash update.sh  # This includes validation
```

### Manual Cleanup

If you need to remove old installations:
```bash
rm -rf ~/.zsh/zsh-autosuggestions
```

## Contributing

1. Fork the repository
2. Create a feature branch (`gnb your-feature`)
3. Make your changes
4. Test with `bash update.sh`
5. Commit your changes (`gcall "Add feature"`)
6. Push to your fork (`gpush`)
7. Create a Pull Request

### For Team Members

To deploy updates to the team:
1. Push changes to main branch
2. Notify team to run `devtools-update` or `dtu`
3. Updates are applied automatically with backups

## License

This project is for internal use. Please consult with the team before sharing externally.

## Support

For issues or questions:
- Check the [Troubleshooting](#troubleshooting) section
- Run validation: `bash ~/Workspace/dev-tools/update.sh`
- Contact the development team

---

**Remember**: Always clone to `~/Workspace/dev-tools` for proper functionality! 🎯