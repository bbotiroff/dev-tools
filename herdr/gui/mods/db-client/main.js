// A small database client for the Herdr desktop app: Postgres (through psql)
// and MongoDB (through mongosh). Browse schemas, tables, databases and
// collections; run SQL, or a find, an aggregation or a count; see the rows
// in a grid. Connections are read-only unless you allow writes for one, and
// passwords live in the macOS keychain, never in the mod's files.
import { View, div } from "gpui-kit";
import { v_flex, h_flex, Scrollbar, v_virtual_list, InputState, Input, EditorState, Editor } from "gpui-base";
import { exec, theme, settings, checking, nextCommand, appHome, readTextFile, props } from "herdr";
import * as sql from "./sql.js";
import * as mongo from "./mongo.js";
import { setSecret, deleteSecret } from "./keychain.js";
import { makeUI } from "./ui.js";

const ui = makeUI("db-client");

const SERVICE = "herdr-db-client";
const PAGE = 100;
const mono = () => settings().font_family ?? "JetBrains Mono";
const syntax = (t) => ({ keyword: t.ansi5, string: t.ansi2, number: t.ansi3, boolean: t.ansi3, constant: t.ansi3, comment: t.dim, function: t.ansi4, type: t.ansi6, property: t.ansi4, punctuation: t.muted, operator: t.muted });
const store = {
  get(key, fallback) { try { const v = localStorage.getItem(key); return v === null ? fallback : JSON.parse(v); } catch { return fallback; } },
  set(key, value) { try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* not kept */ } },
};

// Where psql and mongosh are: on PATH, or where Homebrew and Postgres.app put them.
const FIND_TOOLS = `for name in psql mongosh; do
  found=""
  for p in "$(command -v "$name" 2>/dev/null)" "/opt/homebrew/opt/libpq/bin/$name" "/usr/local/opt/libpq/bin/$name" "/opt/homebrew/bin/$name" "/usr/local/bin/$name" "/Applications/Postgres.app/Contents/Versions/latest/bin/$name"; do
    if [ -n "$p" ] && [ -x "$p" ]; then found="$p"; break; fi
  done
  echo "$name=$found"
done`;

export default class DbClient extends View {
  init(_props, cx) {
    this.handle = cx.focus_handle();
    this.panel = props()?.home === "panel"; // the dev-tools layout's side panel (framed)
    this.connections = store.get("connections", []);
    this.open = new Set();      // tree nodes shown open
    this.tree = {};             // node key -> children, or { error }
    this.conn = null;           // the connection the editor runs on
    this.target = null;         // { kind: "table", schema, table } | { kind: "collection", db, collection }
    this.mode = "sql";          // sql | find | aggregate | count | shell
    this.results = [];          // [{ title, columns, rows, tag, docs }]
    this.resultAt = 0;
    this.selected = -1;
    this.offset = 0;
    this.view = "table";
    this.busy = false;
    this.error = "";
    this.info = "";
    this.form = null;
    this.size = { width: 1200, height: 800 };
    this.showList = true;     // narrow: the connections tree instead of the query (until a table is picked)
    this.editor = EditorState.new({ language: "sql", value: "", font_family: mono(), syntax: syntax(theme()) });
    this.filter = EditorState.new({ language: "javascript", value: "{}", font_family: mono(), line_numbers: false, syntax: syntax(theme()) });
    this.sort = InputState.new({ placeholder: "sort, e.g. {placed: -1}" });
    this.projection = InputState.new({ placeholder: "projection, e.g. {name: 1}" });
    this.dbName = InputState.new({ placeholder: "database" });
    this.collection = InputState.new({ placeholder: "collection" });
    this.json = EditorState.new({ language: "javascript", value: "", readonly: true, font_family: mono(), syntax: syntax(theme()) });
    if (checking()) return;
    cx.spawn(async (cx) => {
      const r = await exec("sh", ["-c", FIND_TOOLS], { timeout: 10000 }).catch(() => ({ stdout: "" }));
      this.tools = Object.fromEntries(r.stdout.split("\n").filter(Boolean).map((l) => l.split("=")));
      const last = this.connections.find((c) => c.id === store.get("last", null));
      if (last) this.use(last);
      cx.notify();
    });
    cx.spawn(async (cx) => {
      this.testing = (await readTextFile(`${appHome()}/data/db-client/test-commands`).catch(() => null)) !== null;
      for (;;) {
        const command = await nextCommand();
        if (command === "focus") this.handle.focus();
        else if (this.testing) {
          try { await this.testCommand(command, cx); } catch (e) { this.error = String(e?.message ?? e); }
        }
        cx.notify();
      }
    });
  }

