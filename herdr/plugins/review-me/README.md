# review-me

A diff review pane for [Herdr](https://herdr.dev): read an agent's changes in a view that covers the
tab, comment on lines, and paste the comments into the agent's input.

It is a personal plugin, written to be small enough to audit. What it is allowed to touch is listed in
[SECURITY.md](SECURITY.md) and enforced by tests.

It never edits your files, never sends anything on its own, and never talks to a network itself. In
your repository it writes git's index when you stage or unstage with `Space`, and a commit when you
commit with `C`; both only on your key press. The one program it runs besides git is the one you pick
to suggest commit messages (`claude` or `codex`), and only after `C` and `y`; that program sends the
staged diff to its provider.

## Requirements

- Herdr 0.9.5 or newer, on macOS or Linux.
- git 2.45 or newer.
- Optionally, Claude Code (`claude`) or Codex (`codex`) on your `PATH` and logged in, to have commit
  messages suggested.
- Go 1.27 or newer, to build.
- A terminal with 24-bit colour and a dark background. Herdr panes provide the first.

## Building

The Makefile builds offline (`GOPROXY=off`), so the pinned dependencies must be in the Go module cache
first. This one command is the only step in the project that uses the network; it is run by the Go
toolchain, which verifies every download against `go.sum`:

```sh
go mod download
```

Then:

```sh
make build    # writes bin/review-me
make check    # go vet, gofmt, and all tests
```

The binary is pure Go (`CGO_ENABLED=0`); no C compiler is needed or used.

## Tests

The tests live in `test/`, apart from the code, in the shape of `internal/`:

```
internal/ui/tree.go  →  test/ui/tree/tree_tree_rows_test.go  →  TestTreeRows_AFoldedFolderHidesWhatIsInIt
```

- One folder per source file, `test/<package>/<source file>/`, and one file per function or method
  tested, `<source file>_<function>_test.go`.
- A test's name starts with what it tests: `Test<Function>_<Behaviour>`, or
  `Test<Type>_<Method>_<Behaviour>` for a method.
- Helpers that several folders of one package share are in a small package beside them
  (`test/ui/uitest`, `test/git/gittest`, …). Helpers of one folder are in its `helpers_test.go`.
- Tests in another folder see only exported names, so the names the tests need are exported.
- Nothing under `test/` is built into the plugin; `TestSecurity_TestCodeIsNeverPartOfThePlugin` checks that.
- `main_test.go` and `security_test.go` stay at the root: Go cannot import `package main`, and the
  security tests check the whole module.

```sh
go test ./test/ui/tree/ -run TestTreeRows           # one function's tests
go test -coverpkg=./internal/... ./test/...         # coverage of the plugin's code
```

## Installing

Herdr does not build this plugin: the manifest has no `[[build]]` step. Build it, then link the
directory:

```sh
make link     # builds, then: herdr plugin link <this directory>
```

`herdr plugin link` stores a snapshot of `herdr-plugin.toml`. After changing the manifest, run
`make link` again. After changing code, `make build` is enough. `make unlink` removes the plugin from
Herdr and leaves the files alone.

## Opening the pane

Bind a key. In `~/.config/herdr/config.toml`:

```toml
[[keys.command]]
key = "prefix+d"
type = "plugin_action"
command = "bbotiroff.herdr-review-me.toggle"
description = "toggle review pane"
```

Reload Herdr's config (`prefix+shift+r`). Then, from your agent's pane, `prefix` `d` opens the review
over the whole tab, and the same keys close it. `prefix+d` is free in Herdr's default bindings; do not
use `prefix+r`, which is resize mode.

The review opens as a Herdr overlay. While it is open it covers the tab's other panes, the agent's
included; closing it, with `prefix` `d` or `q`, puts the layout and the focus back as they were. It is
still a pane of that tab, so moving the focus to another pane or tab leaves it open.

The pane reviews the directory of the pane it was opened from, so open it from your agent's pane.

There are three actions, all acting on the tab they are invoked in. Without a key they can be run as
`herdr plugin action invoke <action>`:

| Action | What it does |
| --- | --- |
| `bbotiroff.herdr-review-me.toggle` | Opens the review over the current tab, or closes it if it is open |
| `bbotiroff.herdr-review-me.open` | Opens the review over the current tab, or focuses it if it is open |
| `bbotiroff.herdr-review-me.close` | Closes the review pane |

## Reviewing

**1. Pick a scope.** A scope decides which changes are listed.

| Key | Scope | What it lists |
| --- | --- | --- |
| `u` | uncommitted | Everything that differs from the last commit, new files included |
| `b` | branch | Everything since the branch left its base: commits and uncommitted work |
| `t` | last turn | What changed since the agent's latest turn began |
| `g` | commits | One commit, or a range of commits |

**2. Pick a file.** The changed files are listed as a tree of the folders they are in, folders before
files. `j` / `k` move over folders and files alike. On a folder, `Enter` folds or unfolds it; `←`
folds it, or goes up to the folder above, and `→` unfolds it, or goes into it. A folded folder shows
the number of unsent comments inside it. On a file, `Enter` moves into its diff. A folder that holds
only one other folder shares a row with it (`docs/guide`).

Each file has a letter in front of its name. `?` in the pane shows the same list.

| Letter | Meaning |
| --- | --- |
| `A` | New file, whether or not git tracks it yet |
| `M` | Modified |
| `D` | Deleted |
| `R` | Renamed; the old name follows |
| `C` | Copied |
| `T` | Changed type, for example a file that became a symlink |
| `U` | Merge conflict |

In a pane 100 columns or wider the list and the diff are side by side, and the diff follows the list;
in a narrower pane one replaces the other. The list is 44 columns wide, and up to 60 when names are
longer, but never more than a third of the pane.

**3. Read the diff.** The whole file is shown, with each change where it is: removed lines in red
above the added lines that replace them, or, side by side, the whole old file beside the whole new
one. A file opens on its first change. `j` / `k` move line by line, `]` and `[` jump between changes,
`f` and `F` go to the next and previous file. The diff is unified; in a diff area 120 columns or wider
it is shown side by side. `|` switches between auto, unified and split. A file whose whole diff is
over 2 MiB shows only its changes, three lines of context around each, under their `@@` headers.

- **An edited line shows what changed in it.** A removed line is put beside the added line that is
  the same line after the edit, and the words that differ are on a stronger red and green than the
  rest of the line. A line that was only added, or only removed, has nothing beside it.
- **A file that is all new, or deleted whole, is never split.** It is drawn across the full width
  with one column of line numbers, whichever view is chosen.

**4. Comment.** `c` comments on the line under the cursor. For several lines, press `v`, move, then
`c`. Type, and press `Enter`.

**5. Send.** `s` asks whether to send your comments to the agent in this tab; `y` sends. They arrive
in the agent's input as one paste. **Nothing is submitted**: close the review with `q`, read them
there, and press Enter in the agent's pane yourself.

`?` in the pane lists every key.

### Scopes in detail

Files git ignores are never listed.

**Branch base.** The base is `base_branch` from the config if set; otherwise, when the branch is in a
[gh-stack](https://github.com/github/gh-stack) stack, the branch below it (the nearest one that still
exists and whose pull request is not merged, else the stack's trunk, as `origin/<trunk>` when there
is one), as `gh stack` makes the pull request's base; otherwise the remote's default branch (`origin/HEAD`), otherwise `main`, otherwise
`master`. `B` picks another: type to filter the branch list, or type any revision such as `HEAD~3` and
press Enter.

**Commits.** `G` opens the last 200 commits. Enter shows one. For a range, press Tab on one end, move
to the other end, and press Enter. `g` returns to the commits you picked.

**Last turn.** Each time an agent starts a turn in a git repository, the plugin records how the working
tree looked. The scope compares that record with the working tree now. It needs the plugin to have
been linked when the turn started; until then it says that no turn is recorded. Approving a permission
prompt in the middle of a turn does not start a new one.

### Staging in detail

In the uncommitted scope the list can stage and unstage, as an editor's source-control view does.

- Once something is staged the list has two sections: **Staged** at the top, **Changes** below it.
  With nothing staged there are no headings and the list looks as before.
- `Space` among the changes stages; among the staged files it unstages. It acts on what the cursor is
  on: a file, every file in a folder, or the whole section when the cursor is on its heading.
- `v` starts selecting rows; move, then `Space` acts on every selected file. `Esc` drops the
  selection. A selection belongs to the section it was begun in.
- After staging, the cursor stays in place among the changes, so `Space` again takes the next file.
- A file with some changes staged and some not is in both sections, each entry with the diff of its
  own part; the diff's title says which. For such a file `Space` asks first, because staging replaces
  what was staged of it and unstaging discards that.
- Only git's index changes. Your files are never touched, and nothing is ever committed.
- Not staged from the pane, each with a message saying why: a file that uses a filter program such
  as Git LFS or git-crypt, a file with a merge conflict, a nested repository or a submodule, and a
  name that is now a folder. Stage those with git. The other files of the same key press are still
  staged.
- Before anything is staged, the files are looked at again. If they changed since the pane last read
  them, nothing is done: the list and the diff are shown as they are now, and you press `Space` again.
- One key press stages at most 256 MiB of file content.

### Committing

In the uncommitted scope, with something staged, `C` commits it.

1. **Which program?** The first time, the pane asks which program writes your commit messages: Claude
   Code (`claude`) or Codex (`codex`), whichever are on your `PATH`, Claude first. Your pick is kept.
2. **Ask it?** The pane asks whether that program should suggest the message, how many lines of staged
   diff it would get, and where it sends them (Anthropic or OpenAI). `y` asks it, `n` lets you write the
   message yourself, `p` picks another program, any other key cancels.
3. **The message box** opens at once, and fills with the suggestion when it arrives, usually within a
   minute. You can type meanwhile; then your text is kept. Edit the message as you like; `Enter`
   finishes, `Alt+Enter` adds a line, `Esc` cancels and stops the program.
4. **The final question** says how many files are committed, with what subject, and which of your
   hooks will run. If a hook file has changes that are not committed, it warns you first: an agent may
   have edited it, and it runs now. `y` commits.
5. **The commit** runs with your hooks, as when you commit yourself. While it runs, a box shows what
   your hooks are running: how many programs, which ones (a hook by its name, a linter by its own name
   and arguments, such as `eslint --fix a.ts`) and for how long, those that have finished, and the last
   lines they printed. When it is done the pane says so, with how many programs ran and for how long,
   or shows what git or the hook printed when it refused; your message is then kept for the next `C`.
6. **When your hooks refuse it**, the box shows the end of what they printed, where the verdict
   usually is. `s` there sends all of it, with the names of the staged files, to the agent in the tab,
   so that it can fix what they found: the same question as for comments, pasted into its input, nothing
   submitted. The agent is asked not to stage or commit. When its fix is in, look at it, stage it with
   `Space`, and press `C`: the box opens on your kept message, without asking for a new one (empty it
   and press `Esc` if you want one).

The program is given fixed instructions and the staged diff, nothing else from your repository: no
unstaged change, no untracked file. A diff over 100 KB is cut, after git's summary of the staged files.
It runs with no tools (`codex` in its read-only sandbox), in an empty folder outside your repository,
without your settings for it (hooks, MCP servers, plugins), and is stopped after 3 minutes. SECURITY.md
has the exact commands.

Every y/n question in the pane, what a running commit's hooks are doing, and the output of a hook that
refuses a commit open as a box in the middle of the screen. Any key but `s` closes the hook's output
box without acting on it.

What is committed is exactly what is staged when you confirm. If anything staged changed while the
message was being written, down to a file's content, the pane shows the list as it is now and opens
the box again. If it changes after you confirm, nothing is committed. If a hook changes what is
committed, the pane names the files. The final question shows the message itself, not only its
subject, and the hooks and other programs the commit runs. A message longer than it can show is
announced, and any key other than `y` goes back to the box. The commit runs with your environment,
your identity and global git configuration included. There is no amend, no push, and no commit during
a merge or rebase.

### Comments in detail

- A comment belongs to a file and a range of lines, and remembers those lines as they were.
- It is numbered by the new version's lines. A comment on removed lines only uses the old line numbers
  and says "removed line".
- A range must stay inside one hunk. Only a file too large to show whole has more than one.
- Comments are drawn under the last line they are about. The file list shows how many unsent comments
  each file has.
- `e` edits and `d` deletes the comment under the cursor. `l` lists all comments; Enter goes to one.
  `n` and `N` step through the comments on files of the current scope.
- A comment is saved when you press `Enter`, and is still there after the pane is closed and opened
  again. One you are still typing when the pane closes, or when you press `Ctrl+C`, is saved too;
  `Esc` is what discards it.
- When the text of the lines a comment is about changes, the comment is kept and marked "outdated".
  The same lines shown in another scope are not a change.

Writing a comment: `Enter` saves, `Alt+Enter` or `Ctrl+J` starts a new line, `Esc` cancels. The arrow
keys, `Home`, `End`, `Backspace`, `Delete`, `Ctrl+A`, `Ctrl+E`, `Ctrl+U`, `Ctrl+K` and `Ctrl+W` work, and
so does pasting.

### Sending in detail

- Comments go to an agent in the same tab as the review pane. With several agents there, you choose.
  With none, nothing is sent.
- The agent's state is checked at the moment of sending. If it is at a permission prompt or a
  question, or still starting, nothing is sent, because pasted text could answer a prompt. If it is
  idle, done or working, one `y` sends. In any other state, including when Herdr cannot tell what the
  agent is doing, you are asked a second time.
- What is sent: the `review_prefix` from the config, if any, then each comment with its file, its
  lines, those lines quoted (at most 10, each cut at 300 columns), and your text.
- Sent comments stay visible, marked "sent", and are never sent twice. `x` clears them. Editing a sent
  comment makes it unsent again, since the agent has the old text.
- If anything goes wrong, nothing is marked sent. If Herdr fails after the paste was requested, the
  pane says the comments may or may not have arrived: close the review and look at the agent's input
  before sending again.
- The review covers the agent's pane, so you cannot watch the agent while deciding to send. The state
  check above is what stands in for looking; when Herdr cannot tell the state, the question says so
  and you can close the review to look first. Your comments are kept either way.

## Keys

| Key | Action |
| --- | --- |
| `j` `k`, `↓` `↑` | Move in the list or the diff |
| `PageDown` `PageUp`, `Home` `End` | Move a page; first and last |
| `Enter`, `Tab` | Into the diff; `Tab` also goes back. On a folder, `Enter` folds or unfolds it |
| `Space` | In the list, uncommitted scope: stage, or unstage what is staged (a file, a folder, a section, a selection) |
| `Esc` | Drop a selection; back to the list |
| `]` `[` | Next and previous change |
| `f` `F` | Next and previous file |
| `←` `→` | In the list: fold a folder or go up to it, unfold it or go into it. In the diff: scroll long lines sideways |
| `\|` | Diff view: auto, unified, split |
| `u` `b` `t` `g` | Scope: uncommitted, branch, last turn, commits |
| `B`, `G` | Pick the base branch; pick commits |
| `r` | Refresh |
| `v` | Select a range of lines; in the list, several rows to stage or unstage together |
| `c` | Comment on the line or the selection |
| `e`, `d` | Edit, delete the comment under the cursor |
| `n` `N` | Next and previous comment |
| `l` | List all comments |
| `s` | Send the unsent comments to the agent |
| `C` | Commit what is staged; the program you pick can suggest the message (`p` in its question picks another) |
| `x` | Clear the comments already sent |
| `?` | Show every key |
| `q`, `Ctrl+C` | Quit (closes the pane) |

In a list you filter by typing (branches, commits, comments, agents): `↑` `↓` move, `Enter` chooses,
`Esc` cancels, `Backspace` deletes, `Ctrl+U` clears. Letters there are always filter text.

## Configuration

Settings live in `config.toml` in the directory printed by:

```sh
herdr plugin config-dir bbotiroff.herdr-review-me
```

[config.example.toml](config.example.toml) lists every setting. An unknown setting or a bad value is
reported in the pane rather than ignored.

| Setting | Default | Meaning |
| --- | --- | --- |
| `default_scope` | `"uncommitted"` | Scope the pane opens in: `uncommitted`, `branch` or `last-turn` |
| `base_branch` | detected | What the branch scope compares with |
| `diff_view` | `"auto"` | `auto`, `unified` or `split` |
| `review_prefix` | none | Text placed above the comments when they are sent |

## Limitations

- macOS and Linux only.
- The colours assume a dark terminal background, and there is one colour set.
- Linked plugins only: `herdr plugin install` from GitHub will register it but not build it.
- The list refreshes when the pane regains focus, if Herdr passes that on, and when you press `r`. It
  does not watch files.
- A git command that takes longer than 15 seconds is stopped, and the pane does not respond while one
  is running.
- A new, untracked file over 1 MiB is not shown. A file whose whole diff is over 2 MiB shows only its
  changes, and one whose changes alone are over 2 MiB is not shown. Binary files are not shown. A file
  renamed or with its mode changed, but with the same content, shows only that note.
- Syntax colours are worked out for the new version as a whole (hunk by hunk for a file shown by its
  changes alone). Removed lines are coloured on their own, so one inside a multi-line string or
  comment can be coloured wrongly. A file over 256 KiB, or
  with a line over 2,000 bytes, is shown without colour, and so is the rest of a file once colouring
  it has taken 400 ms.
- Characters that draw nothing are shown as `�`, on screen and in what is sent. That includes the
  joiners and variation selectors inside some emoji.
- git's hooks and filter programs are never run. A modified file kept in Git LFS is therefore
  compared as the file itself, not as its LFS pointer, and may be too large to show.
- In the split view a comment on a replaced line goes on the new line. To comment on the removed line
  itself, switch to the unified view with `|`.
- Comments do not follow code that moves; they are marked outdated instead.
- A new file is marked `A` whether or not it has been added with `git add`; git itself marks the
  second kind `??`. `git status` tells the two apart when that matters.
- The help screen does not scroll. It needs a pane at least 40 rows tall to show in full.
- Committing runs your hooks. The pane warns about changed files in the hooks folder and the hook
  frameworks' configuration, not about every script a hook may call.
- The box that shows what a commit's hooks run asks Herdr four times a second, so a program that ends
  sooner may not be listed; what it printed still shows. It cannot tell whether a program passed or
  failed, only the hook's output says that. A pane started by hand, outside Herdr, shows only the output.
  A commit the agent makes in its own pane is not shown at all.
- A commit message is suggested by `claude` or `codex` only, with that program's default model. It
  sends the staged diff to its provider; unstage a secret first, or write the message yourself. If
  your login for it depends on its settings file, the request fails and the box says why.
- Staging is for whole files. There is no staging of single hunks or lines.
- Staging from the pane does not run your git hooks, and a file with a filter program (Git LFS,
  git-crypt) cannot be staged from it.
- A submodule is listed when it points at another commit, never for changes inside it, and it cannot
  be staged from the pane.
- In the uncommitted scope a file that is partly staged is listed twice, and what is not staged of
  it is compared with what is staged, not with the last commit.
- Two review panes open on the same checkout each keep their own copy of the comments; the one that
  saves last wins.
- **Sending relies on the agent's program accepting pasted text as a paste** (bracketed paste). The
  agents Herdr supports do. A program that does not would receive each line as if Enter had been
  pressed after it.
- Last turn: a new untracked file larger than 1 MiB is left out of the record, and so are new files
  beyond 64 MiB in total. Such a file does not appear as new; one that was in the record and has since
  grown past 1 MiB is listed as changed, without its content. If the agent writes a file in the
  instant its turn starts, that write may already be in the record.
- Last turn is per checkout, not per agent: with two agents in one checkout, it follows whichever
  started a turn most recently.
- `Esc` followed by another key within a twentieth of a second is read as `Alt` plus that key, which
  is how terminals encode it.

## In the Herdr desktop app

The Herdr desktop app (Herdr.app) has the same reviewer as a mod: `herdr/gui/mods/review-me`, installed
by `herdr/gui/install.sh`. It runs this binary as its engine (`review-me engine …`, see SECURITY.md,
"The desktop app's mod") and shares this plugin's settings, comments and last turn. See
`herdr/gui/README.md` for how it differs.

## Troubleshooting

```sh
herdr plugin list --plugin bbotiroff.herdr-review-me --json   # check "warnings"
herdr plugin log list --plugin bbotiroff.herdr-review-me      # exit status and output of each command
```

The log shows every run of the turn hook, one line each, for example
`w3:p1: idle -> working; turn started in /path/to/repo (snapshot 1a2b3c4d5e6f)`.

Everything the plugin has stored is under `data/` in its config directory; deleting that folder resets
it.
