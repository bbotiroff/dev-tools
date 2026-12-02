# What review-me touches

This file lists everything the plugin reads, writes, runs, connects to and sends. It describes the
code as it is today and is updated in the same change as any code that alters it. Each rule names the
test that fails if the rule is broken; all of them run with `make check`.

## In one paragraph

The plugin reads a git repository through `git`, and nothing else on your machine except its own
config and data folder. It writes into that data folder. In your repository it writes in two cases,
each only on your key press: git's index when you press `Space` in the file list to stage or unstage,
and a commit when you press `C`, read the message, press Enter and answer `y`. It never writes a file
of your working tree. It runs `git`, and tells git on every call to run no program of its own, with
one exception: the commit runs as when you commit yourself, so your hooks run. It runs one other
program, and only after `C` and `y`: the agent program you picked to write the commit message
(`claude` or `codex`), with no tools, in an empty folder, given the staged diff and nothing else from
your repository. The plugin itself cannot open a network connection; that program sends the staged
diff to its provider. The plugin talks to Herdr over Herdr's local socket, with a fixed list of nine
requests. One affects anything outside the plugin: it pastes your comments, or what git and your
hooks printed when they refused a commit, into an agent's input after `s` and `y`. The Herdr desktop app's review mod uses this same binary as its engine
(`review-me engine`), under the same rules; see "The desktop app's mod".

## How far the tests go

Three rules are enforced where the code runs, whatever the rest of the code asks for:

- `internal/git` refuses every git command that is not on its list, before git is started.
- `internal/harness` runs only its two programs, each with fixed arguments.
- `internal/herdr` refuses every request to Herdr that is not on its list, before anything is sent.

The other tests read the source code and the list of linked packages. They are tripwires: they make
it hard to break a rule by accident, or by a change that looks innocent, without a test turning red.
They are not a sandbox. Someone who sets out to defeat a check that reads source code can. What they
do is narrow the code that has to be read with care to four small places: `internal/git/run.go`,
`internal/harness/run.go`, `internal/herdr/socket.go` and `security_test.go` itself.

The tests live under `test/`, apart from the code. Test code may do what the plugin may not: run git
to build scratch repositories, run stand-ins for `claude` and `codex`, listen on a Unix socket as a
fake Herdr. None of it is built into the plugin: `TestSecurity_TestCodeIsNeverPartOfThePlugin` fails if
the main package or anything under `internal/` imports a package under `test/`, and the checks of what
the plugin links look at exactly `.` and `./internal/...`.

Known limits are collected under "Limits you should know" near the end.

## When it runs

- An **action** (`toggle`, `open`, `close`) runs when you invoke it, and exits within a moment.
- The **pane** runs from when it is opened until it is closed.
- The **turn hook** (`on-agent-status`) is the one thing that runs without being asked. Herdr starts it
  on every agent status change, in every workspace, for as long as the plugin is linked and enabled.
  Most runs only note the new status and exit. When an agent starts a turn inside a git repository, it
  records the working tree (see "Files it writes").
- The **engine** (`engine <request> …`) runs when the desktop app's review mod asks, once per request,
  and exits when it has answered; see "The desktop app's mod".

The manifest declares no build step, startup hook or link handler, exactly one event hook, and every
command in it is `./bin/review-me <subcommand>` with no shell. Enforced by `TestSecurity_ManifestShape`.

To stop the hook without removing the plugin: `herdr plugin disable bbotiroff.herdr-review-me`.

## Network

None. The plugin cannot open a network connection: no package under `net/`, nor `crypto/tls`, nor
`golang.org/x/net`, is linked into the binary on macOS or Linux.

- `TestSecurity_NoNetworkPackagesLinked` checks the full dependency graph, including dependencies.
- `TestSecurity_NoSourceFileImportsNetwork` checks that no source file, tests included, imports one.

There is no telemetry and no update check.

**The program that writes your commit message does connect.** After `C` and `y`, the plugin runs the
program you picked (see "Programs it runs"). That program sends the request, which holds the staged
diff, to its provider: Anthropic for `claude`, OpenAI for `codex`, as it does when you use it in a
terminal. The plugin opens no connection itself.

git is never asked to contact a remote. No allowed subcommand can, `protocol.allow=never` is set on
every call, and `GIT_NO_LAZY_FETCH=1` stops a partial clone from fetching missing objects.

## Programs it runs

| Program | When | Started by |
| --- | --- | --- |
| `git` | Throughout | `internal/git`, below |
| `claude` | After `C` and `y`, if you picked it | `internal/harness`, see "The program that writes a commit message" |
| `codex` | After `C` and `y`, if you picked it | `internal/harness`, see "The program that writes a commit message" |

Nothing else. The `herdr` command-line tool is never run. When you commit, git runs your hooks, and a
signing program if your configuration signs commits; see "Commits".

- `TestSecurity_TheProgramsThePluginCanStartAreExactlyTheDocumentedOnes` pins this table to the code, and
  checks that a process is started in two places only: `internal/git/run.go` and
  `internal/harness/run.go`.
- `TestSecurity_OnlyGitAndHarnessPackagesImportExec`: across the whole dependency graph, only `internal/git`
  and `internal/harness` may import `os/exec`. No third-party package does.
- `TestSecurity_ProcessSpawningOnlyInGitAndHarnessPackages`: no source file starts a process any other way.
- `TestSecurity_DependenciesCannotReachTheOperatingSystemDirectly`: no dependency imports `syscall`, through
  which a process could be started without `os/exec`. The exceptions are `golang.org/x/term` and
  `golang.org/x/sys`, which exist to wrap the operating system for the terminal.

Inside `internal/git`, one function (`execGit`) starts every process. It enforces the following.

**An allow-list of subcommands.** Reading: `rev-parse`, `diff`, `ls-files`, `ls-tree`,
`merge-base`, `symbolic-ref`, `for-each-ref`, `log`, `version`, `check-attr`. Writing, for the
plugin's own snapshots: `update-index`, `write-tree`. Two exact `git config` commands are allowed:
one lists the filter programs and the hooks your configuration defines, so that each can be switched
off; the other reads whether commits are signed, and with what, so the commit question can name it.
Both read and change nothing. The one form of `commit` described under "Commits" runs only in a mode
of its own. Everything else is refused before git is started, including `fetch`, `pull`, `push`,
`clone`, `remote`, every other use of `config`, every other form of `commit`, `checkout`, `stash`,
`add` and `reset`. Enforced by `TestAllowed_SubcommandsNotOnTheAllowListAreRefused`.

**A fence around the two snapshot writers.** `update-index` and `write-tree` run with `GIT_INDEX_FILE` and
`GIT_OBJECT_DIRECTORY` pointing into the plugin's data folder, so a snapshot can never stage into
your index or write into your object store. While they run, git is not shown your object store at
all. Enforced by `TestAllowed_WritingCommandsAreRefusedOutsideASnapshot` and
`TestRepo_Snapshot_NothingUnderDotGitIsEvenTouched`.

**Your own index: two exact commands.** Staging and unstaging from the pane run against your
repository's index, through these two commands and no others:

```
git update-index --add --remove -z --stdin      # stage: each path as it is in the working tree
git update-index -z --index-info                # unstage: each entry set back to the last commit's
```

- These are git's plumbing commands, which take every name as exactly one path. The everyday `git add`
  and `git reset` read a name as a pattern, so a name that is a folder covers everything in it; an
  independent review showed that staging the deletion of a file `conf` through `git add` also staged
  the secret in a new folder `conf/`, past every check.