  act(cx, work) {
    cx.spawn(async (cx) => {
      try { await work(cx); } catch (e) { this.error = String(e?.message ?? e); this.busy = false; }
      cx.notify();
    });
  }

  // ------------------------------------------------------------ running

  async runSQL(conn, statements) {
    if (!this.tools?.psql) throw new Error("psql was not found. Install it with: brew install libpq");
    const args = sql.psqlArgs({ psql: this.tools.psql, uri: conn.uri, statements, readOnly: !conn.writes, service: SERVICE, account: conn.id });
    const r = await exec("sh", args, { timeout: 90000 });
    const results = sql.readRun(r.stdout, statements);
    const error = r.code !== 0 ? r.stderr.trim() || `psql exited with ${r.code}` : "";
    return { results, error };
  }

  async runMongo(conn, request) {
    if (!this.tools?.mongosh) throw new Error("mongosh was not found. Install it with: brew install mongosh");
    const args = mongo.mongoshArgs({ mongosh: this.tools.mongosh, uri: conn.uri, request: { ...request, writes: Boolean(conn.writes) }, service: SERVICE, account: conn.id });
    const r = await exec("sh", args, { timeout: 90000 });
    const answer = mongo.readAnswer(r.stdout, r.stderr);
    if (!answer.ok) throw new Error(answer.error);
    return answer.value;
  }

  // The editor's query, or the browse of the target.
  async run(cx) {
    if (!this.conn || this.busy) return;
    this.busy = true; this.error = ""; this.info = ""; this.selected = -1; cx.notify();
    const started = Date.now();
    try {
      if (this.conn.kind === "postgres") {
        const statements = sql.splitStatements(this.editor.value());
        if (!statements.length) { this.info = "Write a query first."; return; }
        const { results, error } = await this.runSQL(this.conn, statements);
        this.results = results.map((r, i) => ({ title: `Result ${i + 1}`, ...r }));
        this.error = error;
      } else {
        await this.runMongoQuery();
      }
      this.resultAt = Math.max(0, this.results.length - 1);
      this.info = `${this.summary()} · ${Date.now() - started} ms`;
      this.refreshJSON();
    } catch (e) {
      this.results = [];
      this.error = String(e?.message ?? e);
    } finally { this.busy = false; }
  }

  async runMongoQuery() {
    const db = this.dbName.value().trim(), collection = this.collection.value().trim();
    const base = { db, collection, limit: PAGE, skip: this.offset };
    let request;
    switch (this.mode) {
      case "find": request = { ...base, kind: "find", filter: mongo.parseShell(this.filter.value()), sort: mongo.parseShell(this.sort.value() || "{}"), projection: mongo.parseShell(this.projection.value() || "{}") }; break;
      case "count": request = { ...base, kind: "count", filter: mongo.parseShell(this.filter.value()) }; break;
      case "aggregate": {
        const pipeline = mongo.parseShell(this.filter.value() || "[]");
        if (!Array.isArray(pipeline)) throw new Error("A pipeline is a list of stages: [ {...}, {...} ]");
        if (!this.conn.writes && mongo.writingStages(pipeline).length) throw new Error("$out and $merge write; this connection is read-only.");
        request = { ...base, kind: "aggregate", pipeline };
        break;
      }
      case "shell": request = { ...base, kind: "shell", code: this.filter.value() }; break;
    }
    if (request.kind !== "shell" && (!db || !collection)) throw new Error("Pick a collection on the left, or type a database and a collection.");
    const value = await this.runMongo(this.conn, request);
    const docs = Array.isArray(value) ? value : [value];
    if (this.mode === "count") this.results = [{ title: "Count", columns: ["count"], rows: [[mongo.show(value)]], docs }];
    else this.results = [{ title: this.mode === "find" ? `${db}.${collection}` : "Result", ...mongo.table(docs.map((d) => (d && typeof d === "object" && !Array.isArray(d) && !Object.keys(d).some((k) => k.startsWith("$")) ? d : { value: d }))), docs }];
  }

  summary() {
    const r = this.results[this.resultAt];
    if (!r) return this.error ? "Failed" : "Done";
    if (r.tag !== undefined) return r.tag || "Done";
    return `${r.rows.length} ${r.rows.length === 1 ? "row" : "rows"}${r.rows.length === PAGE && this.target ? " (one page)" : ""}`;
  }

