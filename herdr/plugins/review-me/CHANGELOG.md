# Changelog

All notable changes to review-me. Versions follow the `version` in `herdr-plugin.toml`.

## 0.1.0 — unreleased

### Send what your hooks printed to the agent, then commit again

When git or your hooks refuse a commit, the box that shows what they printed now offers `s`: it sends
all of it, with the names of the staged files, to the agent in the tab, so that it can fix what they
found. It goes the way comments go (same agents, same question, pasted and never submitted), through
one shared route in `internal/ui/send.go`. The text asks the agent not to stage or commit; you review
the fix, stage it, and press `C`, which now reopens a kept message directly instead of asking for a new
one. The desktop app's mod does the same, with the text from the engine's answer (`fix`).

- A long report kept only its first 64 KiB, where a hook's verdict rarely is. A commit's report now
  keeps its first 16 KiB and its last 48 KiB, with a line saying how much was left out, and the box
  shows its end. A successful commit that printed more than 64 KiB was reported as stopped after the
  commit was made; it no longer is.
- Escape sequences and rewritten lines are settled where the report is made (`tty.Printed`), so the
  pane, the app and the agent all read plain text. The escape scanner the commit box used is now
  `tty.Escapes`.
- SECURITY.md: "What your hooks printed, when they refused a commit".

### In a gh-stack stack, the branch scope compares with the branch below