- The arguments are fixed and compared whole. `add`, `reset --hard`, `commit`, every other form of
  `update-index`, and even commands that only read are refused in this mode before git is started
  (`TestAllowed_OnlyTheTwoStagingCommandsRunAgainstTheRealIndex`). So is either command when it is given
  nothing to act on. Outside this mode the unstaging command is refused, and the staging one is a
  snapshot writer that reaches only the plugin's private index
  (`TestAllowed_TheStagingCommandsAreRefusedInTheOtherModes`).
- What they act on goes in on standard input, separated by NUL. A name is never an argument, so it
  cannot be read as an option (`TestRepo_Stage_TakesFileNamesLiterally`). A name must be one plain
  path inside the repository, spelled the one way git spells it: `.`, `dir/..`, `./a` and names that
  are folders are refused (`TestTree_Refusal_NamesThatAreNotPathsInTheRepositoryAreRefused`,
  `TestTree_Refusal_ANameThatIsAFolderIsNeverStagedAsItsContents`).
- A handle on a repository has to be given permission to stage, and only the pane gives it, to its
  own, and the engine, to the handle of a `stage` or `unstage` request (see "The desktop app's mod").
  The turn hook's handle refuses, whatever asks it
  (`TestRepo_AllowStaging_ARepoThatWasNotGivenPermissionCannotStage`).

**git runs no program of its own.** A repository's files and configuration can name programs for git
to run. An agent can write those files, and the turn hook runs git with nobody watching, so each of
these is switched off on every call:

| What git would run | How it is switched off | Test |
| --- | --- | --- |
| Hooks, from `.git/hooks` or a configured `core.hooksPath` (with husky, a tracked folder) | `-c core.hooksPath=/dev/null` | `TestRepo_Run_HooksInTheRepositoryNeverRun`, `TestRepo_Run_HooksFromAConfiguredHooksPathNeverRun` |
| Filter programs chosen by `.gitattributes`, a tracked file (Git LFS is the common one) | Every configured filter is found, including one with an empty name, and overridden with an empty command. A file that has a filter is never staged by the plugin, see below | `TestRepo_DisableFilters_FilterProgramsNeverRun`, `TestRepo_DisableFilters_AFilterDriverWithAnEmptyNameNeverRuns` |
| Hooks defined in the configuration (`hook.<name>.command`, from git 2.54), which `core.hooksPath` does not cover | Every configured hook is found and switched off by name (`hook.<name>.enabled=false`) | `TestRepo_DisableFilters_HooksDefinedInTheConfigurationNeverRun` |
| Programs named in a submodule's own configuration (a second git, started inside the submodule) | Every diff is run with `--ignore-submodules=dirty --submodule=short`, so git compares which commit a submodule is at and never looks inside it. Snapshots list changed files first and stage them one exact path each, instead of `git add -u` | `TestDiffCommand_ProgramsNamedByASubmodulesOwnConfigNeverRun` |
| The signature checker (`gpg.program`) on signed commits | `-c log.showSignature=false`, `--no-show-signature` | `TestRepo_Run_SignatureProgramsNeverRun` |
| External diff and text conversion programs | `--no-ext-diff --no-textconv` on every diff | `TestDiffCommand_ProgramsNamedByASubmodulesOwnConfigNeverRun` |
| A file-system monitor | `-c core.fsmonitor=false` | |
| A pager, a credential prompt | `--no-pager`, `GIT_TERMINAL_PROMPT=0` | |

**Hardening on every call:**

| Setting | Why |
| --- | --- |
| No shell; git found once, run by absolute path | Nothing is interpreted |
| A `git` found inside the repository under review is refused, not run | Its files could have put it there (`TestOpen_AGitBinaryInsideTheRepositoryIsNotUsed`) |
| git 2.45 or newer is required | Older versions lack `GIT_NO_LAZY_FETCH` (`TestCheckVersion_AcceptsOnlyNewEnoughVersions`) |
| Inherited `GIT_*` variables dropped | They can redirect git to another repository or inject configuration (`TestGitEnvironment_InheritedGitEnvironmentCannotRedirect`) |
| `--literal-pathspecs` | A file name is never treated as a pattern (`TestRepo_Diff_TreatsFileNamesLiterally`) |
| `-c core.splitIndex=false` | A split index is written partly inside `.git` |
| `-c diff.autoRefreshIndex=false`, `GIT_OPTIONAL_LOCKS=0` | Otherwise a plain `git diff` rewrites your index |
| `-c protocol.allow=never`, `GIT_NO_LAZY_FETCH=1` | No transport of any kind |
| Revisions resolved to hashes first | Text such as `--output=/some/file`, typed or configured as a revision, is never seen by git as an option (`TestRepo_Resolve_RevisionsThatLookLikeOptionsAreRejected`) |
| 15-second timeout, output capped at 64 MiB | A stuck or runaway git is stopped |

**What is not under the plugin's control.** git reads your own git configuration, as it does when you
run it yourself. The plugin overrides the settings listed above and no others.

### The program that writes a commit message

**Which one.** The plugin knows two programs, Claude Code (`claude`) and Codex (`codex`), and offers
those it finds on your `PATH`, `claude` first (`TestFind_ListsOnlyTheProgramsOnThePath`,
`TestFind_ListsClaudeFirst`, `TestFind_SkipsAFileThatCannotBeRun`). The first `C` asks which one writes
your commit messages; the answer is kept in the data folder, and `p` in the commit question changes it
(`TestModel_PickProgram_TheFirstCAsksWhichProgramWritesTheMessages`, `TestModel_CommitKey_ALaterCDoesNotAskForTheProgramAgain`,
`TestModel_PickProgram_PPicksAnotherProgram`, `TestSuggester_Choose_RemembersTheProgramInTheDataFolder`). A pick of a
program that is no longer installed, or that the plugin does not run, counts as no pick
(`TestSuggester_Chosen_IsNothingWhenTheProgramIsNoLongerInstalled`,
`TestSuggester_Chosen_IgnoresAFileNamingAProgramItDoesNotRun`).

**When.** Only after `C` and then `y`. The question names the program, how many lines of staged diff
it is given, and where it sends them; what runs on `y` is that program with that request, even if the
pick or what is staged changed while the question was open (`TestModel_AskForMessage_CAsksBeforeTheProgramIsRun`,
`TestModel_AskForMessage_TheProgramRunIsTheOneTheQuestionNamedWithTheRequestItDescribed`). `TestModel_CommitKey_NothingIsCommittedWithoutCThenEnterThenY`
presses every other key, in every state, and requires that the program did not run. The turn hook
cannot start it: the harness package is used by the suggester and the commit flow alone
(`TestSecurity_StagingIsReachedOnlyFromTheSpaceKeyOfThePane`).

**Exactly how.** Started directly, never through a shell, with these fixed arguments, and the request
on its standard input:

```
claude -p --output-format text --tools "" --strict-mcp-config --disable-slash-commands --no-session-persistence --setting-sources ""
codex exec --sandbox read-only --skip-git-repo-check --ephemeral --ignore-user-config --ignore-rules --color never -o <folder>/answer.txt -
```

- **No tools.** `claude` gets none at all; `codex` runs in its read-only sandbox, so it cannot change a
  file (`TestProgram_Write_GivesClaudeTheRequestOnStdinAndNoTools`,
  `TestProgram_Write_RunsCodexReadOnlyAndReadsItsAnswerFile`).
- **None of your settings for that program.** No MCP server, no skill or slash command, no saved
  session; `claude` loads none of your settings files, so none of your hooks or plugins runs, and
  `codex` reads neither your `config.toml` nor your rules. Your login is used as it is.