  refreshJSON() {
    const r = this.results[this.resultAt];
    const text = r?.docs ? r.docs.map((d) => mongo.showPretty(d)).join(",\n") : r?.rows ? JSON.stringify(r.rows.map((row) => Object.fromEntries(r.columns.map((c, i) => [c, row[i]]))), null, 2) : "";
    this.json.set_value(text.slice(0, 2_000_000));
  }

  // ------------------------------------------------------------ connections

  use(conn) {
    this.conn = conn;
    store.set("last", conn.id);
    this.mode = conn.kind === "postgres" ? "sql" : "find";
    this.target = null; this.results = []; this.error = ""; this.info = ""; this.offset = 0;
    if (conn.kind === "postgres" && !this.editor.value().trim()) this.editor.set_value("select now();");
  }

  newForm(existing = null) {
    this.form = {
      id: existing?.id ?? `c${Date.now().toString(36)}${Math.floor(Math.random() * 1e4).toString(36)}`,
      name: InputState.new({ value: existing?.name ?? "", placeholder: "Name, e.g. local shop" }),
      uri: InputState.new({ value: existing?.uri ?? "", placeholder: "postgresql://user:password@host:5432/db or mongodb://…" }),
      kind: existing?.kind ?? "postgres", writes: Boolean(existing?.writes), existing, message: "",
    };
  }

  // Saves the form: the password goes to the keychain, the rest to the
  // mod's own storage.
  async saveForm(cx, testOnly = false) {
    const f = this.form;
    const raw = f.uri.value().trim();
    let parts;
    try {
      parts = f.kind === "postgres" ? sql.splitPassword(raw) : mongo.splitPassword(raw);
      if (f.kind === "postgres" && !/^postgres(ql)?:$/.test(new URL(raw).protocol)) throw new Error("a Postgres URI starts with postgresql:// or postgres://");
    } catch (e) { f.message = String(e?.message ?? e); return; }
    const conn = { id: f.id, name: f.name.value().trim() || new URL(parts.uri).host, kind: f.kind, uri: parts.uri, writes: f.writes };
    if (testOnly) {
      // A test reads the password from a keychain entry of its own, removed
      // after: nothing is kept until Save.
      const saved = parts.password ? null : f.existing?.id;
      const test = { ...conn, id: saved ?? `${conn.id}-test` };
      if (parts.password) await setSecret(SERVICE, test.id, parts.password);
      f.message = "Testing…"; cx.notify();
      try {
        if (conn.kind === "postgres") {
          const r = await this.runSQL(test, ["select current_user, current_database(), version()"]);
          if (r.error) throw new Error(r.error);
          f.message = `Connected: ${r.results[0].rows[0].slice(0, 2).join(" on ")}`;
        } else {
          await this.runMongo(test, { kind: "ping" });
          f.message = "Connected.";
        }
      } catch (e) { f.message = `Could not connect: ${e?.message ?? e}`; }
      finally { if (!saved) await deleteSecret(SERVICE, test.id); }
      return;
    }
    if (parts.password) await setSecret(SERVICE, conn.id, parts.password);
    const at = this.connections.findIndex((c) => c.id === conn.id);
    if (at >= 0) this.connections[at] = conn; else this.connections.push(conn);
    store.set("connections", this.connections);
    this.closeForm();
    this.use(conn);
    this.tree = {};
  }

  closeForm() {
    if (!this.form) return;
    this.form.name.release(); this.form.uri.release();
    this.form = null;
  }

  async removeConnection(conn) {
    this.connections = this.connections.filter((c) => c.id !== conn.id);
    store.set("connections", this.connections);
    await deleteSecret(SERVICE, conn.id);
    if (this.conn?.id === conn.id) { this.conn = null; this.results = []; }
    this.closeForm();
  }

  // ------------------------------------------------------------ the tree

  async expand(key, load, cx) {
    if (this.open.has(key)) { this.open.delete(key); return; }
    this.open.add(key);
    if (this.tree[key] && !this.tree[key].error) return;
    this.tree[key] = { loading: true }; cx.notify();
    try { this.tree[key] = { items: await load() }; } catch (e) { this.tree[key] = { error: String(e?.message ?? e) }; }
  }

  async loadTables(conn) {
    const r = await this.runSQL(conn, [sql.TABLES_SQL]);
    if (r.error) throw new Error(r.error);
    const schemas = new Map();
    for (const [schema, table, type] of r.results[0].rows) {
      if (!schemas.has(schema)) schemas.set(schema, []);
      schemas.get(schema).push({ table, view: type !== "BASE TABLE" });
    }
    return [...schemas].map(([schema, tables]) => ({ schema, tables }));
  }

