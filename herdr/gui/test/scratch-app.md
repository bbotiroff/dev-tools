# Trying the mods in a scratch app

A second Herdr app, on its own herdr-core, with its own home: what you do there never reaches your own
window, spaces or terminals. Paths for the sockets must be short (macOS allows 103 bytes).

```sh
mkdir -p /tmp/hrt/app && chmod 700 /tmp/hrt
export HC_SESSION=rmtest XDG_STATE_HOME=/tmp/hrt/state XDG_RUNTIME_DIR=/tmp/hrt HERDR_APP_HOME=/tmp/hrt/app
export DO_NOT_TRACK=1 HERDR_TELEMETRY=0 HERDR_APP_NO_UPDATE=1 BROWSERC_PROFILES=/tmp/hrt/browser   # the Browser button's Chrome profiles
export BROWSERC_PORTS=9500-9599 DEV_TOOLS_BROWSER_PORTS=9500-9599   # away from your own browsers' 9300-9499
unset HC_SOCKET HC_TERMINAL_ID HC_SCOPE HC_TERMINAL_SOCKET OSC7577_TOKEN HERDR_ENV HERDR_SOCKET_PATH HERDR_PANE_ID HERDR_TAB_ID HERDR_WORKSPACE_ID
hc server start                                   # the scratch core, with these variables for its terminals
~/Applications/Herdr.app/Contents/MacOS/Herdr &   # the scratch window
HERDR_APP_HOME=/tmp/hrt/app DEV_TOOLS_BACKUP=/tmp/hrt/backup bash herdr/gui/install.sh   # backups stay out of ~
herdr-app do space.new --folder /path/to/a/scratch/repo
herdr-app shot shot.png                           # every herdr-app and hc command needs the variables above
```

**Driving a mod from the shell.** Each mod listens for test commands only when a flag file exists. While
one exists, any program running as you can press that mod's keys (review-me: stage, commit, send; the
database client: run queries). The installer never creates them; create them only in a scratch home and
a scratch config folder:

| Mod | Flag file | Commands |
| --- | --- | --- |
| review-me | `<its config folder>/gui-test-commands` | `review-me.key:<key>` (`j`, `space`, `enter`, `C`, `z`, …), `review-me.text:<url-encoded text>`, `review-me.submit`, `review-me.drag:<from row>:<to row>` (a mouse drag in the diff), `review-me.press:<x>:<y>` (a press in the diff's box, window px), `review-me.draft:<save\|cancel>` (the comment box's buttons), `review-me.width:<px\|reset>` (a drag of the divider, then letting go; reset: a double-click), `review-me.wheel:<dx>:<dy>[:shift]` (a wheel or trackpad step over the diff), `review-me.state` (logs sizes and the sideways scroll) |
| api-client | `$HERDR_APP_HOME/data/api-client/test-commands` | `api-client.op:<url-encoded key>` (`GET /path`, or a Bruno request's file, `users/Get user.bru`), `.send`, `.auth:<value>`, `.tab:<name>`, `.custom`, `.url:<…>`, `.choose` (shows the browser), `.row:<n>` (a click on the browser's nth row: opens a folder or chooses), `.hide`, `.chosen:<n>` (loads the nth chosen), `.unchoose:<n>`, `.file:<url-encoded path>` / `.folder:<url-encoded path>` (as Open a file… / Open a Bruno folder…, whose dialogs can't be driven), `.env:<name>`, `.var:<name>=<value>` (one of yours), `.tree:<n>` (a click on the nth row of a Bruno collection's tree), `.vars` (shows or hides Variables), `.vrow:<n>` (a click on the nth variable row under yours), `.filter:<url-encoded text>`, `.bruno` (Open in Bruno: starts a real Bruno.app of its own; quit it by its pid), `.close` |
| db-client | `$HERDR_APP_HOME/data/db-client/test-commands` | `db-client.use:<name>`, `.sql:<…>`, `.run`, `.table:<schema.table>`, `.collection:<db.collection>`, `.filter:<…>`, `.mode:<find\|aggregate\|count\|shell>`, `.row:<n>`, `.view:<table\|json>`, `.expand`, `.expanddb:<db>`, `.newform:<kind\|uri\|name\|0 or 1>`, `.testform`, `.saveform` |
| env-editor | `$HERDR_APP_HOME/data/env-editor/test-commands` | each argument URL-encoded, files relative to the project: `env-editor.tab:<env>`, `.show`, `.edit:<file>:<key>:<value>`, `.rename:<file>:<key>:<new key>`, `.click:<file>:<key>` (opens the value's field), `.toggle:<file>:<key>`, `.delete:<file>:<key>`, `.add:<file>:<key>:<value>:<description>`, `.gap:<file>:<key>:<value>` (+ add on a missing key), `.gaps:<folder>:<env>` (unfolds the missing keys), `.create:<file>`, `.discard:<file>`, `.save`, `.state` (logs the panel's state, no values) |
| dev-tools-files | `$HERDR_APP_HOME/data/dev-tools-files/test-commands` | the argument URL-encoded, paths relative to the root: `dev-tools-files.open:<file>`, `.folder:<folder>` (selects and opens it), `.select:<path>`, `.tab:<file>`, `.type:<text>` (replaces the shown tab's text), `.save`, `.saveall`, `.overwrite`, `.reload`, `.close[:<file>]`, `.discard` / `.keep` (answers to closing a tab with edits), `.newfile:<name>`, `.newfolder:<name>`, `.rename:<name>`, `.ask:<file\|folder\|rename>` (opens the name box), `.delete`, `.confirm`, `.cancel`, `.view:<tree\|editor>`, `.wide`, `.key:<name>` (a key while the tree has the keyboard: `down`, `j`, `left`, `enter`, `z`, `?`, …), `.width:<px\|reset>` (a drag of the divider; reset: a double-click), `.editfocus` / `.treefocus` (give the open file / the tree the keyboard, and log who has it), `.state` (logs the panel's state, no contents) |
| bruno-client | `$HERDR_APP_HOME/data/bruno-client/test-commands` | the argument URL-encoded, paths absolute: `bruno-client.open:<collection folder>`, `.pickfile:<any file of a collection>` (as Open collection…, whose dialog can't be driven), `.browse`, `.row:<n>` (a click on the project browser's nth row), `.folder:<folder>` (opens or shuts it in the tree), `.select:<request file>`, `.send`, `.cancel`, `.env:<name>` (again: none), `.mode:<safe\|developer>`, `.tab:<name>`, `.rtab:<name>`, `.url:<text>`, `.header:<name>=<value>`, `.typing:<state key>=<text>` (as typing: `url`, a table cell such as `headers:0:value`, an editor such as `body.json:<request file>`), `.discard`, `.save[:force]` (Save; force: Overwrite), `.authmode:<mode>`, `.authset:<field>=<value>` (a choice or switch of the auth, `true`/`false` for switches), `.setting:<name>` (flips a settings switch), `.bodymode:<mode>`, `.docsmode:<edit\|preview>`, `.mpadd[:<file>]` (+ Text field, or + File with that file), `.mptype:<n>` (a multipart row's Text/File), `.fileadd:<file>` (Add file), `.reveal` (the eye), `.pick:<path>` (a click on a tree row), `.ask:<request\|folder\|rename\|clone\|delete>` (the tree's icons), `.name:<text>` (types in the name box), `.ok` (Create/Rename/Clone, or Delete when asked), `.cancelask`, `.envedit:<name>` (the pencil), `.envask:<new\|rename\|delete>`, `.envname:<text>`, `.envok`, `.envadd`, `.envsecret:<n>` (a row's Plain/Secret), `.envdel:<n>`, `.envsave[:force]`, `.envclose`, `.filter:<text>`, `.close`, `.state` (logs the panel's state: names, statuses and counts, no values). The engine keeps its state in `$HERDR_APP_HOME/data/bruno-client/`; kill its pid (in `engine.json`) when done |
| dev-tools-tabs | `$HERDR_APP_HOME/data/dev-tools-tabs/test-commands` | `dev-tools-tabs.press:<files\|changes\|api\|db\|env\|browser>` (as a click on that button; browser starts a real Google Chrome window for the shown space, its profile under `BROWSERC_PROFILES`; with `"browser": "panel"` in the copy's `mods/dev-tools-tabs/config.json`, as `try-browser.sh` writes it, it opens or closes the in-Herdr browser instead), `.menu:browser` (as a right-click on Browser), `.menu:browser:clear` (as choosing Clear browser data… there: the confirm dialog). Always on, without the flag file: `.browser:<open\|quit\|clear>` (what the menu and that dialog's Confirm run); with `"browser": "panel"` also `.browser:<here\|window>` (the menu's Show in Herdr, and its Move to a Chrome window or Show the Chrome window). Quit the test Chromes with `BROWSERC_PROFILES=/tmp/hrt/browser python3 browserc.py quit --cwd <the space's folder>` before `rm -rf /tmp/hrt` |
| dev-tools-browser | `$HERDR_APP_HOME/data/dev-tools-browser/test-commands` | arguments URL-encoded, points in page CSS px: `dev-tools-browser.url:<text>` (as typed in the address field, then Enter: `3000`, `localhost:3000/x`, a URL), `.click:<x>:<y>[:<clicks 1-3>]`, `.rclick:<x>:<y>`, `.move:<x>:<y>` (hover), `.drag:<x1>:<y1>:<x2>:<y2>`, `.wheel:<dx>:<dy>` (at the page's centre; dy > 0 scrolls down), `.key:<chord>` (`enter`, `backspace`, `shift-a`, `cmd-a`; a chord the panel binds goes to that binding: `cmd-w` only shows its note, `cmd-l` the address; this skips Herdr's own keymap, which only a real key press goes through), `.text:<text>` (as key presses), `.insert:<text>` (as Type text…), `.back`, `.forward`, `.reload`, `.wide` (Full / Exit full), `.dialog:<accept\|dismiss>[:<prompt text>]`, `.select:<option index\|null>` (in the open list), `.picker:<off\|on>` (off: a page's file chooser waits for `.files` instead of opening the file dialog), `.files:<paths, one per line or a JSON array\|null>` (the chooser's answer; null cancels), `.chip:<id>` (a chip's button: `back`, `tab-<target>`, `dl-<guid>`), `.card:<button>` (a state card's: `open`, `move-in`, `show-window`, `reload`, `reconnect`, `move-out`, `retry`), `.forceVisible:<on\|off\|auto>`, `.state` (logs and writes `test-state.json` next to the flag: stage, status, sizes, layers, keyboard, card, chip ids; no URLs or page text). The helper's pid is in `helper.json` there, its log in `helper.log`, numbers in `stats.json` and `stats-mod.json` |

Point review-me at a scratch config folder in the scratch home's `mods/review-me/config.json`, so it does
not write into the plugin's real data folder.

In zsh, write `${W}:KEY`, not `$W:KEY`, when building these commands: `$W:A…` and `$W:h…` are
path modifiers there.

A stand-in agent that reports its status (OSC 7501) and logs what it is sent:

```python
import os, sys, termios, tty
sys.stdout.write("\x1b]7501;state=idle\x07\x1b[?2004h"); sys.stdout.flush()
fd = sys.stdin.fileno(); tty.setraw(fd); log = open(sys.argv[1], "ab")
while (b := os.read(fd, 4096)) and b"\x03" not in b: log.write(b); log.flush()
```

The scratch window is small (1280 px at 120 %): the tab bar keeps the terminals 360 px wide, so a
wide panel is narrower there than in a full-size window; `.wide` (Full) gives Files its split layout.

A scratch window in the background doesn't get an editor's focus and blur events (its frames only draw on
`herdr-app shot`): `.editfocus` shows who has the keyboard, but not the `editing` flag a real click sets.

**The in-Herdr browser** has its own script, which builds the scratch home without `install.sh` (that
also builds and installs the review-me engine for your own Herdr) and quits everything it started. Its
window is smaller and set off from yours, updates are off (`"updates": "off"` and `HERDR_APP_NO_UPDATE=1`:
quitting it never installs one into the Herdr.app your window runs), its browsers use ports 9500-9599
(yours use 9300-9499), its terminals get the scratch variables (browserc.py and herdr-app there act on
the scratch app), and its one space is named "Browser preview". Running it again while it runs reloads
the mods and changes nothing else:

```sh
bash herdr/gui/test/try-browser.sh [folder]     # the scratch app, the dev-tools layout, one space on folder
bash herdr/gui/test/try-browser.sh stop [--clean]
```

For an agent's run add `TRY_BROWSER_BACKGROUND=1` (the window stays behind yours),
`TRY_BROWSER_TEST_COMMANDS=1` (the browser's and the tab bar's flag files), `BROWSERC_WINDOW_ARGS=--headless=new`
and `BROWSERC_APP="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"` (window mode stays
headless: browserc runs that binary instead of `open -a`), and `DEV_TOOLS_BROWSER_DOWNLOADS=/tmp/hrt/downloads`.
A window in the background counts as hidden and lays itself out only when drawn: send
`dev-tools-browser.forceVisible:on`, then `herdr-app shot` once, before anything else, and again after every
change in the mod's folder (Herdr reloads the mod, which starts over). A new frame can need a second shot:
the first draw may only load the picture.

Stop it all with `herdr-app do app.quit`, `hc server stop` and `rm -rf /tmp/hrt`, with the variables set.