- **An empty folder, never your repository.** It starts in a new, empty folder under the data folder,
  removed when it is done (`TestProgram_Write_StartsInTheGivenFolder`,
  `TestSuggester_Suggest_RunsTheProgramInAnEmptyFolderAndRemovesIt`).
- **Its environment** is yours, without the `HERDR_*` and `GIT_*` variables and `CLAUDECODE`
  (`TestProgram_Write_KeepsHerdrGitAndClaudeCodeVariablesFromTheProgram`).
- **It is stopped.** On `Esc`, or after 3 minutes, its whole process group is asked to end and killed 2
  seconds later; whatever it left running when it ended is killed too
  (`TestProgram_Write_StopsTheProgramAndWhatItStartedWhenCancelled`,
  `TestProgram_Write_AsksWhatTheProgramStartedToEndFirst`, `TestProgram_Write_StopsAtTheDeadline`,
  `TestProgram_Write_ReturnsWhenTheProgramExitsLeavingAChildBehind`, `TestModel_StopJob_EscStopsTheProgram`,
  `TestSuggester_Suggest_GivesUpAfterTheWait`).
- **What it answers** is read up to 64 KiB (`TestProgram_Write_RefusesAnAnswerOver64KiB`). When it
  fails, the box shows its last error line (`TestProgram_Write_ReportsTheProgramsLastErrorLine`,
  `TestModel_Finish_AProgramThatFailsSaysWhyInTheBox`).

## What is written in your repository

Two things, each only on your key press: **git's index, when you press `Space` in the file list**, and
**a commit, when you press `C`, Enter and `y`** (see "Commits"). Never the working tree, never your
configuration, and nothing at all at any other time.

**Reading never writes.** Listing changes, showing diffs, taking snapshots and the turn hook leave the
repository exactly as it was.

- `TestRepo_Snapshot_LeavesTheRepositoryUntouched`, `TestRepo_Changes_ListingEveryScopeLeavesTheRepositoryUntouched`,
  `TestRepo_Diff_ReadingEveryDiffLeavesTheRepositoryUntouched` and `TestRepo_Snapshot_NothingUnderDotGitIsEvenTouched`
  fingerprint every file under the repository, `.git` included, before and after, and require them to
  be identical. For everything under `.git` the fingerprint includes the modification time, because
  git, asked to write an object that already exists, updates its timestamp instead, and that changes
  what a later clean-up removes. The fixture includes a file whose timestamp changed but whose content
  did not, the case in which git would otherwise rewrite the index.
- `TestTurnHook_Handle_NeverTouchesTheRepository` does the same for the turn hook.

One exception, which is git's own doing: see "split index" under "Limits you should know".

**Staging writes the index and nothing else.** Staging a file records it in `.git/index` and stores
its content as new objects under `.git/objects`. Unstaging puts the index entry back to what the last
commit has.

- `TestRepo_Stage_WritesOnlyTheIndexAndNewObjects` fingerprints the repository before and after staging
  and unstaging. Under `.git` only `index` may differ and only files under `objects/` may be new. Every
  file of the working tree must be identical, its modification time included.
- The reading tests above run on a handle that is allowed to stage, as the pane's is, so they cover
  the handle that could write.
- **Only on `Space`.** `TestModel_StageKey_NothingIsStagedOrUnstagedWithoutSpace` presses every other key, one at a
  time, plain and with every combination of Ctrl, Alt and Shift (so `Space` with a modifier too), in
  every state of the list and in the diff, and requires that nothing was staged or unstaged.
  `TestSecurity_StagingIsReachedOnlyFromTheSpaceKeyOfThePane` reads the source and fails if anything but that
  one path leads to the staging functions, the staging mode or its commands.
- **Only in the uncommitted scope** (`TestModel_StageKey_StagingWorksOnlyInTheUncommittedScope`).
- **Not for a file with a filter program.** The plugin never runs filter programs such as Git LFS or
  git-crypt. Staged without one, such a file would be stored as it is on disk: a whole file where an
  LFS pointer belongs, a secret in plain text where it should be encrypted. This is held two ways:
  - git is asked which filter each file has, which runs nothing, and a file that has one is left out
    and named while the others are staged (`TestRepo_Filtered_AFileWithAFilterIsNotStagedAndTheOthersAre`);
  - while staging, git is told that every configured filter is required and has no command. A file
    that gained a filter after that look, or whose filter is named `unset`, which the look cannot
    tell from no filter, makes git stop before it stores anything, and nothing of that key press is
    staged (`TestRepo_Stage_AFilterThatAppearsWhileStagingStopsGitItself`,
    `TestRepo_Filtered_AFilterDriverNamedUnsetIsNotStagedRaw`).

  In every case the test also checks that the unfiltered content never reached the object store.
- **Not for a file with a merge conflict.** Staging it would tell git the conflict is resolved, and
  unstaging it would discard what git knows about the conflict
  (`TestTree_Refusal_AConflictedFileIsNeitherStagedNorUnstaged`).
- **Not for a nested repository or a submodule.** Neither is staged nor unstaged, and a file that
  turns into a repository while it is being staged is taken out again
  (`TestTree_Refusal_ANestedRepositoryIsNotStaged`, `TestTree_Refusal_ASubmoduleIsListedButNeitherStagedNorUnstaged`).
- **Unstaging a name never reaches into a folder of that name**, and unstaging a staged rename takes
  both names back (`TestRepo_Unstage_ANameDoesNotUnstageWhatIsInAFolderOfThatName`,
  `TestRepo_Unstage_ARenameTakesBothNamesBack`, `TestModel_Apply_UnstagingARenamedFileNamesBothItsNames`).
- **Not through an index that is a symbolic link.** git writes a new index beside the old one and
  renames it into place, following a link to wherever it points
  (`TestRepo_IndexIsSafe_StagingThroughAnIndexThatIsASymlinkIsRefused`).
- **All or nothing.** If git fails, nothing of that key press is staged, and the list is read again
  rather than assumed (`TestRepo_Stage_WhenOneFileCannotBeStagedNoneOfThatKeyPressIs`,
  `TestModel_Apply_AfterAStagingErrorTheListIsReadAgain`). One key press stages at most 256 MiB of file content,
  so that git is not stopped part way (`TestRepo_ReadyToStage_StagingMoreThanTheSizeLimitIsRefusedWhole`).
- **Only what you were shown.** Before staging or unstaging, the files are looked at again. If they
  are listed differently than on screen, or a diff you were shown has changed, nothing is done; the
  pane shows them as they are now and Space has to be pressed again
  (`TestModel_MovedOn_IfTheFilesAreNotAsListedNothingIsStagedOrUnstaged`,
  `TestModel_MovedOn_IfAFileChangedSinceItsDiffWasShownNothingIsStaged`).
- **A file with some changes staged and some not asks first.** Staging it replaces what was staged,
  and unstaging discards it; the other key does not bring that back
  (`TestModel_StageKey_AFileInBothSectionsAsksBeforeStagingOrUnstaging`).
- **What is staged is what is highlighted.** A selection that passes over an open folder's row does
  not take the folder's other files (`TestModel_FilesOf_ASelectionStagesExactlyTheHighlightedFiles`). Rows are told
  apart by a structured value, so no folder name can pass for a section heading
  (`TestTreeRows_AFolderWhoseNameLooksLikeAnInternalKeyIsJustAFolder`).