  async loadDatabases(conn) {
    const dbs = await this.runMongo(conn, { kind: "databases" });
    return dbs.map((d) => ({ name: d.name, size: mongo.show(d.sizeOnDisk) }));
  }

  async loadCollections(conn, db) {
    const cols = await this.runMongo(conn, { kind: "collections", db });
    return cols.map((c) => c.name).sort();
  }

  async browseTable(conn, schema, table, cx) {
    this.use(conn);
    this.showList = false;
    this.target = { kind: "table", schema, table };
    this.offset = 0;
    this.editor.set_value(sql.browseSQL(schema, table, PAGE, 0) + ";");
    await this.run(cx);
    // The columns' types, for the header.
    const r = await this.runSQL(conn, [sql.columnsSQL(schema, table)]).catch(() => null);
    if (r?.results[0] && this.results[0]) this.results[0].types = Object.fromEntries(r.results[0].rows.map(([name, type]) => [name, type]));
  }

  async browseCollection(conn, db, collection, cx) {
    this.use(conn);
    this.showList = false;
    this.target = { kind: "collection", db, collection };
    this.mode = "find"; this.offset = 0;
    this.dbName.set_value(db); this.collection.set_value(collection);
    this.filter.set_value("{}"); this.sort.set_value(""); this.projection.set_value("");
    await this.run(cx);
  }

  async page(dir, cx) {
    if (!this.target) return;
    this.offset = Math.max(0, this.offset + dir * PAGE);
    if (this.target.kind === "table") this.editor.set_value(sql.browseSQL(this.target.schema, this.target.table, PAGE, this.offset) + ";");
    await this.run(cx);
  }

  async testCommand(command, cx) {
    const [name, ...rest] = command.split(":");
    const arg = decodeURIComponent(rest.join(":"));
    if (name === "run") await this.run(cx);
    else if (name === "use") { const c = this.connections.find((x) => x.name === arg); if (c) this.use(c); }
    else if (name === "sql") this.editor.set_value(arg);
    else if (name === "filter") this.filter.set_value(arg);
    else if (name === "mode") this.mode = arg;
    else if (name === "table") { const [schema, table] = arg.split("."); await this.browseTable(this.conn, schema, table, cx); }
    else if (name === "collection") { const [db, collection] = arg.split("."); await this.browseCollection(this.conn, db, collection, cx); }
    else if (name === "row") this.selected = Number(arg);
    else if (name === "view") this.view = arg;
    else if (name === "expand") {
      const c = this.conn;
      if (c?.kind === "postgres") await this.expand(`${c.id}`, () => this.loadTables(c), cx);
      else if (c) await this.expand(`${c.id}`, () => this.loadDatabases(c), cx);
    } else if (name === "expanddb" && this.conn) { const c = this.conn; await this.expand(`${c.id}/${arg}`, () => this.loadCollections(c, arg), cx); }
    else if (name === "newform") { this.newForm(); const [kind, uri, label, writes] = arg.split("|"); this.form.kind = kind; this.form.uri.set_value(uri); this.form.name.set_value(label); this.form.writes = writes === "1"; }
    else if (name === "testform" && this.form) await this.saveForm(cx, true);
    else if (name === "saveform" && this.form) await this.saveForm(cx);
  }

  // ------------------------------------------------------------ drawing

  narrow() { return this.size.width < 640; }

  render(cx) {
    const t = theme();
    const narrow = this.narrow();
    const root = ui.frame(t, this.panel).id("db-root").relative()
      .track_focus(this.handle)
      .on_size_change((size, cx) => {
        const zoom = Number(settings().zoom) || 1;
        const next = { width: size.width / zoom, height: size.height / zoom };
        if (Math.abs(next.height - this.size.height) >= 1 || Math.abs(next.width - this.size.width) >= 1) { this.size = next; cx.notify(); }
      })
      .on_key_down((e, cx) => {
        if (e.keystroke === "cmd-enter" || e.keystroke === "ctrl-enter") { cx.stop_propagation(); this.act(cx, (cx) => this.run(cx)); }
        else if (e.key === "escape" && this.form) { cx.stop_propagation(); this.closeForm(); cx.notify(); }
      })
      .child(this.header(t, narrow))
      .child(h_flex().flex_1().min_h(0)
        .when(!narrow || this.showList, (e) => e.child(this.sidebar(t, narrow)))
        .when(!narrow || !this.showList, (e) => e.child(v_flex().flex_1().min_w(0).h_full().child(this.queryPane(t, narrow)).child(this.resultPane(t)))));
    if (this.form) root.child(this.formView(t));
    return root;
  }

