# Herdr desktop app mods

Panels for the Herdr desktop app (Herdr.app), written as Herdr mods: small JavaScript programs the
app runs in `~/.config/herdr-app/mods/` (see `~/.config/herdr-app/AGENTS.md`).

| Mod | What it is | Opens from the command palette (⌘⇧P) |
| --- | --- | --- |
| `review-me` | The review-me diff reviewer, the same as the Herdr plugin in `herdr/plugins/review-me` | Review changes |
| `bruno-client` | A Bruno client: Herdr's screens on the engine of the Bruno VS Code extension you have installed, so collections run as in Bruno (scripts, tests, assertions) | Bruno (and the tab bar's API button) |
| `api-client` | The earlier API client for OpenAPI files and Bruno collections (read-only, no scripts); out of the tab bar since `bruno-client` | API client |
| `db-client` | A small Postgres and MongoDB client: browse, query, see the rows | Database client |
| `env-editor` | The env files of the project you're in, as tables: one tab per environment, one section per folder | Environment variables |
| `dev-tools-files` | Herdr's Files, copied and made into a small editor: the project's tree beside the files you open, as tabs you can edit | (the tab bar's Files button) |

None of them adds anything to Herdr's own layouts (`"place": "none"`). They open from the command
palette, and in the `dev-tools` layout from the tab bar (`dev-tools-files` only from there).

## The dev-tools layout

Herdr's main layout with the side panel changed: the tab bar's buttons are **Files**, **Review**,
**API**, **DB** and **Env** instead of Files and Changes; Files is our copy (`dev-tools-files`) and API is `bruno-client`. Each opens its tool in the panel on the right, and a
second click closes it, as Files and Changes do; each space remembers which one was open. **Files and
Review open full width**: the terminals are hidden and the panel takes their room; their **Exit full**
gives the terminals back (the panel at its width), as do closing the panel and the API, DB and Env
buttons. Each button
also keeps its own panel width, the one you last dragged it to (at first Files 900, Review 600, API 720,
DB 800 and Env 720 px, never leaving the terminals less than 360 px; a Files width saved before Files
became an editor is widened to 900 once).

**Browser** (the globe at the right end of the tab bar) opens this space's own Google Chrome: one per
git checkout (a worktree gets its own), with a profile of its own, so logins stay, apart from other
checkouts and from your everyday Chrome. Pressed again, it brings that Chrome to the front with its last
tab. Right-click for **Open** (or **Show**) **browser**, **Quit browser** while it runs, and **Clear browser
data…** once it has some (asks first; deletes that profile's logins, history and open tabs). Chrome opens
as its own window beside Herdr (a mod can't embed a web page; the preview below draws one). The button runs
`browserc.py` of dev-tools, whose path the installer writes to `mods/dev-tools-tabs/config.json`;
`browserc` in a terminal does the same (`browserc open 3000` opens http://localhost:3000 in that
checkout's Chrome), and `browserc port` starts it and prints the port its DevTools listen on (127.0.0.1
only), for agents. Profiles: `~/Library/Application Support/dev-tools/browser/`.

It is five files, all copies of Herdr's own made with Herdr's clone commands (`layout.clone`,
`mod.clone`) and then edited: `layouts/dev-tools.json` (Herdr's `main`, its tab bar block pointed at
the copy, the panel's Files block given `dev-tools-files` and its Changes block `review-me`, four blocks added (API, DB, Env and the preview's browser), the panel's maximum width
removed so the review's full width can fill any window), `mods/dev-tools-tabs` (Herdr's `tabs`, with the five buttons and Browser), `mods/dev-tools-files` (Herdr's `files`, see below), and
`mods/dev-tools-spaces` and `mods/dev-tools-agents` (Herdr's sidebar lists in the shared look below: a space's or an
agent's name on its own line, where it is or what it works on under it, ahead/behind as plain grey counts). Herdr never updates a
copy: when a Herdr update changes its main layout or tab bar, these stay as they were until they
are made again the same way.

The installer copies the layout to `~/.config/herdr-app/layouts/` and, the first time, switches the
window to it. To go back: Ctrl-Shift-L (it cycles through the layouts), or
`herdr-app do layout.switch '{"name":"main"}'`. A layout's sizes and shown panels are remembered per
layout, so the sizes you dragged in `main` start over in `dev-tools`.

## The browser inside Herdr (preview)

A preview, off in your own Herdr. `mods/dev-tools-browser` shows the Browser button's Chrome in
Herdr's side panel instead of beside it. The globe opens it **full width**, like Review (the
terminals hidden; **Exit full** puts it beside them; the globe again closes it and gives the terminals
back; a terminal taking the keyboard, with ⌘[ ⌘] or a click on an agent, brings them back too). Chrome runs headless; the panel draws its page as pictures, sharp at your screen's scale, and sends
the page your clicks, wheel and keys through a small helper (`mods/dev-tools-browser/helper/`, run by
Node: VS Code's own, else a Node 22 or newer). While the page has the keyboard, ⌘L is the address, ⌘R
reloads, and Herdr's pane and tab keys (⌘W, ⌘T, ⌘D, ⌘1…, ⌃Tab …) do nothing, so a Chrome habit can't
close a hidden terminal; the first press of each says what it would have done. **Move to a Chrome
window** (the box-and-arrow button left of Exit full) turns it into a normal Chrome window (pages reload,
logins stay) and **Move into Herdr** back.
Try it in a second, scratch Herdr window that leaves yours alone:

```sh
bash herdr/gui/test/try-browser.sh ~/Workspace/my-app   # a scratch Herdr, one space on that folder
bash herdr/gui/test/try-browser.sh stop                 # quit it all; stop --clean also deletes its logins
```

It copies this checkout's mods to `/tmp/hrt/app`, turns the preview on there (`"browser": "panel"` in that
copy's `mods/dev-tools-tabs/config.json`) and prints what to try. Its browsers' profiles are in
`/tmp/hrt/browser` and their ports are 9500-9599, apart from yours; it never updates Herdr, and
`browserc` and `herdr-app` typed in its terminals act on it. What the preview won't do, and what to use instead:

- Typing accents, dead keys, an IME or Dictation straight into the page: **Type text…** (Herdr's own field).
- Files dragged from Finder: the page's file picker (Herdr's file dialog).
- Chrome's own UI (extensions, passwords, autofill, permission prompts, print), passkeys, Basic-auth
  prompts, DevTools, date, time and colour pickers: a Chrome window.
- Smooth video (up to 30 pictures a second while you use it, 10 while you watch), page zoom, find in page.
- Sites that refuse headless browsers (some Google sign-ins, reCAPTCHA, some SSO): sign in in a Chrome
  window, then **Move into Herdr**. Tabs Chrome restores when it starts load once with Chrome's headless
  user agent (the helper sets a clean one only on the tabs it shows): reload one if a site complains.
- Two browsers at once, or one for a remote space.

## The shared look

Every panel (Files, Review, API, DB, Env), the tab bar and the sidebar's spaces and agents are drawn from one set of parts: one frame
(a rounded, bordered pane in the side panel; none where a pane or tab already frames it), one 40 px
header (title · context · view actions as icon buttons that name themselves on hover · then at most one
secondary and one primary button, the thing the panel is for), one 36 px toolbar row, one segmented
control for every choice of view (scopes, environments, request parts, the tab bar's tools), 28 px rows,
buttons and tabs, one stroke icon set. Every colour comes from the theme (`theme()`), so the panels follow
the theme you pick; beyond the neutrals, colour means state only: the accent (focus, the primary
action, unsaved) and working / blocked / done / idle (also git's M / D / A).

The parts live once in `shared/ui.js` and `shared/icons/`, with plain helpers in `shared/util.js` (how
wide a dragged list may be, a key press's name). Herdr mods can't import from another mod's folder, so
`bash herdr/gui/sync-ui.sh` copies them into each mod that uses them; edit `shared/` and run it.
`test/shared/ui.test.mjs` fails while a copy differs from the source or a mod names an icon the set lacks.

## Install

```sh
bash herdr/gui/install.sh    # also run by ./install.sh and ./update.sh
```

It builds the review-me engine (`make build` in `herdr/plugins/review-me`, offline), copies each mod into
`~/.config/herdr-app/mods/` (a changed copy replaces the installed one, which is kept in
`~/.dev-tools-backup-<time>/`), tells review-me where its engine is (`mods/review-me/config.json`) and the tab bar and the browser where `browserc.py` is
(`mods/dev-tools-tabs/config.json`, `mods/dev-tools-browser/config.json`), and
runs `herdr-app check` on each. The app reloads mods by itself. `HERDR_APP_HOME` picks another app home.

Keys, if you want them, go in `~/.config/herdr-app/keys.json` (that file is yours; this repository does
not edit it):

```json
{ "global": { "cmd-shift-r": { "command": "pane.split", "args": { "direction": "right", "mod": "review-me" } } } }
```

## review-me

The reviewer of the review-me plugin, in a pane beside your agent: the same scopes (uncommitted, branch,
last turn, commits), file tree, whole-file diff with syntax colours and the changed words, unified and
split views, comments, staging, committing with a suggested message, the box that shows what your hooks
run, and sending comments to the agent. The keys are the plugin's; `?` lists them. The mouse works too:
click a file, a line, a scope, or the `+`/`−` beside a file to stage it.

**Comments with the mouse.** Drag over lines (or click one and Shift-click another) and a comment box
opens under the last of them, in the diff; double-click a line to comment on that one. A plain click
only moves the cursor. A drag stays inside the hunk it started in, as a comment does. `c` opens the
same box for the line or the `v` selection, and `e` edits a comment in its place. **⌘Enter** or Save
keeps it, Esc or Cancel drops it. While a box with text in it is open, clicks that would leave the file
(another file, a scope, Send, Commit) wait for it; View, Refresh and Full don't.

**Full width.** `z` or the header's **Full** button: in a pane it zooms the pane (fills the tab), in the
side panel it hides the terminals and lets the review take their room. The same again, **Exit full**,
puts them back; so does closing the panel or showing Files, API or DB in it (the tab bar does that).
Herdr remembers it like any panel size: a restart keeps a full-width review full width.

Open it from your agent's pane: the review reviews that pane's folder, and sends to the agents of that tab.

**In the side panel** (the dev-tools layout's Review button) it follows the terminal that has the
focus: that terminal's repository (its name is in the header), and the agents of its tab. Clicking it
gives it the keys. When you click a terminal in another repository, the review starts over there, but
only once nothing is being asked of the engine and no question or editor is open. `q` closes the
panel; to make it wider, drag its left edge, or `z` for full width. Below 760 px the list and the diff
take turns, as in a narrow pane.

**The list's width.** Drag the line between the file list and the diff to make the list narrower or
wider (it keeps 360 px for the diff); the width is kept over a restart. Double-click the line for the
width that fits the names again. **Sideways:** a sideways swipe on the trackpad, or Shift with a mouse
wheel, scrolls the diff sideways, as `←` `→` do; it stops at the end of the longest line.

**How it is built.** The pane is JavaScript; everything that touches the repository is done by the
plugin's own Go binary, run once per request as `review-me engine <request> …` (see the plugin's
SECURITY.md, "The desktop app's mod"). So the git rules, the staging and commit checks, the snapshots,
the comment store and the commit message program are the plugin's, tested there. The mod and the plugin
share settings, comments, the picked program and the last turn of each checkout.

**Different from the terminal pane:**

- It opens beside the agent as a pane, not over the tab. `z` fills the tab with it and puts it back.
- Comments are written in a box under their lines, not in a dialog. In it, and in the commit message
  box, **⌘Enter** finishes and Enter adds a line (the app's text boxes work that way); Esc cancels.
- **Sending** pastes your comments into the agent's input through the clipboard, which the app pastes as
  one bracketed paste: nothing is submitted, and **the comments stay on your clipboard**. The same state
  checks as the plugin: a blocked agent is refused, an unknown state asks twice. The focus moves to the
  agent first, and only once it has it are the comments put on the clipboard, pasted and marked sent;
  you read them there and press Enter.
- **A refused commit's box** offers `s`: what git and your hooks printed goes to the agent the same way,
  after a question, and **it stays on your clipboard too**. A hook can print anything it can read, so
  read the box first.
- **Last turn** is recorded while a review pane is open anywhere in the app (hidden in another tab counts),
  in the dev-tools layout once its Review panel has been opened (from then on, shown or not, as long as
  that layout is shown), or by the review-me plugin in Herdr. A turn that starts while none of them
  runs is not recorded.
- The commit box lists what your hooks run by asking `ps` four times a second for what the engine's commit
  started; the output lines come from a file the engine writes while it commits and removes after.

**What it runs:** the review-me binary (which runs git, and `claude` or `codex` only after `C` and `y`), and
`ps` while a commit runs. It makes no network request itself. It writes nothing outside the plugin's
data folder and git's index and commits, and those only on your key press, as the plugin does.

## bruno-client

The tab bar's **API** button. Herdr's screens, Bruno's own engine: the Bruno extension installed in VS Code
(`~/.vscode/extensions/bruno-api-client.bruno-*`) runs without VS Code behind the panel and does what
Bruno does with a collection: reads it (`.bru` or YAML), merges the collection's and folders' headers,
auth and variables, runs pre-request and post-response scripts, tests and assertions, and keeps runtime
variables. Herdr's mods can't show the extension's own web screens, so the panel draws its own.

- **Open a collection.** **Open collection…** picks any file of a collection (`bruno.json`,
  `opencollection.yml` or a request); its collection is the nearest folder above it with one of those.
  **Folder…** picks the collection's folder. In the project of the focused terminal (each worktree its own),
  the panel also lists its folders, with the ones holding a collection marked **Bruno**. What you open is
  listed under **Opened before** for that project; nothing opens by itself.
- **Requests.** The collection's tree as Bruno orders it, with a filter (every word in the method, name or
  folders). A request shows its method and URL and Bruno's tabs: Params, Body, Headers, Auth, Vars, Script,
  Assert, Tests, Docs, Settings. Everything there can be edited: URL, method, params, headers, the body
  (JSON, text, XML, SPARQL, form, multipart with files, a file, GraphQL), auth (every mode Bruno has, OAuth 2's
  settings included), vars, scripts, assertions, tests, docs (Markdown, with a preview) and settings
  (redirects, timeout, URL encoding). Edits are a **draft**, kept in memory and sent as written; a dot marks
  a request with one. Drafts stay while Herdr runs, whichever project or collection you look at meanwhile;
  quitting Herdr or reinstalling the panel drops them. Picked files are kept by their path in the
  collection when they are inside it, as Bruno keeps them.
- **Save** (⌘S, or **Save** beside the URL) writes the request through Bruno, in the collection's format, as
  Bruno writes it; **Discard** goes back to the file as it is now. A draft with nothing really changed
  writes nothing. Bruno writes the whole file: the first save of a request written by hand (or by an agent)
  adds Bruno's default settings and may restyle single-line text (its meaning stays: checked on all 549
  requests of a real collection). Each draft remembers the file it began from: when the file has changed
  on disk since (an agent, git or another editor wrote it), the panel says so and saving asks first
  (**Overwrite** or **Discard mine**). A request shown with no draft follows its file when it changes.
- **New, rename, clone, delete.** The icons above the tree: **New request** and **New folder** go in the
  picked folder (or the picked request's), **Rename**, **Clone** and **Delete** act on the picked request
  or folder (a click picks it). Each goes through Bruno, as Bruno does it: names follow Bruno's rules for
  files, a new request is a GET that inherits its auth, a clone goes last in its folder, a rename writes the
  new name in the file too. Delete asks first, with the number of requests a folder holds, and removes the
  files for good (git can bring back what it tracks). Drafts, the request shown and open folders follow a
  rename; a delete drops the drafts it takes. Nothing outside the collection, the collection itself or its
  `environments/` can be renamed or deleted from here.
- **Send** (⌘Enter) runs the request in the engine. **Cancel** stops a request on its way; one still in its
  pre-request script (a sign-in waiting on the network, say) is let go at once, and the request is stopped
  if the script ever lets it out. The response shows the status,
  time, size and how many tests passed, with Body, Headers, Timeline, Tests (tests and assertions) and
  Console (the scripts' logs).
- **Environments** of the collection are chips (click again for none); the choice is kept per collection.
  **+** makes one and the pencil opens the editor in place of the request: each variable's switch, name,
  value and **Plain/Secret**, **Add variable**, **Save** (⌘S) and **Discard**; rename and delete (asked first)
  above. A **secret**'s value never reaches the file (Bruno writes its name only) nor the panel: this
  panel's Bruno engine keeps it, apart from VS Code's Bruno (they don't share secrets), and a secret left
  empty keeps its value. As with requests, a file changed on disk since you opened it is not overwritten
  unless you say so.
  **Scripts: Safe / Developer** is Bruno's own setting: Safe runs scripts in Bruno's sandbox, Developer
  in Node with its modules (some collections need it). **Runtime variables** set by scripts are listed
  after a send, values that look secret hidden until the eye shows them; they last until the engine quits.
- **The engine** (`mods/bruno-client/engine/`) starts when you first open a collection, never while the
  panel is hidden: `start.cjs` runs `host.cjs` detached with VS Code's own runtime
  (`ELECTRON_RUN_AS_NODE=1 …/Visual Studio Code.app/Contents/MacOS/Code`), else `node`. It loads the
  extension from where VS Code installed it (never a copy) with a stand-in for the `vscode` module
  (`vscode-shim.cjs`), keeps the collections it reports (`model.cjs`, since the extension leaves that to
  its web screens), and serves the panel on `127.0.0.1` only, with a token from `engine.json` (0600) under
  `~/.config/herdr-app/data/bruno-client/`. It quits after 30 minutes without use; the panel starts it
  again (and opens the collection again) when needed, and an engine left from an older install is
  replaced. Its log (`engine.log` there) holds starts, stops and errors: never variables, headers, bodies
  or tokens, though an error or a Bruno message may name a file or a URL.
- **Its own state.** The engine keeps Bruno's settings (the Safe/Developer choice, cookies, secrets) in that
  folder, not in VS Code's: what you set in VS Code's Bruno isn't seen here, and the reverse.
- **Tested with** extension 6.1.0; another version shows a note and runs anyway (VS Code updates its
  extensions by itself).
- **Not yet:** moving requests between folders (drag and drop), collection and folder settings, global environments, getting OAuth 2 tokens from the panel (its browser sign-in returns to VS
  Code itself, so it will need a pasted link), cookies, the runner, imports, WebSocket and gRPC.

## api-client

- **Projects.** A project is the git checkout you are in (each worktree is its own), else the space's
  folder. Nothing is searched for or loaded for you. A project starts with a browser of its folder above
  the request: click a folder to open it, and click an OpenAPI file or a folder marked **Bruno** to use
  it. The browser lists folders and `.json`/`.yaml`/`.yml` files by name only (hidden folders
  included; `node_modules` and hidden files are left out) and reads a file only when you choose it. What you chose is listed under
  **Chosen for** the project (click one to load it again, × to take it off the list); it doesn't load by
  itself when you come back. **Choose…** shows the browser again; **Open a file…** and **Open a Bruno
  folder…** under it pick something outside the project (the system's pickers can't start in a folder).
  **Close** goes back to the browser. A project's request of your own, variables and history are its
  own, and nothing is carried from one project to another.
- **What it reads.** OpenAPI 3.x and Swagger 2.0 files (YAML or JSON with a top-level `openapi` or
  `swagger` key; `$ref`s inside the file are followed, ones to other files are not), and Bruno
  collections: a folder with a `bruno.json` (`.bru` files) or an `opencollection.yml` (Bruno's YAML
  format). A file that isn't one says so and is not added to the list.
- **Operations** are listed by tag, with a filter. A Bruno collection shows as its folder tree, as
  Bruno's sidebar has it: in each folder its folders first (by `seq`, then by name), then its requests by
  `seq`; folders start shut and open on click. The filter keeps the requests whose method, name, URL or
  folders hold every word, with the folders above them open.
  Picking an OpenAPI operation fills the request: method, path, its parameters (with their examples and
  defaults), headers, and an example body made from the schema. Picking a Bruno request fills it as
  Bruno saved it: the URL to edit (its query included), `:name` path parameters, the headers of the
  collection, its folders and the request, and the body (JSON, text, XML, SPARQL, form, GraphQL).
  Your changes to a Bruno request are kept as a draft; one you only looked at keeps none, so what changes
  in its file shows the next time. **+ Request of your own** is a blank request: any method, any URL.
- **Variables.** `{{name}}` in the URL, parameters, headers and body; a value may use other variables.
  For a spec, `baseUrl` is the server you pick, and the list is kept per spec in the app's data folder,
  in plain text: keep tokens under Auth. A Bruno request's variables are weighed as Bruno does: the
  collection's, then the **Environment**'s (the one you pick, else the collection's
  `defaultEnvironment`), its folders' from the outside in, the request's, then **yours** over all of
  them. An environment's `{{process.env.NAME}}` comes from the collection's `.env`, read again each time
  you send and kept only in memory; a name it lacks is said, and a request that needs it is not sent.
  **Variables** lists them by where they are set, the one that wins first; values from `.env`, secrets
  and names like `password` or `apiKey` are not shown. Click one to set your own value; yours (Bruno's
  runtime variables) last until Herdr quits and are never saved. Only the environment's name is kept.
- **Auth** follows the spec's security schemes: bearer, basic (`user:password`) and API keys in a header,
  query or cookie. The value is kept in your macOS keychain (service `herdr-api-client`). A Bruno
  request uses its own auth, or the one it inherits from its folders or the collection: bearer, basic
  and API key, filled in as the collection has it; a value you type instead is kept in the keychain for
  that request. Other Bruno auth (OAuth 2, AWS, digest, NTLM, …) is not done: such a request is sent only
  once you add an Authorization header.
- **Send** (⌘Enter) runs `curl` with a config file written under the app's data folder and removed as soon
  as curl is done, so tokens and bodies never show in the process list. http and https only, no URL
  globbing, and a body is sent as it is (never read from a file, even if it starts with `@`). The
  response shows the status, time, size, headers and the body (JSON indented, in an editor you can select
  and copy from). The last 30 requests of each collection (or of the project, without one) are listed
  under History, with secret-looking query values, `.env` values and yours hidden.
- **Bruno collections are only read.** Their files are never written. Scripts, tests and assertions are
  never run: Herdr's mods can't run code from text (`Function` and `eval` are turned off), so what a
  collection's scripts do, like signing in or setting variables, doesn't happen; a request under such
  scripts says so under Docs. The files a request points to (`@file`, file bodies) are not read, and the
  `.env` only for its values. gRPC and WebSocket requests are left out.
- **Open in Bruno** (beside Close, for a Bruno collection) opens the collection in a Bruno of its own,
  where its scripts run: a second Bruno.app with its own data folder, whose workspace lists only this
  collection of this checkout, so every worktree gets its own. Your everyday Bruno is not touched.
  Quitting that Bruno deletes its data folder (under `~/Library/Caches/dev-tools/bruno/`); opening the
  same collection again while it is open brings it to the front. It runs `brunoc.py open` of dev-tools,
  whose path the installer writes to `mods/api-client/config.json`; `brunoc` in a terminal does the same.
- **In the side panel** (API button) it follows the project of the terminal that has the focus: click a
  terminal in another checkout or worktree, or switch spaces, and it moves there (after a request that
  is being sent), back to the browser. The request you were writing is kept with the project you left.
  Opened as a pane, it stays in the project it was opened in. Below 640 px the list and the request take
  turns (‹ List, Request ›).
- **Not there (yet):** multipart and file uploads, cookies kept between requests, OAuth flows (paste the
  token instead), Bruno's scripts, Bruno's dynamic variables (`{{$guid}}`, `{{$timestamp}}`, …: a request
  that uses one is not sent until you put a value in its place), and bodies over 8 MiB.
- Saving a token in the keychain passes it to `security add-generic-password` as an argument for the
  moment that runs (visible to your own user in the process list); sending reads nothing from argv.

## db-client

- **Connections** are added with **+ New**: a name, Postgres or MongoDB, and a connection string
  (`postgresql://user:password@host:5432/db?sslmode=require`, `mongodb://…`, `mongodb+srv://…`). The
  password is moved to your macOS keychain (service `herdr-db-client`) and taken out of what is saved.
  **Test** connects once.
- **Read-only unless you allow writes**, per connection. Postgres: every session has
  `default_transaction_read_only` on (and a 60 s statement timeout). MongoDB: only find, count and
  aggregate without `$out` or `$merge`, and filters are read as data, never run as code; the **Shell**
  (any mongosh code) appears only for a connection that allows writes. This guards against mistakes; for
  a hard guarantee, connect as a database user that can only read.
- **Browse** on the left: schemas, tables and views; or databases and collections. Clicking one shows its
  first 100 rows; **Prev** and **Next** page.
- **Query:** SQL for Postgres (several statements run in order, each with its own result), or a find
  filter, sort and projection, an aggregation pipeline, or a count for MongoDB, in shell syntax
  (`{placed: {$gte: ISODate('2026-01-01')}, _id: ObjectId('…')}`). ⌘Enter runs.
- **Results** in a grid; click a row to see all of it. MongoDB results also have a JSON view.
- **Needs** `psql` (`brew install libpq`; found in Homebrew's libpq folder even when not on PATH) and
  `mongosh` (`brew install mongosh`). When a query runs, the password reaches them through the
  environment, read from the keychain by `security` inside a small shell script, not as an argument.
  When you save a connection (or press Test), the password is an argument of `security
  add-generic-password` for the moment that runs: visible in the process list to your own user, as when
  you type it in a terminal. Test keeps it in a keychain entry of its own and removes that afterwards.
- While you type the connection string, the password in it is shown in the field.
- **In the side panel** (DB button), below 640 px the connections and the query take turns
  (‹ Databases, Query ›).

## env-editor

- **What it shows.** The env files of the project you're in: in the side panel (Env button) the
  repository of the terminal that has the focus (each worktree its own), else the space's folder; opened
  from the palette, the folder it opened in. **Tabs are environments**, named after the files:
  `.env.staging` → staging, `.env.agent.local` → agent.local, `dev.env` → dev, `.env` → .env, in the order
  .env, local, dev, staging, production, the rest A–Z, example last. **Sections are folders**: each folder
  that holds env files (`packages/apps/webapp`, `config`, the top folder under the repository's name)
  shows its file for that environment as a KEY | VALUE table.
- **Which files.** `.env`, `.env.<name>` and `<name>.env`, found with git: tracked, untracked and ignored
  ones, but never in an ignored folder (node_modules, build output) or a nested checkout
  (`.claude/worktrees/…`). In a folder that is not a repository: its own env files and those of each
  repository right inside it. At most 200 files, each up to 1 MiB. They are read again when one changes
  (and every 10 s) while the panel is on screen; a hidden panel reads nothing.
- **Values are hidden** (`••••••••`) until **Show values**, or while you edit one.
- **Comments.** The comment lines right above a key are its description, shown under it. A comment block
  at the top of a file followed by a blank line is the file's header, shown under the folder's name. A
  commented-out `# KEY=value` is a key that is **off**: greyed, with **turn on** (removes the `#`);
  **turn off** comments a key out.
- **Missing keys.** Under a table, "N keys only in other files" unfolds the keys the folder's other env
  files have and this one lacks (keys that are only off elsewhere don't count), each with **+ add**. A
  folder with no file for the environment is listed at the bottom ("Not in staging: …") with **Create**,
  which makes an empty one named like the folder's others (`.env.staging`, or `staging.env`).
- **Editing.** Click a value or a key to change it (Enter or clicking away keeps it, Esc drops it), × to
  remove a key and its description, **+ add key** for a new one (with an optional description). Edits are
  marked and kept until **Save**; **Discard** drops a file's edits.
  A value on several lines is shown but edited in the file.
- **Saving.** Only the lines of the keys you changed are rewritten; comments, blank lines, order, `export`,
  quotes and line ends stay as they were. A value is written as dotenv (16, which Vite and Next load)
  reads it back: plain while it needs no quotes (a plain value with spaces stays plain), else in `'…'`,
  else in `"…"`, never in backticks (a shell that sources the file would run them); a value no form can
  hold safely (one with both `'` and `"`, say) is refused. A file that changed on disk since it was read
  (an agent edited it) is never written over: it is marked **changed on disk**, and **Reload** drops your
  edits to it. A file's permissions are kept (a 0600 `.env` stays 0600), and through a symlink the file it
  points to is written. Unsaved edits live in the panel only: closing the app or reinstalling the mod
  drops them.
- **What it runs:** `git` (rev-parse and ls-files, read-only), `find` (only in a folder that is not a
  repository), and on Save `stat`, `realpath` and `chmod` for the files it writes. It reads only the env
  files it finds and writes only the ones you save or create. No network; values are never logged or
  stored by the mod.

## dev-tools-files

Herdr's Files panel (copied with `mod.clone files`), made into a small editor in the spirit of VS Code.
Its tree is Herdr's: folders open as you click them, hidden files and folders are listed (only `.git`
is left out), and changed files carry git's marks (A, M, D, U).

- **Which folder.** The repository of the terminal that has the focus (each worktree its own), else
  that terminal's folder, else the space's: the same project Review and Env show, and it stays put while
  an agent moves between folders inside it. Each project keeps its open folders and tabs for the session.
- **Tree and tabs.** The tab bar's Files button opens it full width (see the layout above). From 720 px
  wide the tree is on the left and the files you open are tabs on the right; narrower (after **Exit
  full**, in a small window), they take turns (opening a file shows it, **‹ Files** goes back). **Full**
  / **Exit full** in the header switch between the two. Drag the line between the tree and the tabs to
  make the tree narrower or wider (the tabs keep 360 px); the width is kept over a restart, and a
  double-click on the line puts back the usual 280 px.
- **Keys** (Review's, where Files has the same thing to do; **?** or the header's Keys button lists
  them). Click the tree to give it the keys: `j` `k` `↓` `↑` move, `←` `→` fold or go up, unfold or go
  in, `Enter` folds a folder or opens a file and puts the cursor in it, `Esc` in a file goes back to the
  tree, `z` is full width, `⌘S` saves. The tree's keys never act while you type in a file or a name.
- **Editing.** A tab is an editor with the file's colours, line numbers and folding. `●` on a tab (and a
  dot in the tree) means unsaved edits. **Save** writes the shown tab, **Save all** every unsaved one.
  Closing a tab with edits asks: Save, Discard or Cancel. Edits live in the panel only: quitting the app
  or reinstalling the mod drops them.
- **When a file changes on disk** (an agent wrote it): a tab without edits shows the new text by itself;
  a tab with edits says so and offers **Reload** (drops yours) or **Overwrite** (writes yours over
  theirs). A plain Save never writes over a file that changed since it was read. A file deleted on disk
  can be saved again. A file's permissions are kept (a 0600 `.env` stays 0600), and through a symlink the
  file it points to is written.
- **Read-only:** a space on another machine (Herdr writes files on this computer only), a file over
  400,000 characters (only its start is shown); files over 1 MiB and binary files don't open.
- **New, rename, delete.** The bar above the tree acts on the selected row: **+ File** and **+ Folder**
  make one inside the selected folder (beside a selected file, at the top with nothing selected), a new
  file opens in a tab; **Rename** renames it in its folder, and open tabs under it follow (with their
  edits); **Delete** asks, then moves it to the Trash (macOS's own `trash` command; whether Finder's Put Back works for it was not checked). A
  name that is already taken is refused; nothing is overwritten, and nothing is deleted for good. Delete
  waits while a file under it has unsaved edits.
- **Reads only while shown:** Herdr's Files refreshes its tree and git marks on a timer whether it is
  shown or not; this copy refreshes only while the panel is drawn, and catches up when it is shown.
- **What it runs:** what Herdr's Files runs (`sh` to list folders, `git status`, `git rev-parse`), and only
  on your click: `stat`, `realpath`, `chmod` (Save), `mkdir`, `mv -n`, `/usr/bin/trash`, `test`. No
  network; file contents are never logged.
- **A copy:** like the tab bar, it doesn't get Herdr's updates to Files until it is cloned again.

## Tests

```sh
node --test 'herdr/gui/test/**/*.test.mjs'        # node 22 or newer
```

The logic that needs neither the app nor the tools is in plain modules (`core.js`, `yaml.js`,
`openapi.js`, `bruno.js`, `projects.js`, `sql.js`, `mongo.js`, `env.js`, `tabs.js`, bruno-client's `panel.js` and `engine/model.cjs`) and is tested under node, against real `curl` for the API client. `test/bruno-client/engine.test.mjs` runs the real Bruno extension headless against fixture collections and a local server (skipped without VS Code or the extension).
The env-editor's expected values come from dotenv 16.4.7's own `parse`, run once on each test's text.
If `js-yaml` is installed in a global node_modules, the YAML reader is compared with it too.

The database tests also run the real `psql` and `mongosh` command lines when two scratch containers are up:

```sh
docker run -d --name herdr-dbtest-pg -e POSTGRES_PASSWORD='s3cret pass:word' -e POSTGRES_USER=tester \
  -e POSTGRES_DB=shop -p 127.0.0.1:55432:5432 postgres:16-alpine
docker run -d --name herdr-dbtest-mongo -e MONGODB_INITDB_ROOT_USERNAME=tester \
  -e MONGODB_INITDB_ROOT_PASSWORD=mongoTestPass1 -p 127.0.0.1:57017:27017 mongodb/mongodb-atlas-local:8.0
```

and the seed data in `test/db-client/seed.md`. Without them those tests are skipped.

To try a mod without touching your own window, run a second app on a scratch core: see
`test/scratch-app.md`. The mods' test commands work only while a flag file exists (listed there); while
one does, any program running as you can press that mod's keys, so the installer never creates them.