- **Hooks do not run.** git's `post-index-change` hook is switched off for these two commands as for
  every other (`TestRepo_Stage_DoesNotRunHooks`).
- **If git cannot take the index lock,** because another git is writing, nothing is staged, the error
  says so, and the other git's lock is left alone (`TestRepo_Stage_FailsCleanlyWhileTheIndexIsLocked`).
  When git's time runs out it is asked to stop before it is killed, so that it removes its own lock.

## Commits

`C` in the uncommitted scope, with something staged, commits what is staged. Nothing is committed
until the message has been in the box, Enter pressed in it, and the final question answered with `y`
(`TestModel_CommitKey_NothingIsCommittedWithoutCThenEnterThenY` presses every other key, plain and with every
modifier, in every state).

**One exact command, in a mode of its own.**

```
git commit --cleanup=whitespace -F -        # the message on standard input
```

- It commits exactly what is staged: no paths, no `-a`, no `--amend`. Every other form of `commit`,
  and every other command, is refused in this mode before git is started, and this command is
  refused in every other mode (`TestAllowed_OnlyTheOneCommitCommandRunsInTheCommittingMode`).
- Only a handle given permission commits, and only the pane gives it, to its own, and the engine, to
  the handle of a `commit` request. Permission to stage
  is not permission to commit (`TestRepo_AllowCommitting_ARepoThatWasNotGivenPermissionCannotCommit`).
- It records exactly the index and leaves unstaged changes alone (`TestRepo_CommitStaged_RecordsExactlyWhatIsStaged`).
  The message is kept as written, `#` lines included, with control characters other than the line
  break and the tab replaced (`TestRepo_CommitStaged_KeepsTheMessageAsWritten`,
  `TestRepo_CommitStaged_MessagesCarryNoControlCharacters`).
- **Refused:** an empty message, nothing staged, a merge, rebase, cherry-pick or revert in progress,
  and an index that is a symbolic link (`TestRepo_CommitStaged_RefusesAnEmptyMessageAndAnEmptyIndex`,
  `TestRepo_CommitStaged_RefusesWhileAMergeIsInProgress`, `TestRepo_CommitStaged_ThroughAnIndexThatIsASymlinkIsRefused`).

**It runs as when you commit yourself.** You chose this so that your hooks' checks still apply.
- **Options:** for this one command the plugin's usual options are replaced by three: no pager, and
  git's background housekeeping (`gc.auto`, `maintenance.auto`) off.
- **Environment:** yours, with your identity, your global configuration (`GIT_CONFIG_GLOBAL` included)
  and your locale. Only the variables that would point git at another repository, index or object
  store are taken out (`TestRepo_CommitStaged_UsesYourEnvironmentLikeCommittingYourself`).
- **Hooks and signing:** your hooks run, `core.hooksPath`, husky and hooks defined in the
  configuration included, and so does your signing configuration
  (`TestRepo_CommitStaged_RunsTheHooksLikeCommittingYourself`, `TestRepo_CommitStaged_AHookCanStopTheCommitAndSaysWhy`). Every other
  git call still runs no hook (`TestRepo_CommitStaged_OnlyTheCommitRunsHooks`).
- **Time:** it may take 5 minutes, hooks included. If git is stopped after the commit was made, in a
  slow `post-commit` hook for instance, the pane says the commit was made, and that git was stopped
  (`TestRepo_CommitStaged_ACommitMadeBeforeGitWasStoppedIsReportedAsMade`).

**The question names what will run.** It lists the hooks from the hooks folder, from the
configuration, and the ones git runs on the index and refs while committing (`post-index-change`,
`reference-transaction`), and a signing program or file-system monitor
(`TestRepo_CommitHooks_ListsTheHooksThatWouldRun`, `TestRepo_CommitHooks_ListsEveryProgramTheCommitRuns`,
`TestRepo_CommitHooks_FindsAHooksFolderWhoseNameEndsInASpace`).

**The warnings.** Hooks are programs that files decide, and an agent can edit those files. The question
starts with a warning when:
- a file in the hooks folder, in the folder above it when that is inside the working tree, or a hook
  framework's configuration (`.pre-commit-config.yaml`, `lefthook.yml`) has changes that are not
  committed (`TestRepo_CommitHooks_FollowsHooksPathAndNamesChangedHookFiles`,
  `TestRepo_CommitHooks_NamesAChangedHookConfiguration`, `TestModel_AskToCommit_AChangedHookFileIsWarnedAboutFirst`);
- a file in the hooks folder or the folder above it was changed since the agent's last turn began.
  This covers what git never shows as a change: `.git/hooks`, and folders git ignores, such as husky's
  `.husky/_` (`TestRepo_CommitHooks_NamesHookFilesChangedDuringTheLastTurn`);
- the message is longer than the 12 lines the question shows.

**What you commit is what you saw.**
- When the list is read, the pane takes a fingerprint of everything staged, down to each file's
  content (`TestRepo_StagedPrint_OnlyFollowsWhatIsStaged`).
- At the final question it takes it again. If anything staged changed, for instance because you or the
  agent in the tab staged something while the message was written, the question is not asked: the list is shown as it is
  now and the box opens again on your message (`TestModel_AskToCommit_StagedFilesThatChangedMeanwhileAreShownBeforeAnyCommit`,
  `TestModel_AskToCommit_AnyStagedFileThatChangedMeanwhileIsShownBeforeAnyCommit`).
- The commit is held to the fingerprint the question was asked about. If what is staged changed
  between the question and git starting, nothing is committed
  (`TestRepo_CommitStaged_RefusesWhenWhatIsStagedIsNotWhatWasConfirmed`,
  `TestModel_StartCommit_SomethingStagedWhileTheQuestionIsOpenIsNotCommitted`).
- git reads the index again after the `pre-commit` hook, so a hook, or another program meanwhile, can
  still change what is committed. The pane compares the commit with what was confirmed and names
  every file that differs (`TestRepo_CommitStaged_SaysWhenWhatWasCommittedDiffersFromWhatWasConfirmed`,
  `TestModel_Finish_ACommitThatDiffersFromWhatWasConfirmedSaysSo`).
- The question shows the message itself, not only its subject (`TestModel_Finish_ALongSuggestionIsReadFromItsFirstLine`).