  // The one header: the connection and what it allows; paging, new, edit; Run.
  header(t, narrow) {
    const c = this.conn;
    return ui.header(t, {
      title: "DB",
      context: c?.name ?? "",
      meta: c ? [ui.badge(c.kind === "postgres" ? "Postgres" : "MongoDB", t),
        c.writes ? ui.badge("writes allowed", t).text_color(t.blocked) : ui.badge("read-only", t)] : [],
      busy: this.busy ? "Running…" : "",
      view: [
        narrow && ui.iconButton("to-list", "list", this.showList ? "Show the query" : "Show the connections", (_e, cx) => { this.showList = !this.showList; cx.notify(); }, t, { on: this.showList }),
        Boolean(this.target) && ui.iconButton("prev", "chevron-left", "Previous page", (_e, cx) => this.act(cx, (cx) => this.page(-1, cx)), t, { enabled: this.offset > 0 }),
        Boolean(this.target) && ui.iconButton("next", "chevron-right", "Next page", (_e, cx) => this.act(cx, (cx) => this.page(1, cx)), t),
        Boolean(c) && ui.iconButton("edit-conn", "pencil", "Edit this connection", (_e, cx) => this.act(cx, () => this.newForm(c)), t),
        ui.iconButton("new-conn", "plus", "New connection", (_e, cx) => this.act(cx, () => this.newForm()), t),
      ],
      primary: ui.button("run", "Run", (_e, cx) => this.act(cx, (cx) => this.run(cx)), t, { kind: "primary", enabled: Boolean(c) && !this.busy, tip: "Run (⌘↵)" }),
    });
  }

  sidebar(t, narrow = false) {
    const row = (id, depth, label, opts = {}) => h_flex().id(id).h(24).pl(8 + depth * 14).pr(8).gap(6).items_center().rounded(5).cursor_pointer().text_size(12)
      .when(Boolean(opts.selected), (e) => e.bg(t.selected)).hover((s) => s.bg(t.hover))
      .child(div().w(10).text_color(t.dim).child(opts.arrow ?? ""))
      .child(div().flex_1().min_w(0).truncate().text_color(opts.colour ?? t.foreground).child(label))
      .when(Boolean(opts.note), (e) => e.child(div().text_size(10).text_color(t.dim).child(opts.note)));
    const items = [];
    const nodeState = (key) => this.tree[key];
    for (const c of this.connections) {
      const key = c.id, open = this.open.has(key);
      items.push(row(`conn-${c.id}`, 0, c.name, { arrow: open ? "▾" : "▸", selected: this.conn?.id === c.id && !this.target, note: `${c.kind === "postgres" ? "PG" : "Mongo"}${c.writes ? " · rw" : ""}` })
        .on_click((_e, cx) => this.act(cx, (cx) => { this.use(c); return this.expand(key, () => (c.kind === "postgres" ? this.loadTables(c) : this.loadDatabases(c)), cx); })));
      if (!open) continue;
      const state = nodeState(key);
      if (state?.loading) items.push(row(`l-${key}`, 1, "Loading…", { colour: t.dim }));
      if (state?.error) items.push(div().pl(30).pr(8).py(2).text_size(11).text_color(t.ansi1).child(state.error.slice(0, 300)));
      for (const item of state?.items ?? []) {
        if (c.kind === "postgres") {
          const skey = `${key}/${item.schema}`, sopen = !this.open.has(`closed:${skey}`);
          items.push(row(`s-${skey}`, 1, item.schema, { arrow: sopen ? "▾" : "▸", colour: t.ansi4, note: String(item.tables.length) })
            .on_click((_e, cx) => { if (sopen) this.open.add(`closed:${skey}`); else this.open.delete(`closed:${skey}`); cx.notify(); }));
          if (sopen) for (const tb of item.tables) {
            const selected = this.target?.kind === "table" && this.conn?.id === c.id && this.target.schema === item.schema && this.target.table === tb.table;
            items.push(row(`t-${skey}/${tb.table}`, 2, tb.table, { selected, note: tb.view ? "view" : "" })
              .on_click((_e, cx) => this.act(cx, (cx) => this.browseTable(c, item.schema, tb.table, cx))));
          }
        } else {
          const dkey = `${key}/${item.name}`, dopen = this.open.has(dkey);
          items.push(row(`d-${dkey}`, 1, item.name, { arrow: dopen ? "▾" : "▸", colour: t.ansi4, note: item.size !== "0" ? sizeText(Number(item.size)) : "" })
            .on_click((_e, cx) => this.act(cx, (cx) => this.expand(dkey, () => this.loadCollections(c, item.name), cx))));
          if (!dopen) continue;
          const ds = nodeState(dkey);
          if (ds?.loading) items.push(row(`l-${dkey}`, 2, "Loading…", { colour: t.dim }));
          if (ds?.error) items.push(div().pl(44).text_size(11).text_color(t.ansi1).child(ds.error.slice(0, 300)));
          for (const col of ds?.items ?? []) {
            const selected = this.target?.kind === "collection" && this.conn?.id === c.id && this.target.db === item.name && this.target.collection === col;
            items.push(row(`c-${dkey}/${col}`, 2, col, { selected }).on_click((_e, cx) => this.act(cx, (cx) => this.browseCollection(c, item.name, col, cx))));
          }
        }
      }
    }
    return v_flex().when(narrow, (e) => e.flex_1().min_w(0)).when(!narrow, (e) => e.w(280).flex_none()).h_full().border_r(1).border_color(t.border).bg(t.chrome ?? t.surface)
      .child(h_flex().h(36).flex_none().px(14).items_center().border_b(1).border_color(t.border).text_size(11).font_semibold().text_color(t.dim).child("CONNECTIONS"))
      .child(div().flex_1().min_h(0).relative()
        .child(v_flex().id("db-tree").absolute().inset_0().overflow_y_scroll().p(4).children(items)
          .when(!this.connections.length, (e) => e.child(div().p(10).text_size(12).text_color(t.dim).child("No connections yet. The + in the header adds a Postgres or MongoDB connection."))))
        .child(Scrollbar.vertical("db-tree").absolute().inset_0()))
      .when(Boolean(this.tools), (e) => e.child(div().px(12).py(6).border_t(1).border_color(t.border).text_size(10).text_color(t.dim)
        .child(`psql: ${this.tools.psql || "not found"} · mongosh: ${this.tools.mongosh || "not found"}`)));
  }