The branch scope compared every branch with the remote's default branch, so a branch high in a
[gh-stack](https://github.com/github/gh-stack) stack showed the commits of every branch under it too.
With no base chosen and no `base_branch` set, the base is now the branch below in its stack, read from
gh-stack's file `.git/gh-stack`: the nearest one that still exists and whose pull request is not
merged, else the stack's trunk (`origin/<trunk>` when there is one), as `gh stack` sets the pull
request's base. A branch in no stack, or
a file that cannot be read, gets the base as before. The file is only read, never through a symlink;
SECURITY.md lists it under "Files it reads".

### The engine of the desktop app's review mod

The Herdr desktop app runs its terminals in herdr-core and its panels as JavaScript mods, so this
plugin's pane cannot run there as it is. `review-me engine <request> <folder> <config folder> <json>`
answers the mod (`herdr/gui/mods/review-me`), one request per run, in one line of JSON: the changes of
a scope, a file's diff with its syntax colours and changed words, branches, the log, the last turn and
starting one, comments, staging, the commit message program, the hooks a commit runs, and the commit.

- Each answer comes from the code the pane uses (`internal/git`, `diff`, `highlight`, `review`,
  `harness`); `internal/engine` adds no git command, program or network access.
- main.go allows the handle to stage only for `stage` and `unstage`, and to commit only for `commit`.
  `TestSecurity_StagingIsReachedOnlyFromTheSpaceKeyOfThePane` now lists `internal/engine/engine.go` as
  the one other place that may name the staging, committing and suggesting functions.
- A commit message request is prepared, described in the mod's question, and given to the program as
  prepared (`prepare`, then `suggest` or `discard`). What a commit prints goes to a file the mod reads
  while it runs, removed when it ends.
- SECURITY.md has a section on it: "The desktop app's mod".

### What your hooks are running, while a commit runs

A commit from the pane ran your hooks with only "Committing…" in the footer, and showed what they
printed only if they refused. Now a box in the middle shows, four times a second, what the hooks are
running: how many programs and which ones (`pre-commit hook`, `eslint --fix a.ts`), for how long, the
ones that finished, and the last lines printed. When the commit is made, the footer adds how many
programs ran and for how long.

- The list comes from `pane.process_info` about the review pane itself: git, your hooks and what they
  start run in the pane's own process group. No new request to Herdr, no new program and no new file
  read. `herdr.Process` now reads each process's `pid` and `argv0`.
- What the hooks print reaches the box as it is printed (`Repo.CommitStaged` takes a writer). What a
  refused commit shows is unchanged. Escape sequences are taken out of that output before it is drawn.
- `git.IsCommitProcess` recognises git making the commit, which the box leaves out; `git.CommitHookNames`
  is exported so the box names hooks the way git does.
- Outside Herdr the box shows only the output. A commit the agent makes in its own pane is not shown.

### The whole file, with the changes in place

The diff showed only the changed hunks, with three lines around each. Now it shows the whole file:
removed lines in red where they were, added lines in green, and side by side the whole old file
beside the whole new one.

- git is asked for the same diff with the whole file as context (`Repo.WholeDiff`). It is the same
  read-only `git diff`, with a different `-U`.
- A file opens on its first change. `]` and `[` jump between changes instead of hunks, and a jump to
  a line off screen shows it a quarter of the way down, with lines above it.
- `@@` headers are drawn only where lines are left out, so a whole file has none.
- A file whose whole diff is over 2 MiB shows its changes as before, and says so.
- A whole file's new version is coloured as one block, so a hunk that began inside a multi-line string
  is no longer coloured wrongly. A file over 256 KiB is shown without colour; before, its hunks were small
  enough to colour.

### The tests moved into test/

Every test now lives under `test/`, in the shape of `internal/`: one folder per source file and one
file per function tested (`test/ui/tree/tree_tree_rows_test.go`), with names that start with what
they test (`TestTreeRows_AFoldedFolderHidesWhatIsInIt`). No test was dropped or changed in what it
checks; 524 were renamed. About 65 names the tests use are now exported, in `internal/ui`,
`internal/git` and `internal/highlight`; the plugin's behaviour is unchanged. Code under `test/` is
never built into the plugin, and a new security test checks that. `main_test.go` and
`security_test.go` stay at the root.

### Commit messages from a program you pick

The message was asked of the agent running in the tab, which started a turn in its session and was
read back from its screen. Now the pane runs a program itself, and only after `C` and `y`.

- The first `C` asks which program writes your commit messages: Claude Code (`claude`) or Codex
  (`codex`), whichever are on your `PATH`, Claude first. The pick is kept; `p` in the question changes
  it.
- The program is given fixed instructions and the staged diff, nothing else from the repository. It
  runs with no tools (`codex` in its read-only sandbox), in an empty folder under the plugin's data
  folder, without your settings for it, and is stopped with everything it started after 3 minutes or
  on `Esc`. The question says how many lines it gets and where it sends them.
- Rule change: besides `git`, the plugin now runs that one program, which sends the staged diff to its
  provider. The plugin itself still opens no connection. `internal/harness` is the only other package
  allowed to start a program, and `security_test.go` pins the list of programs to SECURITY.md.
- Herdr's `agent.prompt` and `agent.read` are no longer used or allowed: nine requests remain, none of
  which makes an agent act. The note that kept the request's turn out of the last-turn scope, and its
  20-second window, are gone with them.

### Fixes from an independent review of committing

A reviewer who had not seen the design found that five of the eight rules for committing could be
broken. Each fix below has a test that failed first.

- What was committed was whatever was staged when git ran. The pane now fingerprints everything
  staged, down to each file's content, when it reads the list. The final question is asked only while
  that holds, and the commit is held to it: anything staged after the question means no commit. When a
  hook changes what is committed, the pane names the files.
- git 2.54 can define hooks in its configuration, and pointing the hooks folder at /dev/null does not
  stop them. They ran on every call, from the turn hook too. Each is now switched off by name, except
  in the commit, where the question lists them.
- A long suggestion showed only its last lines in the box, and the question only the subject. The box
  now opens on the first line and says how much is below; the question shows the message; a message
  over 100 lines is not used.
- The note that keeps the request's turn out of the last-turn scope was removed too early, after
  `Esc` for instance, or swallowed a real turn minutes later. It now holds for 20 seconds after the
  request and is used once.
- The agent named in the question was not necessarily the one asked. It is now.
- A late suggestion could replace your own text: in a box opened again, a kept message, or at the
  final question. Only a box that was empty when the agent was asked, and still is, is filled.
- The question missed hooks: the ones git runs on the index and refs, those defined in the
  configuration, a signing program, and hook files git never shows as changed (`.git/hooks`, husky's
  ignored `.husky/_`), which are now named when they changed since the agent's last turn began.
- A focus event refreshed the list while a commit ran, using the repository from two goroutines.
- The commit dropped your environment, so `GIT_CONFIG_GLOBAL`, your identity and global hooks were not
  used. It now runs with your environment.
- A refused commit showed only the first line of what the hook printed. All of it is shown.
- A commit that git made before being stopped was reported as not made.
- The extractor could cut a wide character in half; invisible characters reached the commit message;
  Enter on an empty box left the request running; a question survived closing the pane.

### Questions open in the middle

- Every y/n question (commit, send, delete a comment, stage a file that is in both sections) opens as
  a framed box in the middle of the screen instead of a line in the footer. Warnings come first in the
  warning colour, the hooks a commit runs are listed one per line, and the line that says what each
  key does is never cut, however small the pane.
- When a hook refuses a commit, its output opens in a box, line by line. Any key closes it without
  acting on it.

### Committing, with a message the agent suggests

- `C` in the uncommitted scope commits what is staged. The pane asks whether the agent in the tab
  should suggest the message; the box fills with its answer, you read and edit it, press Enter, and
  answer a final question with `y`. Nothing is committed before that.
- The commit runs as when you commit yourself: your hooks run, `core.hooksPath` and husky included.
  It is the only git command the plugin runs with hooks on. Before the final question the pane names
  the hooks that will run, and warns first when a file in the hooks folder or a hook framework's
  configuration has changes that are not committed.
- Asking for a message submits one request to the agent: `agent.prompt` and `agent.read` join the
  plugin's Herdr requests, making eleven. The agent is asked only when idle or done. Its answer is
  found between marker lines with a code new for each request. The turn it works is not recorded as
  its last turn.
- If the staged files change while the message is written, the pane shows them and opens the box
  again instead of committing.
- Refused: an empty message, nothing staged, a merge, rebase, cherry-pick or revert in progress, and
  an index that is a symbolic link.
- The pane keeps drawing and taking keys while the agent writes; while a commit runs, no key reaches
  the repository.

### Staging from the list

This is the first thing the plugin writes in a repository. What it writes is git's index, only when
`Space` is pressed, and never a file of the working tree. SECURITY.md is rewritten to match.

- In the uncommitted scope, staged files are in their own section at the top of the list, as in an
  editor's source-control view. A file with some changes staged and some not is in both sections,
  each entry with its own diff.
- `Space` stages what the cursor is on among the changes and unstages what it is on among the staged
  files: a file, every file in a folder, or a whole section from its heading. `v` selects several
  rows first.
- The uncommitted scope used to compare every file with the last commit. What is not staged is now
  compared with what is staged, which is the same thing unless a file is partly staged.
- Against the repository's own index exactly two git commands can run, with fixed arguments, and
  only for the pane's own handle. File names are passed on standard input. The turn hook cannot
  stage.
- Never staged from the pane: a file with a filter program (staged without the filter it would be
  stored raw, a secret in plain text or a whole file in place of an LFS pointer), a file with a merge
  conflict, a nested repository.
- The diff's title says "staged" or "not staged" when the list has sections.

#### Fixes from an independent review of staging

A reviewer who had not seen the design read the staging code and broke five of the rules it was
meant to keep. Each fix has a test that failed first.

- `git add` and `git reset` read a name as a pattern. Staging the deletion of a file `conf` also
  staged a new folder `conf/` and the secret in it, past every check. Staging and unstaging now use
  `git update-index`, which takes each name as exactly one path, and a name must be one plain path.
- For a submodule whose files changed, git started a second git inside it, which ran a filter, an
  external diff or a text conversion named in the submodule's own configuration. That happened when
  listing and from the turn hook too, not only when staging. Every diff now leaves submodules'
  insides alone, snapshots no longer use `git add -u`, and a submodule is never staged.
- A filter driver with an empty name was never switched off, and one named `unset` passed the check.
  While staging, git is now told every filter is required and has no command, so it stops rather than
  store a file unfiltered.
- `git add` that failed part way left part of a key press staged while the pane said "Not staged".
  `update-index` writes all or nothing, and the list is read again after any error.
- Unstaging was decided from the list as last read. A staged file an agent rewrote since was unstaged
  without the question. The files are now looked at again first; if they changed, nothing is done.
- Staging through an index that is a symbolic link wrote a file where the link pointed. Refused.
- A selection ending on an open folder staged files below it that were not highlighted.
- Unstaging a staged rename left the old name's removal staged.
- A folder named like an internal row key could pass for a section heading.
- A git stopped at its time limit was killed outright and left `index.lock` behind. It is now asked
  to stop first. One key press stages at most 256 MiB.
- The test of "no key but Space stages" did not press keys with Ctrl, Alt or Shift held. It does now.

### New files are marked `A`, and the letters are explained

- A new file git does not track yet was marked `?`, git's own mark for it. It read like a
  placeholder, on a screen whose footer offers `? keys`, and the same file was `A` in the other
  three scopes. It is now a green `A` everywhere. Only the letter drawn changed: such a file is
  still read directly, as before.
- The help screen and the README list what each letter means.

### Touch-ups: a tree, edits shown in the line, no empty half

- The file list is a tree of folders instead of a flat list of cut-off paths. Folders come before
  files, and a folder holding only one other folder shares its row. `Enter` folds and unfolds a
  folder; `←` folds it or goes up, `→` unfolds it or goes in. Selecting a file by any other means
  (`f`, `F`, `n`, `N`, the comment list) unfolds the folders above it. A folded folder shows the
  unsent comments inside it. Folds are kept across refreshes and scopes.
- `f` / `F` and `n` / `N` follow the order of the tree.
- The list grows from 44 to at most 60 columns when names are longer, never past a third of the pane.
- Inside an edited line, the words that changed are on a stronger background, in both views.
- In the side-by-side view a removed line is put beside the added line that is the same line edited,
  not simply the next added line. Before, a line inserted above an edited one pushed every pair off
  by one. Blocks of more than 900 line comparisons are still paired by position.
- A file that is all added or all removed is drawn full width with one column of line numbers,
  instead of beside an empty half.

### The review opens over the whole tab

- `toggle` and `open` now open the review as a Herdr overlay instead of a split to the right. It
  covers the tab while it is open, and closing it puts the layout and the focus back. There is no
  setting to get the split back.
- Herdr always puts an overlay over the active pane and refuses a request that names another one, so
  the open request no longer carries a pane or a direction.
- An overlay is still a pane of the tab it covers. Finding the open review to close it, and checking
  which agent is in the same tab before a send, work as before; both were checked against Herdr 0.9.5
  in a test session.
- The agent's pane is hidden while the review is open. The three messages that point you to that pane
  (sent, outcome uncertain, state unknown) now say that `q` closes the review.

### Fixes from an independent review

A reviewer who had seen none of the reasoning read the whole plugin. It found five ways a stated rule
could be broken, all through git, and a number of bugs. Each fix below has a test that failed first.

Rules that were broken, and now hold:

- git ran the repository's hooks during snapshots. Hooks are now switched off on every call.
- `git log` ran the configured signature checker on signed commits. Switched off.
- git ran filter programs named by `.gitattributes` (Git LFS and the like) when listing, diffing and
  snapshotting. Every configured filter is now found and switched off. A modified LFS file is
  therefore compared as the file itself.
- Reading a new file could be raced: swapped for a symlink between the check and the read, it was
  followed out of the repository. The file is now opened so that it cannot leave the repository or
  follow a link, and checked after opening.
- `.git/index` was copied without checking that it was an ordinary file. A symlinked index is refused.
- Snapshots updated the timestamps of objects in the repository's own object store. The writing
  commands no longer see that store at all.

Sending:

- Only `idle`, `done` and `working` agents are pasted into on one `y`. Any other state needs a second
  `y`, an agent still starting is refused, and `blocked` is refused as before.
- The request list is enforced where requests are sent: the client refuses any request not on it.
- A failure after the paste was requested is reported as "may or may not have arrived", not "not sent".
- The review pane asks Herdr which tab it is in when sending, instead of trusting where it was opened.
- Characters that draw nothing (variation selectors, fillers, separators) were hidden on screen but
  pasted. They are now shown, and pasted, as a visible mark.
- An edited comment that had been sent becomes unsent again. Quoted lines are cut at 300 columns.

Pane:

- A comment being typed when the pane closes, or on `Ctrl+C`, is saved instead of lost.
- A new comment is scrolled into view. `n` and `N` no longer get stuck on a comment whose file is not
  in the scope. A comment is no longer marked "outdated" just because its lines are shown in another
  scope.
- Accents and other combining marks were dropped from the diff; they are kept. Common emoji are
  measured as two columns, so rows containing them line up.
- Highlighting has one 400 ms budget per file instead of per hunk side, and a refresh reuses a diff
  that has not changed, so a file of many slow hunks no longer freezes the pane.
- An escape sequence that arrives cut off is dropped instead of being read as key presses.
- A path listed twice (deleted and untracked) shows each entry's own diff.

Last turn:

- One unreadable new file no longer fails the whole snapshot, and a turn start that fails leaves the
  previous turn in place.
- A file that has grown past the size limit is listed as changed instead of deleted.
- New untracked files are copied up to 64 MiB in total per snapshot.

Also: git 2.45 or newer is required; a `git` found inside the reviewed repository is refused; a
default branch that `origin/HEAD` names but that does not exist is skipped; a nested repository is
explained instead of shown as an error; an abandoned lock is taken over after 5 minutes.

Guard tests: cgo, `unsafe` and dot-imports are forbidden; the `syscall` package may be used only for a
fixed list of names per package; dependencies may not import it; the hook's "never touches the
repository" test now compares every file instead of `git status`. `SECURITY.md` says plainly that the
source-reading tests are tripwires, not a sandbox.

### Stage 4: send

- `s` sends every unsent comment to an agent in the review pane's own tab, after a `y`. With several
  agents there it asks which; with none it sends nothing.
- The agent's state is read again at the moment of sending. A `blocked` agent is refused; an `unknown`
  state needs a second `y`.
- Delivery is one paste through `pane.send_input` with text only. Nothing is submitted: no Enter, no
  key, and `agent.prompt` is not used. A guard test pins the full list of Herdr requests the plugin
  may make.
- The pasted text is cleaned line by line, so that the only control character in it is the line break.
  Tried against Herdr: without this, a paste-end sequence in a diff line ends the paste early and what
  follows is typed and submitted.
- Sent comments stay, marked "sent", and are never sent twice. `x` clears them.
- New setting `review_prefix`.
- Messages and questions in the footer are wrapped instead of being cut off.

### Stage 3: comments

- `c` comments on the cursor line; `v` selects a range first. `e` edits, `d` deletes after a `y`, `l`
  lists every comment, `n` and `N` step through them.
- Comments are drawn under the last line they are about, are counted per file in the list, and are
  saved to `comments.json` in the checkout's data folder on every change.
- A comment whose lines changed is kept and marked "outdated".
- A hand-written comment box: `Enter` saves, `Alt+Enter` or `Ctrl+J` adds a line, `Esc` cancels.
- `?` shows every key.

### Stage 2: diff view

- `Enter` opens the selected file's diff. From 100 columns the list and the diff are side by side.
- Unified view, and old and new side by side from a 120-column diff area. `|` cycles auto, unified,
  split. New setting `diff_view`.
- Line cursor, `]` `[` between hunks, `f` `F` between files, `←` `→` to scroll long lines.
- Syntax colours from Chroma's lexers with one built-in colour set. Highlighting is abandoned, and the
  file shown plain, past a size cap or a time budget.
- A new untracked file is shown as all-added by reading it. Its path must be inside the repository and
  a symlink is shown as its target, never followed.
- The list refreshes when the pane regains focus.
- New dependency: `github.com/alecthomas/chroma/v2` v2.27.0 (with `regexp2`). It registers its lexers
  at start-up, which adds about 3 ms to every start of the binary, hook runs included (about 5 ms in
  all, measured with `GODEBUG=inittrace=1`). An earlier note here said 30 ms; that figure did not
  reproduce.
- New guard tests: no invisible characters in the source tree.

### Stage 1: changes list

- The pane lists changed files in four scopes: uncommitted (`u`), branch against a base (`b`), last
  turn (`t`) and commits (`g`). Renames show as `old → new`; ignored files are never listed.
- `B` picks the base branch from a filterable list, or takes any revision typed in. Without a pick the
  base is `base_branch` from the config, else the remote's default branch, else `main`, else `master`.
- `G` picks one commit or a range from the last 200.
- New event hook: on every agent status change Herdr runs `review-me on-agent-status`. When an agent
  starts a turn in a git repository, the working tree is recorded so the last-turn scope can compare
  against it. Going from `blocked` back to `working` does not count as a new turn.
- The hook ignores `unknown`, which Herdr reports between real states, when deciding whether a turn
  started; and it deletes its per-pane status files once they are older than 12 hours.
- Narrow panes: the scope bar shrinks the inactive scopes to their key so the active one stays named,
  messages wrap instead of being cut, and the footer keeps the position in the list.
- `internal/git`: the only package that runs a program. It runs git through one function with an
  allow-list of subcommands, a fixed set of hardening options, a timeout, and a rule that the two
  writing subcommands only ever operate on the plugin's private index and object directory.
- Snapshots: the working tree is recorded as a git tree without writing anything to the repository.
- Configuration: `default_scope` and `base_branch` in `config.toml`. Unknown settings and bad values
  are reported in the pane.
- The pane shows a message, instead of closing, when the config is bad or the directory is not a git
  repository.
- Long paths keep their file name visible when the pane is narrow.
- README: the keybinding example used `prefix+r`, which is Herdr's resize mode. It is now `prefix+d`.

### Stage 0: foundation

- Manifest with one pane (`review`) and three actions (`toggle`, `open`, `close`). No build step,
  startup hook, event hook or link handler.
- `toggle` opens the review pane to the right of the focused pane, or closes it. The pane is recognised
  by the program it runs, never by a remembered pane id.
- Herdr is reached over its local Unix socket using raw `AF_UNIX` syscalls, so neither the `herdr` CLI
  nor Go's `net` package is used.
- Hand-written terminal layer (`internal/tty`): key and bracketed-paste decoding, styled line
  rendering, and a screen that repaints only changed rows. No TUI framework.
- Everything drawn on screen is cleaned first: control characters and invisible format characters are
  shown as visible placeholders.
- Security guard tests (`security_test.go`): no network package linked, programs run only from
  `internal/git`, sockets only in `internal/herdr` and only `AF_UNIX`, manifest shape fixed.
- The pane shows a placeholder screen naming the directory it would review.