**While it runs** nothing reaches the repository: no key, and no refresh when the pane gets the focus
(`TestModel_StartCommit_NoKeyActsWhileACommitRuns`, `TestModel_StartCommit_NothingReachesTheRepositoryWhileACommitRuns`).
A box shows what the hooks are running and the last lines they printed. The list comes from
`pane.process_info` about the review pane itself, the one pane id Herdr gave it, since git and what
its hooks start run in the pane's own process group; the pane's own process, and the copy of it Go
makes for an instant to start git, are left out (`TestPrograms_Running_AsksAboutTheReviewPaneOnly`,
`TestPrograms_Running_LeavesOutTheReviewPaneItself`, `TestPrograms_Running_LeavesOutACopyOfThePaneAboutToStartGit`,
`TestModel_StartCommit_ShowsWhatTheHooksAreRunning`). What the hooks print reaches the box as it is
printed, through a second writer beside the one that keeps it for a refused commit
(`TestRepo_CommitStaged_StreamsWhatTheHooksPrintWhileTheyRun`, `TestRepo_CommitStaged_ARefusingHookIsStillReportedInFull`).
Hooks are files an agent can edit, so that output has its terminal escape sequences taken out and is
then cleaned like every other text on screen: a colour, a cursor move or a clipboard write does
nothing (`TestModel_StartCommit_HookOutputCannotMoveTheCursorOrColourTheScreen`). If Herdr refuses, it
is not asked again and the commit goes on (`TestModel_StartCommit_WhenHerdrRefusesItSaysSoOnceAndTheCommitGoesOn`).
Nothing the box shows is stored or sent; it is dropped when the commit is done. A refused commit
shows, line by line, what git or the hook printed, and keeps your message
(`TestModel_Finish_AFailedCommitSaysWhyAndKeepsTheMessage`, `TestModel_Finish_AHookThatStartsWithABlankLineIsShownWhole`).
That report has its escape sequences taken out, and a line rewritten after a carriage return keeps its
last text, before anyone reads it (`TestRepo_CommitStaged_ARefusalIsReadWithoutColoursOrRewrittenLines`).
A long report keeps its first 16 KiB and its last 48 KiB, where a hook's verdict usually is, with a line
saying how much was left out between them (`TestRepo_CommitStaged_ALongRefusalKeepsTheStartAndTheEnd`);
the box shows its end (`TestModel_HookFix_ALongReportShowsItsEnd`). `s` in that box offers the report
to the agent; see "What is sent, and where".
Closing the pane commits nothing and answers no question
(`TestModel_KeepDraft_ClosingThePaneWithTheBoxOpenCommitsNothing`). The message loses control characters and the
characters that draw nothing, as on screen (`TestRepo_CommitStaged_MessagesCarryNoInvisibleCharacters`).

## What is sent, and where

Three things, each only on your key press: your comments, pasted into an agent's input after `s` and
`y` and never submitted; what git and your hooks printed when they refused a commit, pasted the same
way after `s` in that box and `y`; and the request for a commit message, given to the program you
picked after `C` and `y`. Nothing else.

### The commit message request

- **What:** fixed instructions, then the staged diff: `git diff --cached` against the last commit, with
  external diff programs, text conversion and filters off. Nothing else from your repository: no
  unstaged change, no untracked file, no folder path. A diff over 100 KB is cut at a line break, after
  git's summary of every staged file, and the request says so
  (`TestSuggester_Prepare_IsTheFixedRequestThenTheStagedDiff`,
  `TestSuggester_Prepare_CutsADiffOver100KBAndSendsTheSummaryFirst`,
  `TestRepo_StagedDiff_HoldsOnlyWhatIsStaged`, `TestRepo_StagedDiff_RunsNoProgramTheRepositoryNames`).
- **The instructions,** word for word:

  > Write a git commit message for the staged changes below. First line: a summary of at most 72
  > characters. Then, if useful, a blank line and a short body. Reply with the message only: no
  > preamble, no code fences.

- **To whom:** the program you picked, which sends it to its provider: Anthropic for `claude`, OpenAI
  for `codex`. Anything in the staged diff goes with it, a secret you staged included. The question
  says how many lines, and to whom, before anything is sent.
- **It is a suggestion.** It fills the box only if the box was empty when the program started and
  still is. Your own text, a kept message, and a box opened again are never replaced. Code fences and
  shared indentation are dropped, and characters that move the cursor or draw nothing are made
  visible. An empty answer, or one longer than 100 lines, is not used. Nothing is committed until you
  have read it and answered the final question (`TestModel_Finish_TypingWhileTheProgramWritesKeepsYourText`,
  `TestModel_Finish_ALateSuggestionNeverReplacesYourText`, `TestSuggester_Suggest_TidiesTheAnswer`,
  `TestSuggester_Suggest_RefusesAnEmptyAnswer`, `TestSuggester_Suggest_RefusesAnAnswerOver100Lines`,
  `TestModel_StartSuggest_YRunsTheProgramAndTheBoxFillsWithItsMessage`).

### Your comments

- `TestModel_Send_NothingIsSentWithoutSAndY` presses every other key, in every mode, and requires that nothing was
  delivered. `TestModel_AskToSend_AnyAnswerButYSendsNothing` covers the question itself.
  `TestModel_Send_TypingSAndYIntoACommentSendsNothing` covers text typed into a comment.
- **Where it goes:** only to an agent in the tab the review pane is in, never to the review pane
  itself and never to a pane without an agent. The pane asks Herdr which tab it is in at that moment,
  since a pane can be moved; if that cannot be established, nothing is sent.
  `TestSender_Targets_AreTheAgentsOfTheReviewPanesOwnTab`, `TestSender_Send_RefusesWhatIsNotAnAgentInItsOwnTab`,
  `TestSender_Targets_FollowThePaneToTheTabItIsInNow`, `TestSender_Targets_WhenThePanesOwnPlaceCannotBeReadNothingIsGuessed`.
- **State is checked at the last moment.** The agent's state is read again immediately before the
  paste. An agent at a permission prompt or a question is always refused, since pasted text could
  answer it. So is an agent that is still starting. Only `idle`, `done` and `working` are pasted into
  on one `y`; any other state, including one Herdr might add later, needs a second `y`.
  `TestSender_Send_ChecksTheAgentsStateRightBeforePasting`, `TestSender_Send_ABlockedAgentIsRefusedEvenWhenTheCallerInsists`,
  `TestModel_Deliver_AnAgentInAnUnknownStateNeedsASecondYes`,
  `TestSender_Send_OnlyStatesKnownToBeSafeArePastedIntoWithoutASecondAnswer`,
  `TestSender_Send_AnAgentThatIsStillStartingIsRefused`.
- **Nothing is submitted.** The text is delivered with `pane.send_input` carrying text only. That
  request is also how Herdr presses keys, through a `keys` field; the plugin's request never has one
  (`TestClient_Paste_SendsTextAndNeverKeys`).
- **The text cannot press keys either.** A paste can be ended early by a control sequence inside it,
  after which the rest is typed as keys and a line break submits it. This was tried against Herdr
  0.9.5 and it works: a paste-end sequence in the text made the first part run in a shell. So every
  line of what is sent is cleaned first. The only control character left is the line break, and the
  line breaks are only the plugin's own. File names, quoted code and your comment text are all
  covered. `TestPayload_ContainsNoControlCharacterButTheLineBreak`,
  `TestPayload_AFileNameCannotAddLinesToThePayload`. The same hostile text, sent through the real code into a
  scratch shell, arrived as one paste and ran nothing.
- **What is pasted is what you could see.** Characters that draw nothing are replaced with a visible
  mark in the paste exactly as they are on screen (see "Terminal").
  `TestPayload_NeverCarriesACharacterThatDrawsNothing`. A quoted line is cut at 300 columns and a
  comment quotes at most 10 lines (`TestPayload_CutsVeryLongQuotedLines`,
  `TestPayload_QuotesAtMostTenLines`).
- **If anything fails, your comments stay unsent.** `TestModel_Deliver_ABlockedAgentIsRefusedAndTheCommentsAreKept`,
  `TestModel_Send_WithNoAgentInTheTabNothingIsSentAndCommentsAreKept`.
- **A failure after the paste was requested is reported as uncertain**, not as "not sent": the text
  may be in the agent's input. The comments stay unsent and the pane tells you to look before sending
  again. `TestSender_Send_AFailureDuringThePasteIsReportedAsUncertain`,
  `TestModel_Deliver_AnUncertainPasteSaysSoAndDoesNotMarkAnythingSent`.

### What your hooks printed, when they refused a commit