  // A shared-look button whose click runs `act` as a task; `kind` as ui.button's.
  button(id, label, act, t, enabled = true, kind = "secondary") {
    return ui.button(id, label, (_e, cx) => { cx.stop_propagation(); this.act(cx, act); }, t, { enabled, kind });
  }

  field(input, t) {
    return div().h(28).px(8).flex().items_center().rounded(6).border_1().border_color(t.border).bg(t.chrome ?? t.surface).min_w(0).child(Input.new(input).w_full().text_size(12).font_family(mono()));
  }

  queryPane(t, narrow = false) {
    const c = this.conn;
    if (!c) return v_flex().h(200).flex_none().border_b(1).border_color(t.border).child(div().p(16).text_size(12).text_color(t.dim).child("Pick a connection on the left, or add one with +."));
    const head = c.kind === "mongo" || this.target ? ui.toolbar(t) : null;
    if (c.kind === "mongo") head.child(ui.segmented("mode", ["find", "aggregate", "count", ...(c.writes ? ["shell"] : [])].map((m) => ({ id: m, label: m[0].toUpperCase() + m.slice(1) })),
      this.mode, (m, _e, cx) => { this.switchMode(m); cx.notify(); }, t));
    if (head && this.target) head.child(div().flex_1()).child(div().text_size(11).text_color(t.dim).child(`rows ${this.offset + 1}–${this.offset + PAGE}`));
    const height = Math.max(150, Math.min(320, Math.round(this.size.height * 0.32)));
    const body = c.kind === "postgres"
      ? div().flex_1().min_h(0).child(Editor.new(this.editor).size_full())
      : v_flex().flex_1().min_h(0).gap(6).p(8)
        .child(h_flex().gap(6).child(this.field(this.dbName, t).w(160)).when(this.mode !== "shell", (e) => e.child(this.field(this.collection, t).w(200)))
          .when(this.mode === "find", (e) => e.child(this.field(this.sort, t).flex_1()).child(this.field(this.projection, t).flex_1())))
        .child(div().text_size(10).text_color(t.dim).child(this.mode === "aggregate" ? "Pipeline, in shell syntax: [{$match: {...}}, {$group: {...}}]" : this.mode === "shell" ? "mongosh code, run with db set to the database above. The last value is shown, at most 100 documents." : "Filter, in shell syntax: {status: 'paid', placed: {$gte: ISODate('2026-01-01')}}"))
        .child(div().flex_1().min_h(0).rounded(6).border_1().border_color(t.border).overflow_hidden().child(Editor.new(this.filter).size_full()));
    return v_flex().h(height).flex_none().border_b(1).border_color(t.border).when(Boolean(head), (e) => e.child(head)).child(body);
  }