When git or your hooks refuse a commit, the box that shows what they printed offers `s`. It goes the
way the comments go: the same agents (only the review pane's own tab), the same question, the state
read again just before the paste, a blocked agent refused, an unclear one asked about a second time,
an uncertain paste reported as uncertain, and nothing submitted. One function in the pane
(`offer`, `ask` and `deliver` in `internal/ui/send.go`) sends both.

- Nothing is sent without `s` in that box, then `y`. Any other key closes the box and is not acted on;
  cancelling the question, or Esc in the list of agents, goes back to the box
  (`TestModel_HookFix_SSendsWhatTheHooksPrintedToTheAgent`, `TestModel_HookFix_AnyOtherKeyClosesTheBox`,
  `TestModel_HookFix_CancellingGoesBackToTheBox`, `TestModel_HookFix_WithSeveralAgentsEscFromTheListGoesBackToTheBox`,
  `TestModel_HookFix_ABlockedAgentGetsNothingAndTheBoxComesBack`).
- It is offered only in a pane Herdr opened, and only for git's own refusal with something printed
  (`TestModel_HookFix_IsOfferedOnlyWithAnAgentToSendToAndHooksThatPrinted`).
- **What is pasted** is fixed instructions (fix what they report; do not stage or commit), the names of
  the staged files, and the report as the commit kept it (see "Commits"), between fences longer than any
  run of backticks in it (`TestHookPayload_SaysWhatToDoAndHoldsEverythingTheHooksPrinted`,
  `TestHookPayload_TheFenceIsLongerThanAnyInTheOutput`). Every line is cleaned as the comments are:
  the only control character in it is the line break, so nothing a hook printed can end the paste
  early (`TestHookPayload_NothingAHookPrintedCanEndThePaste`).
- **Read the box before you press `s`.** A hook can print anything it can read: environment values,
  paths, a token a careless script echoes. What you send goes into the agent's input, and from there to
  that agent's provider.
- The agent's fix is not staged for you, and the pane does not commit it: you review it, stage it with
  `Space`, and press `C`, which reopens your kept message.
- In the desktop app, the engine writes the same text into its answer to a refused `commit` (`fix`), and
  the mod pastes it the same way after `s` and `y`, through the clipboard, where it stays afterwards as
  the comments do: what the hooks printed is then on your clipboard too
  (`TestHandle_ARefusedCommitAnswersWithTheTextForTheAgent`, `TestHandle_OnlyARefusedCommitCarriesTheTextForTheAgent`).

## Local connections

One: Herdr's own Unix domain socket, at the path Herdr passes in `HERDR_SOCKET_PATH`. It is opened with
raw `AF_UNIX` syscalls in `internal/herdr/socket.go`, the only place a socket is created.

`TestSecurity_SyscallIsUsedOnlyForTheListedNames` holds a list, per package, of every name the plugin's own
code takes from the `syscall` package: the Unix socket calls in `internal/herdr`, four signals in
`internal/tty`, two file-opening flags and one error code in `internal/git`, and the four names that
run the commit message program in a process group of its own and end it, in `internal/harness`.
Anything else fails, including every
other socket family and the raw `Syscall` functions. `TestSecurity_NoWaysAroundTheOtherChecks` forbids cgo,
`unsafe` and dot-imports, each of which would let code slip past that list, and
`TestSecurity_CgoRuntimeIsNotLinked` checks that no C code is linked.

These are all the requests the plugin can send. The list is enforced when a request is made:
`internal/herdr` refuses any other before anything is written to the socket
(`TestClient_Call_RefusesEveryRequestThatIsNotOnTheList`).
`TestSecurity_TheRequestsHerdrCanBeSentAreExactlyTheDocumentedOnes` pins that list to this table, so
`agent.prompt`, `pane.send_keys`, `pane.send_text` and `pane.run` cannot be added unnoticed.

| Request | Used by | Purpose |
| --- | --- | --- |
| `pane.list` | actions | Find the panes of the current tab |
| `pane.process_info` | actions; `C`, after `y` | See whether a pane of the current tab is running this plugin's pane; while a commit runs, list what runs in the review pane itself: git and the programs your hooks start |
| `plugin.pane.open` | `toggle`, `open` | Open the review pane |
| `plugin.pane.focus` | `open` | Focus the review pane |
| `plugin.pane.close` | `toggle`, `close` | Close the review pane |
| `pane.get` | turn hook; `s` | Learn which directory an agent that started a turn is working in; learn which tab the review pane is in now |
| `agent.list` | `s` | Find the agents in the review pane's tab |
| `agent.get` | `s`, after `y` | Read the agent's state immediately before pasting |
| `pane.send_input` | `s`, after `y` | Paste the comments, or a refused commit's report, into the agent's input |

`pane.process_info` returns the command lines of the processes in those panes. For the actions they
are compared with this plugin's own binary and then discarded. During a commit they are shown in its
box and dropped when the commit is done. Nothing is stored or sent anywhere.

## Files it reads

- The repository under review, through git.
- The repository's index file, `.git/index`, directly: a snapshot starts from a private copy of it.
  It is opened without following a symlink and must be an ordinary file, since a link could point
  anywhere on your machine (`TestRepo_CopyIndex_AnIndexThatIsASymlinkIsNotRead`).
- New files git does not track yet, directly, because git has no earlier version to compare them
  with. Only files up to 1 MiB, only inside the repository, and a symlink is shown as the path it
  points to and never followed. The file is opened in a way that cannot leave the repository or
  follow a link, and it is checked after it has been opened, so swapping it for a link at the last
  instant gains nothing. `TestRepo_UntrackedPatch_RefusesPathsOutsideTheRepository`, `TestRepo_UntrackedPatch_NeverFollowsASymlink`,
  `TestRepo_UntrackedPatch_AnOversizedNewFileIsRefused`, `TestRepo_UntrackedPatch_ANewFileSwappedForASymlinkIsNeverFollowed`.
- The size and type of untracked files, and whether each can be opened, when a snapshot decides which
  to include.
- gh-stack's stack file, `.git/gh-stack` (in a linked worktree, the main checkout's), directly, when
  the branch scope has no base: it names the branch below yours in a stack. Read only, up to 4 MiB,
  opened without following a symlink and only if it is an ordinary file; anything it cannot read or
  parse is ignored and the base is found as before. Each branch name in it is first checked with
  `git rev-parse --verify refs/heads/<name>` (the trunk also as `refs/remotes/origin/<name>`); the one
  chosen is then given to git as the branch scope's base, exactly as a base picked with `B` is. `TestRepo_DefaultBase_IsTheBranchBelowInAGhStackStack`,
  `TestRepo_DefaultBase_GoesOnAsBeforeWhenTheStackSaysNothing`.
- `config.toml` in the plugin's config folder.
- Its own data (below).
- Its own binary's metadata, and the metadata of a file Herdr reports a pane is running, but only when
  that file is also named `review-me`. This is how the review pane is recognised.
- `PATH`, to find git, and the folders above the reviewed directory, to see whether that git lies
  inside the repository.
- The folders on `PATH`, to find `claude` and `codex`: whether each is there and can be run, nothing
  more. The program you picked reads its own login and files when it runs, as it does in a terminal.

The manifest is compiled into the binary, not read at run time.

## Files it writes

In your repository: `.git/index`, and new objects under `.git/objects`, when you stage or unstage with
`Space`. See "What is written in your repository".

Everything else it writes is inside `data/` in the plugin's config folder, which is
`~/.config/herdr/plugins/config/bbotiroff.herdr-review-me/data/` unless you moved Herdr's config.
Directories are created with mode `0700`, so nothing below is readable by another user
(`TestOpen_DataFolderIsPrivateAndKeyedByCheckout`). Files the plugin writes itself are `0600`
(`TestStore_Save_TheFileIsPrivateAndNeverHalfWritten`); the index copy and the objects are written by git with
its usual modes, inside those private directories.