  switchMode(m) {
    this.mode = m;
    const current = this.filter.value().trim();
    if (m === "aggregate" && !current.startsWith("[")) this.filter.set_value("[\n  {$match: {}},\n  {$limit: 20}\n]");
    else if ((m === "find" || m === "count") && !current.startsWith("{")) this.filter.set_value("{}");
    else if (m === "shell") this.filter.set_value("db.getCollectionNames()");
  }

  resultPane(t) {
    const r = this.results[this.resultAt];
    const head = ui.toolbar(t).gap(8).px(8).text_size(12)
      .when(this.results.length > 1, (e) => e.child(ui.segmented("res", this.results.map((res, i) => ({ id: String(i), label: res.title })), String(this.resultAt),
        (i, _e, cx) => { this.resultAt = Number(i); this.selected = -1; this.refreshJSON(); cx.notify(); }, t)))
      .child(div().flex_1().min_w(0).truncate().text_color(this.error ? t.blocked : t.muted).child(this.error ? this.error.split("\n")[0] : this.info))
      .when(Boolean(r?.columns), (e) => e.child(ui.segmented("view", [{ id: "table", label: "Table" }, { id: "json", label: "JSON" }], this.view, (v, _e, cx) => { this.view = v; cx.notify(); }, t)));
    let body;
    if (this.error && this.error.includes("\n")) body = v_flex().id("error-lines").p(12).overflow_y_scroll().font_family(mono()).text_size(12).text_color(t.ansi1).children(this.error.split("\n").map((l) => div().child(l || " ")));
    else if (!r) body = div().p(12).text_color(t.dim).child(this.busy ? "Running…" : this.conn ? "Run a query, or pick a table or collection on the left." : "");
    else if (r.tag !== undefined) body = div().p(12).font_family(mono()).child(r.tag || "Done.");
    else if (this.view === "json") body = div().size_full().child(Editor.new(this.json).size_full());
    else body = this.grid(r, t);
    const showHead = this.results.length > 0 || Boolean(this.error) || Boolean(this.info);
    return v_flex().flex_1().min_h(0).when(showHead, (e) => e.child(head)).child(div().flex_1().min_h(0).relative().child(body))
      .when(this.selected >= 0 && Boolean(r?.rows?.[this.selected]), (e) => e.child(this.inspector(r, t)));
  }

  grid(r, t) {
    const size = Number(settings().font_size) || 13;
    const charW = size * 0.6, rowH = Math.ceil(size * 1.6);
    const sample = r.rows.slice(0, 100);
    const label = (c) => (r.types?.[c] ? `${c} ${r.types[c]}` : c);
    const widths = r.columns.map((c, i) => Math.round(Math.min(48, Math.max(6, label(c).length + 1, ...sample.map((row) => Math.min(48, String(row[i] ?? "NULL").length)))) * charW + 16));
    const total = widths.reduce((a, b) => a + b, 0) + 50;
    const cell = (text, i, extra) => div().w(widths[i]).flex_none().px(8).truncate().child(text).when(Boolean(extra), extra);
    return div().id("grid-x").size_full().overflow_x_scrollbar().font_family(mono()).text_size(size)
      .child(v_flex().min_w(total).h_full()
        .child(h_flex().h(rowH + 4).flex_none().bg(t.raised).border_b(1).border_color(t.border).font_semibold()
          .child(div().w(50).flex_none().px(8).text_color(t.dim).child("#"))
          .children(r.columns.map((c, i) => cell(label(c), i))))
        .child(div().flex_1().min_h(0).relative()
          .child(v_virtual_list("grid", r.rows.length, rowH, (i) => String(i), (range) => r.rows.slice(range.start, range.end).map((row, k) => {
            const i = range.start + k;
            return h_flex().h(rowH).when(i === this.selected, (e) => e.bg(t.selected)).when(i % 2 === 1 && i !== this.selected, (e) => e.bg(t.surface))
              .child(div().w(50).flex_none().px(8).text_color(t.dim).child(String(this.offset + i + 1)))
              .children(row.map((v, j) => (v === null ? cell("NULL", j, (e) => e.text_color(t.dim).italic()) : cell(String(v).replace(/\n/g, "↵"), j))));
          })).size_full().on_item_click((key, cx) => { this.selected = this.selected === Number(key) ? -1 : Number(key); cx.notify(); }))
          .child(Scrollbar.vertical("grid").absolute().inset_0())));
  }

  inspector(r, t) {
    const row = r.rows[this.selected];
    const doc = r.docs?.[this.selected];
    const lines = doc && typeof doc === "object" ? mongo.showPretty(doc).split("\n") : r.columns.map((c, i) => `${c}: ${row[i] === null ? "NULL" : row[i]}`);
    return v_flex().h(Math.min(260, Math.round(this.size.height * 0.3))).flex_none().border_t(1).border_color(t.border)
      .child(h_flex().h(28).px(12).items_center().text_size(12).child(div().flex_1().text_color(t.muted).child(`Row ${this.offset + this.selected + 1}`))
        .child(div().id("close-row").px(6).cursor_pointer().text_color(t.dim).on_click((_e, cx) => { this.selected = -1; cx.notify(); }).child("×")))
      .child(v_flex().id("row-detail").flex_1().min_h(0).overflow_y_scroll().px(12).pb(8).font_family(mono()).text_size(12).children(lines.slice(0, 2000).map((l) => div().child(l || " "))));
  }

  formView(t) {
    const f = this.form;
    const kind = (k, label) => div().id(`kind-${k}`).px(10).h(26).flex().items_center().rounded(6).cursor_pointer().text_size(12)
      .when(f.kind === k, (e) => e.bg(t.selected)).hover((s) => s.bg(t.hover)).on_click((_e, cx) => { f.kind = k; cx.notify(); }).child(label);
    const box = v_flex().w(Math.min(620, this.size.width - 40)).p(18).gap(10).rounded(10).bg(t.popover ?? t.surface).border_1().border_color(t.border).shadow_lg()
      .child(div().font_semibold().child(f.existing ? `Edit ${f.existing.name}` : "New connection"))
      .child(h_flex().gap(6).child(kind("postgres", "Postgres")).child(kind("mongo", "MongoDB")))
      .child(this.field(f.name, t))
      .child(this.field(f.uri, t))
      .child(div().text_size(11).text_color(t.dim).child(f.kind === "postgres"
        ? "postgresql://user:password@host:5432/database?sslmode=require. The password is moved to your macOS keychain (herdr-db-client) and taken out of what is saved."
        : "mongodb://user:password@host:27017/?authSource=admin or mongodb+srv://… The password is moved to your macOS keychain (herdr-db-client) and taken out of what is saved."))
      .child(h_flex().id("writes").gap(8).items_center().cursor_pointer().on_click((_e, cx) => { f.writes = !f.writes; cx.notify(); })
        .child(div().w(16).h(16).rounded(4).border_1().border_color(t.input ?? t.border).when(f.writes, (e) => e.bg(t.ansi1)))
        .child(div().text_size(12).child("Allow writes"))
        .child(div().text_size(11).text_color(t.dim).child(f.kind === "postgres" ? "Off: every session is read-only (default_transaction_read_only)." : "Off: only find, count and aggregate without $out or $merge; no shell.")))
      .when(Boolean(f.message), (e) => e.child(div().text_size(12).text_color(/^Connected/.test(f.message) ? t.ansi2 : t.ansi1).child(f.message)))
      .child(h_flex().gap(8)
        .child(this.button("form-test", "Test", (cx) => this.saveForm(cx, true), t))
        .child(this.button("form-save", "Save", (cx) => this.saveForm(cx), t, true, "primary"))
        .child(this.button("form-cancel", "Cancel", () => this.closeForm(), t, true, "ghost"))
        .child(div().flex_1())
        .when(Boolean(f.existing), (e) => e.child(this.button("form-remove", "Remove", () => this.removeConnection(f.existing), t, true, "danger"))))
      .child(div().text_size(10).text_color(t.dim).child("Read-only guards against mistakes; for a hard guarantee use a database user that can only read."));
    return div().absolute().inset_0().flex().items_center().justify_center().bg("#00000066").on_mouse_down("left", (_e, cx) => cx.stop_propagation()).child(box);
  }
}

function sizeText(bytes) {
  if (!Number.isFinite(bytes)) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  if (bytes < 1024 ** 3) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
}