| Path | Contents |
| --- | --- |
| `agents/<pane>.json` | The last status seen for a pane, and when; deleted once older than 12 hours |
| `commit-program` | The program you picked to write commit messages: one line, `claude` or `codex` |
| `run/message-<random>/` | The empty folder the commit message program runs in, removed when it is done; `codex` writes its answer there, as `answer.txt` |
| `repos/<key>/turn.json` | The tree hash, time and pane of the latest turn start in one checkout |
| `repos/<key>/index` | A private copy of that checkout's index |
| `repos/<key>/objects/` | git objects for files that were modified or new at a snapshot; **these contain your file contents** |
| `repos/<key>/comments.json` | Your comments, with the lines they quote; **these contain lines of your files** |
| `repos/<key>/lock` | Present only while a snapshot is running |
| `gui/request-<token>.json` | The desktop app's mod only: the request a commit message program is about to be given, between the question and `y`; removed when it is read, or by `discard` when the answer is not `y`. **It contains the staged diff** |
| `gui/commit-<token>.log` | The desktop app's mod only: what git and your hooks print while a commit runs, for its box; removed when the commit ends |

`<key>` is the first 16 hex characters of the SHA-256 of the checkout's path. `objects/` is replaced at
each turn start, so it holds one turn's worth; the new one is built beside the old and takes its place
only when complete, so a turn start that fails leaves the last turn as it was
(`TestRepo_StartTurn_AFailedTurnStartLeavesTheLastTurnAsItWas`). A snapshot copies new untracked files of at most
1 MiB each, and at most 64 MiB of them in total (`TestRepo_AddUntracked_StopsAddingNewFilesAtATotalSize`). Pane
ids are reduced to letters, digits, `_` and `-` before being used as a file name
(`TestSafeName_PaneIDsCannotEscapeTheDataFolder`). A comments file that cannot be read is reported and left as
it is (`TestOpen_ADamagedFileIsAnErrorAndIsNotOverwritten`).

A pane started by hand has no data folder: it keeps the pick until it closes, and runs the program in
a new folder in the system's temporary folder, removed afterwards
(`TestSuggester_Choose_KeepsTheChoiceInMemoryOutsideHerdr`,
`TestSuggester_Suggest_UsesATemporaryFolderOutsideHerdr`). The program itself keeps its own files, as
it does when you run it: its login, logs and caches, in its own folders. With the arguments above,
neither saves the session.

To erase everything the plugin has stored, delete the `data` folder. Nothing else depends on it.

## Environment variables it reads

`HERDR_SOCKET_PATH`, `HERDR_PLUGIN_ID`, `HERDR_PLUGIN_CONFIG_DIR`, `HERDR_PLUGIN_CONTEXT_JSON`,
`HERDR_PLUGIN_EVENT_JSON`, `HERDR_WORKSPACE_ID`, `HERDR_TAB_ID`, `HERDR_PANE_ID`, and
`REVIEW_ME_REPO_DIR` (set by the plugin's own action when it opens the pane). `PATH` is used to find
git, `claude` and `codex`. The commit message program is given your environment, without the
`HERDR_*` and `GIT_*` variables and `CLAUDECODE`.

## Terminal

The pane puts its own terminal into raw mode on the alternate screen, hides the cursor, and enables
bracketed paste and focus reports. All of it is undone when the pane exits.

Text is never written to the terminal as it was found. Two kinds of character are replaced with
visible placeholders first:

- control characters, including escape sequences;
- characters that draw nothing, so that text containing one would look exactly like text without it:
  zero-width and right-to-left format characters, line and paragraph separators, variation selectors,
  and the fillers and joiners Unicode calls "default ignorable".

This covers file contents, file names, branch names, commit subjects and comments, all of which an
agent can choose. Accents and vowel signs are kept: they change what is drawn.
`TestLine_Render_NeverEmitsControlCharactersFromItsInput`, `TestFileDiff_Code_HostileFileContentIsShownNotObeyed`,
`TestClean_ExposesCharactersThatDrawNothing`, `TestLine_Window_KeepsZeroWidthCharactersWithTheirBase`.

Text pasted into the pane is text only where text is being typed, and nothing elsewhere; it is never
read as key presses. An escape sequence that arrives cut off is dropped, not read as the keys it is
made of (`TestDecoder_Flush_AnUnfinishedSequenceIsDroppedNotTyped`).

## Syntax highlighting

Highlighting runs pattern-based lexers over code an agent wrote, and such lexers can be made to run
for a very long time by unusual input. It is therefore always optional: a block of lines over 256 KiB
(the whole new version of a file, or its removed lines), or with a line over 2,000 bytes, is shown
without colour, and one file gets 400 ms in total, after which the
rest of it is shown without colour. Chroma also limits each single pattern match to 250 ms. A lexer
that fails is survived. `TestLines_OversizedInputIsLeftPlain`, `TestLines_ALexerThatRunsLongIsAbandoned`,
`TestBudget_Lines_OneBudgetCoversAWholeFile`, `TestLines_ALexerThatPanicsIsSurvived`.

Highlighting never changes what you read: if the coloured text is not identical to the file's text,
the colour is dropped (`TestLines_TextIsPreservedExactly`).

## Dependencies

Pinned by version in `go.mod` and by checksum in `go.sum`. These five modules are compiled into the
binary, and no others (`go version -m bin/review-me` lists them):

| Module | Version | Used for |
| --- | --- | --- |
| `golang.org/x/term` | v0.48.0 | Raw mode and terminal size |
| `golang.org/x/sys` | v0.50.0 | Required by `golang.org/x/term` |
| `github.com/BurntSushi/toml` | v1.6.0 | Reading the manifest and `config.toml` |
| `github.com/alecthomas/chroma/v2` | v2.27.0 | Syntax highlighting: the lexers only, not its bundled styles |
| `github.com/dlclark/regexp2/v2` | v2.2.1 | Required by Chroma |

`go.sum` also lists `alecthomas/assert`, `alecthomas/repr` and `hexops/gotextdiff`. They are needed
only by Chroma's own tests, are recorded there by `go mod tidy`, and are not compiled in.

No TUI framework is used. Bubble Tea and Lip Gloss were rejected because they link `net/url` and a
package that can run `tmux`. The binary is pure Go: the Makefile builds with `CGO_ENABLED=0`.

## The source itself

`TestSecurity_SourceHasNoInvisibleCharacters` fails if any file of the plugin contains a control character or a
character that draws nothing, by the same definition the pane uses for the code it shows, so that what
you read in a review is what is there.

## The desktop app's mod

The Herdr desktop app (Herdr.app) runs its terminals in herdr-core, not in the Herdr server this
plugin talks to, and its panels are JavaScript mods. The review mod for it lives in this repository at
`herdr/gui/mods/review-me`. It draws the screen and handles the keys and the mouse; for everything that
touches the repository it runs this binary once per request:

```
review-me engine <request> <folder to review> <config folder> <json>
```

- **The requests** are exactly `engine.Requests`: `open`, `changes`, `diff`, `branches`, `log`,
  `last-turn`, `start-turn`, the comment requests, `payload`, `stage`, `unstage`, `programs`, `choose`,
  `prepare`, `suggest`, `discard`, `hooks`, `staged-print` and `commit`. Anything else is answered with an error
  before a repository is opened (`TestRunEngine_ProblemsAreAnswersNotCrashes`).
- **Each request is answered from the code the pane uses**: `internal/git`, `internal/diff`,
  `internal/highlight`, `internal/review` and `internal/harness`, with every rule above. The engine adds
  no git command, no program and no network access.
- **Permission per request.** main.go gives the handle permission to stage only for `stage` and
  `unstage`, and to commit only for `commit` (`TestStagingRequest_OnlyStageAndUnstage`,
  `TestCommittingRequest_OnlyCommit`, `TestHandle_StageAndUnstageNeedAHandleAllowedToStage`,
  `TestHandle_CommitNeedsAHandleAllowedToCommitAndTheConfirmedPrint`).
  `TestSecurity_StagingIsReachedOnlyFromTheSpaceKeyOfThePane` lists `internal/engine/engine.go` as the
  one other place that may name the staging, committing and suggesting functions.
- **A commit is held to what was confirmed**, as in the pane: the request carries the staged print the
  question was asked about (`TestHandle_CommitIsHeldToWhatWasConfirmed`).
- **The program that writes a commit message is given exactly the request `prepare` made**, which the
  mod's question described; `suggest` reads it back and removes it, and runs only `claude` or `codex`
  (`TestHandle_TheProgramIsGivenExactlyThePreparedRequest`, `TestHandle_SuggestRunsOnlyAProgramThePluginRuns`).
  Tokens are 8 to 40 lowercase letters and digits, so a request cannot name a file outside `gui/`
  (`TestHandle_TokensCannotNameAFileOutsideTheGuiFolder`).
- **What these tests cannot see** is the mod itself. That staging happens only on `Space` (or a click on
  the `+`/`−` beside a file), a commit only after `C`, the message box and `y`, and a paste only after
  `s` and `y`, is the mod's JavaScript. **No test checks it**: `herdr/gui/test/review-me/` tests the
  mod's pure logic (`core.js`: the tree, the diff's rows, comments, the send decision), not its key
  handling, which was checked by hand in a scratch app. Read `main.js` to check it yourself. Its README
  lists what it runs besides this binary (`ps`, while a commit runs).
- **The mod's test channel.** For testing, the mod accepts key presses, text for its editors, and mouse
  drags and presses in the diff as app commands (`herdr-app do review-me.key:<key>`, `.text:`,
  `.submit`, `.drag:`, `.press:`, `.draft:`), but only while a file named `gui-test-commands` exists in
  this plugin's config folder. With that file there, any program running as you can press the mod's
  keys, write and save comments, stage, commit with your hooks and paste into an agent. The installer
  never creates it; do not create it outside a scratch setup.
- The mod passes the same config folder as Herdr gives this plugin, so the two share settings,
  comments, the picked program and the last turn of each checkout.
- **Which repository a key acts on.** Opened as a pane ("Review changes"), the mod reviews the folder
  of the pane it was opened from, for as long as it is open, and sends to the agents of that tab. In
  the side panel of the `dev-tools` layout (`herdr/gui/layouts/dev-tools.json`, Review button), one copy
  lives as long as the layout and follows the terminal that has the focus: its repository, and the
  agents of its tab. It moves to another repository only while it asks the engine nothing and no
  question or editor is open, and then starts over (scope, list, diff, comments), so a key press
  always acts on the repository whose name the header shows. Both are the mod's JavaScript
  (`openRepo` and `follow` in `main.js`), checked by hand in a scratch app, not by a test.

## Limits you should know

- **Paste mode.** Herdr delivers the text as a paste only if the receiving program has turned paste
  mode on (bracketed paste). The agents Herdr supports do. A program that has not would receive the
  lines one by one, each followed by what amounts to Enter. The plugin cannot ask Herdr which is the
  case.
- **The moment between the check and the paste.** The agent's state is read immediately before the
  paste, but not in the same instant. An agent that reaches a permission prompt in between would
  receive the text there. Nothing is submitted, but text typed at such a prompt can count as an
  answer.
- **Split index.** In a repository that uses git's split index, git itself updates the modification
  time of `.git/sharedindex.<hash>` every time the index is read, as it does when you run `git status`.
  The content does not change. Nothing else under `.git` is touched.
- **Git LFS and other filters.** Because filter programs are switched off, a modified file kept in
  LFS is compared as the file itself, not as its LFS pointer, so its diff can be large or refused as
  too large. Such a file cannot be staged from the pane; stage it with git.
- **Content stored by a failed staging.** When git stops part way, for instance because another git
  holds the index lock, the content of files it had already read stays under `.git/objects`,
  referenced by nothing, until git's own clean-up removes it. This never happens for a file that has
  a filter. Staging content that git already keeps in a pack updates that pack's modification time.
- **The moment between the look and the staging.** Files are looked at again immediately before they
  are staged, but not in the same instant. A file an agent rewrites in between is staged as it is
  when git reads it.
- **An entry that looks changed after unstaging.** Unstaging a file whose content is the same as the
  last commit's can leave it listed as modified, with an empty diff, until git next refreshes the
  index (any `git status` does). Nothing is wrong with the file or the index.
- **Your `post-index-change` hook does not fire** for staging done from the pane, though it does when
  you run `git add` yourself.
- **Index extras.** The index is written with the split index and the file-system monitor switched
  off. If your repository uses either, git rebuilds them the next time you run it.
- **Submodules.** A submodule is listed when it points at a different commit, never for changes
  inside it, and it cannot be staged or unstaged from the pane.
- **Whole files only.** The pane stages and unstages whole files, never single hunks or lines. It
  commits only what is staged, never amends, and never pushes.
- **Which git.** git is the first `git` on `PATH`, unless that one is inside the repository. A `PATH`
  that leads to an untrustworthy git elsewhere is outside the plugin's control.
- **A git that is stopped.** After 15 seconds, or 5 minutes for a commit, git is asked to stop and
  then killed. Outside the commit, with hooks, filters and pagers off, it should have started no other
  program. A commit's hooks may still be running; they are not stopped with it.
- **Programs that want the terminal.** The pane holds the terminal while a commit runs. A hook or a
  signing program that asks for a passphrase on the terminal (pinentry in the terminal, for instance)
  was not tried and may not work.
- **Unusual states.** A commit on a detached HEAD, during a bisect, or finishing a squash merge is made
  as git makes it; the question does not mention the state.
- **Two panes on one checkout** each keep their own copy of the comments; the one that saves last
  wins.
- **Hooks run what your repository says.** The warning names changed files in the hooks folder and the
  hook frameworks' configuration. A hook can also run any other tracked script, for instance one
  named in `package.json`; a change to that is not warned about. Read the diff of what your hooks
  run before you commit.
- **A commit cannot be stopped once it starts.** Closing the pane while it runs leaves git to finish
  on its own.
- **The staged diff leaves your machine** when a program writes the message: it goes to that program's
  provider. A secret you staged goes with it. Unstage it first, or answer `n` and write the message
  yourself.
- **`codex` can read, though not write.** Its read-only sandbox still lets the model run commands that
  read files your account can read. With the request on standard input and an empty working folder it
  has no reason to, but nothing stops it. `claude` runs with no tools at all.
- **Your program's settings are left out.** If your login for `claude` or `codex` depends on a settings
  file (an API key helper, a proxy), the run fails and the box shows its error line.
- **A process that leaves its group** is out of reach when the program is stopped.
- **The model is each program's default.** Choosing one is not offered.

## Checking for yourself

```sh
make check                                              # every rule above
go list -deps . ./internal/... | grep -E '^(net|crypto/tls)(/|$)'  # prints nothing
go version -m bin/review-me                             # modules compiled into the binary
```
