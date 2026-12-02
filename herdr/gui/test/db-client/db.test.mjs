// Tests of the database client's SQL and MongoDB logic. The tests at the end
// run the real psql and mongosh command lines against the scratch databases
// when they are up (see README: herdr-dbtest-pg on 55432, herdr-dbtest-mongo
// on 57017), and are skipped otherwise.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import * as sql from "../../mods/db-client/sql.js";
import * as mongo from "../../mods/db-client/mongo.js";

test("splitStatements splits at semicolons outside quotes and comments", () => {
  assert.deepEqual(sql.splitStatements("select 1; select ';' as a; -- c;\nselect $$a;b$$; select $x$ ; $x$"), ["select 1", "select ';' as a", "-- c;\nselect $$a;b$$", "select $x$ ; $x$"]);
  assert.deepEqual(sql.splitStatements("select 'it''s;'; /* a; /* nested; */ b; */ select \"a;b\" from t;"), ["select 'it''s;'", "/* a; /* nested; */ b; */ select \"a;b\" from t"]);
  assert.deepEqual(sql.splitStatements("select E'a\\';b'; select 2"), ["select E'a\\';b'", "select 2"]);
  assert.deepEqual(sql.splitStatements("  ;; -- only a comment\n"), []);
});

test("parseCSV reads quoted commas, quotes and line breaks", () => {
  assert.deepEqual(sql.parseCSV('a,b\n"x,1","say ""hi"""\n"two\nlines",\n'), [["a", "b"], ["x,1", 'say "hi"'], ["two\nlines", ""]]);
});

test("readResult tells a table from a command tag, and NULL from empty", () => {
  assert.deepEqual(sql.readResult(`id,email\n1,\n2,${sql.NULL}\n`), { columns: ["id", "email"], rows: [["1", ""], ["2", null]] });
  assert.deepEqual(sql.readResult("UPDATE 3\n"), { tag: "UPDATE 3" });
  assert.deepEqual(sql.readResult("id\n"), { columns: ["id"], rows: [] });
});

test("readRun splits the output per statement and drops the one that failed", () => {
  const out = `a\n1\n${sql.MARK}\nUPDATE 2\n${sql.MARK}\n`;
  assert.deepEqual(sql.readRun(out, ["select 1 as a", "update t set x=1", "select nope"]).map((r) => r.tag ?? r.rows.length), [1, "UPDATE 2"]);
});

test("quoting identifiers and literals", () => {
  assert.equal(sql.quoteIdent('we"ird'), '"we""ird"');
  assert.equal(sql.quoteLiteral("it's"), "'it''s'");
  assert.equal(sql.browseSQL("public", 'o"rders', 50.7, -3), 'select * from "public"."o""rders" limit 50 offset 0');
});

test("splitPassword takes the password out of a URI", () => {
  assert.deepEqual(sql.splitPassword("postgresql://u:p%40ss%3Aw@h:5432/db?sslmode=require"), { uri: "postgresql://u@h:5432/db?sslmode=require", password: "p@ss:w" });
  assert.deepEqual(mongo.splitPassword("mongodb+srv://u:p%2F@c.example.net/db?retryWrites=true"), { uri: "mongodb+srv://u@c.example.net/db?retryWrites=true", password: "p/" });
  assert.throws(() => mongo.splitPassword("postgres://x@h/db"), /mongodb/);
});

test("psqlArgs never puts the password on a command line", () => {
  const args = sql.psqlArgs({ psql: "/bin/psql", uri: "postgresql://u@h/db", statements: ["select 1"], account: "conn1" });
  assert.equal(args[0], "-c");
  assert.ok(!args.join(" ").includes("p@ss"));
  assert.deepEqual(args.slice(-4), ["-c", "select 1", "-c", `\\echo ${sql.MARK}`]);
  assert.equal(args[6], "1"); // read-only by default
});

test("parseShell reads shell syntax into canonical Extended JSON", () => {
  assert.deepEqual(mongo.parseShell("{ age: { $gt: 30 }, name: 'x', 'a.b': true, n: 1.5, big: 9007199254740993, }"),
    { age: { $gt: { $numberInt: "30" } }, name: "x", "a.b": true, n: { $numberDouble: "1.5" }, big: { $numberLong: "9007199254740992" } });
  assert.deepEqual(mongo.parseShell('{_id: ObjectId("6b07d02969bd5968a0abc238"), d: ISODate("2026-01-02T00:00:00Z"), re: /^a\\/b[/]/i, l: NumberLong("12"), u: UUID("00112233-4455-6677-8899-aabbccddeeff")}'), {
    _id: { $oid: "6b07d02969bd5968a0abc238" }, d: { $date: { $numberLong: String(Date.parse("2026-01-02T00:00:00Z")) } },
    re: { $regularExpression: { pattern: "^a\\/b[/]", options: "i" } }, l: { $numberLong: "12" }, u: { $binary: { base64: "ABEiM0RVZneImaq7zN3u/w==", subType: "04" } },
  });
  assert.deepEqual(mongo.parseShell(""), {});
  assert.deepEqual(mongo.parseShell("[{$match: {a: 1}}, // comment\n {$limit: 2}]"), [{ $match: { a: { $numberInt: "1" } } }, { $limit: { $numberInt: "2" } }]);
});

test("parseShell runs nothing: anything but literals is an error", () => {
  for (const text of ["{a: db.dropDatabase()}", "{a: (function(){})()}", "{a: process.exit(1)}", "{a: 1} + {b: 2}", "{a: ObjectId()}", "{a: ObjectId('zz')}"]) {
    assert.throws(() => mongo.parseShell(text), mongo.ShellError, text);
  }
});

test("writingStages finds $out and $merge", () => {
  assert.deepEqual(mongo.writingStages([{ $match: {} }, { $merge: { into: "x" } }]), ["$merge"]);
});

test("show writes Extended JSON as the shell does", () => {
  assert.equal(mongo.show({ _id: { $oid: "ab" }, d: { $date: { $numberLong: "0" } }, n: { $numberInt: "3" }, s: "x", a: [1, { b: null }] }), '{_id: ObjectId("ab"), d: ISODate("1970-01-01T00:00:00.000Z"), n: 3, s: "x", a: [1, {b: null}]}');
  assert.equal(mongo.show({ $binary: { base64: "ABEiM0RVZneImaq7zN3u/w==", subType: "04" } }), 'UUID("00112233-4455-6677-8899-aabbccddeeff")');
  assert.match(mongo.showPretty({ a: { b: 1 }, c: [{ d: 2 }] }), /\{\n  a: \{\n    b: 1\n  \},\n  c: \[\n    \{\n      d: 2\n    \}\n  \]\n\}/);
});

test("table makes columns of the top-level fields, _id first", () => {
  const t = mongo.table([{ b: 1, _id: { $oid: "x" } }, { c: "y" }]);
  assert.deepEqual(t.columns, ["_id", "b", "c"]);
  assert.deepEqual(t.rows, [['ObjectId("x")', "1", ""], ["", "", '"y"']]);
});

test("readAnswer finds the marked line, or reports what was printed", () => {
  assert.deepEqual(mongo.readAnswer(`noise\n${mongo.MARK}{"ok":true,"value":1}\n`), { ok: true, value: 1 });
  assert.equal(mongo.readAnswer("", "MongoServerError: auth failed").error, "MongoServerError: auth failed");
});

// ------------------------------------------------------------ against the scratch databases

const PSQL = ["/opt/homebrew/opt/libpq/bin/psql", "/opt/homebrew/bin/psql", "/usr/local/bin/psql"].find(existsSync);
const MONGOSH = ["/opt/homebrew/bin/mongosh", "/usr/local/bin/mongosh"].find(existsSync);
const up = (name) => { try { return execFileSync("docker", ["inspect", "-f", "{{.State.Running}}", name], { stdio: ["ignore", "pipe", "ignore"] }).toString().trim() === "true"; } catch { return false; } };
const PG_URI = "postgresql://tester:s3cret%20pass%3Aword@127.0.0.1:55432/shop";
const MONGO_URI = "mongodb://tester:mongoTestPass1@127.0.0.1:57017/?authSource=admin&directConnection=true";
const run = (args) => new Promise((resolve) => execFile("sh", args, { timeout: 60000 }, (error, stdout, stderr) => resolve({ code: error?.code ?? 0, stdout, stderr })));

test("psql: a read-only run returns tables, and refuses a write", { skip: !(PSQL && up("herdr-dbtest-pg")) && "scratch Postgres not running" }, async () => {
  const statements = sql.splitStatements("select id, email from customers order by id limit 2; select count(*) as n from orders");
  const r = await run(sql.psqlArgs({ psql: PSQL, uri: PG_URI, statements }));
  assert.equal(r.code, 0, r.stderr);
  const [first, second] = sql.readRun(r.stdout, statements);
  assert.deepEqual(first.columns, ["id", "email"]);
  assert.deepEqual(first.rows, [["1", "ada@example.com"], ["2", null]]);
  assert.deepEqual(second.rows, [["250"]]);
  const w = await run(sql.psqlArgs({ psql: PSQL, uri: PG_URI, statements: ["update customers set vip = vip where id = 1"] }));
  assert.notEqual(w.code, 0);
  assert.match(w.stderr, /read-only transaction/);
});

test("psql: the browser's queries work, quoting included", { skip: !(PSQL && up("herdr-dbtest-pg")) && "scratch Postgres not running" }, async () => {
  const statements = [sql.TABLES_SQL, sql.columnsSQL("public", "customers"), sql.browseSQL("public", "orders", 3, 1), sql.countSQL("reporting", "big_orders")];
  const r = await run(sql.psqlArgs({ psql: PSQL, uri: PG_URI, statements }));
  assert.equal(r.code, 0, r.stderr);
  const [tables, columns, rows, count] = sql.readRun(r.stdout, statements);
  assert.ok(tables.rows.some(([s, t, kind]) => s === "reporting" && t === "big_orders" && kind === "VIEW"));
  assert.deepEqual(columns.rows.map((c) => c[0]), ["id", "name", "email", "vip", "created"]);
  assert.equal(rows.rows.length, 3);
  assert.equal(rows.rows[0][0], "2");
  assert.ok(Number(count.rows[0][0]) > 0);
});

test("psql: writes go through when the connection allows them", { skip: !(PSQL && up("herdr-dbtest-pg")) && "scratch Postgres not running" }, async () => {
  const statements = ["update customers set vip = vip where id = 1"];
  const r = await run(sql.psqlArgs({ psql: PSQL, uri: PG_URI, statements, readOnly: false }));
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(sql.readRun(r.stdout, statements)[0].tag, "UPDATE 1");
});

const mongoRun = async (request) => {
  const r = await run(mongo.mongoshArgs({ mongosh: MONGOSH, uri: MONGO_URI, request }));
  return mongo.readAnswer(r.stdout, r.stderr);
};

test("mongosh: list, find with a shell filter, count and aggregate", { skip: !(MONGOSH && up("herdr-dbtest-mongo")) && "scratch Mongo not running" }, async () => {
  const dbs = await mongoRun({ kind: "databases" });
  assert.ok(dbs.ok, dbs.error);
  assert.ok(dbs.value.some((d) => d.name === "shop"));
  const cols = await mongoRun({ kind: "collections", db: "shop" });
  assert.deepEqual(cols.value.map((c) => c.name).sort(), ["customers", "orders"]);
  const found = await mongoRun({ kind: "find", db: "shop", collection: "orders", filter: mongo.parseShell("{status: 'paid', 'customer.vip': true}"), projection: mongo.parseShell("{number: 1, _id: 0}"), sort: mongo.parseShell("{number: -1}"), limit: 3, skip: 0 });
  const page2 = await mongoRun({ kind: "find", db: "shop", collection: "orders", filter: {}, sort: { number: 1 }, limit: 2, skip: 100 });
  assert.ok(page2.ok, page2.error);
  assert.deepEqual(page2.value.map((d) => mongo.show(d.number)), ["101", "102"]);
  assert.ok(found.ok, found.error);
  assert.deepEqual(found.value.map((d) => mongo.show(d)), ["{number: 119}", "{number: 113}", "{number: 107}"]);
  const count = await mongoRun({ kind: "count", db: "shop", collection: "orders", filter: mongo.parseShell("{placed: {$gte: ISODate('2026-04-01')}}") });
  assert.equal(mongo.show(count.value), "30");
  const agg = await mongoRun({ kind: "aggregate", db: "shop", collection: "orders", pipeline: mongo.parseShell("[{$group: {_id: '$status', n: {$sum: 1}}}, {$sort: {_id: 1}}]") });
  assert.deepEqual(agg.value.map((d) => mongo.show(d)), ['{_id: "new", n: 40}', '{_id: "paid", n: 40}', '{_id: "sent", n: 40}']);
});

test("mongosh: read-only refuses $out and the shell; errors are answers", { skip: !(MONGOSH && up("herdr-dbtest-mongo")) && "scratch Mongo not running" }, async () => {
  const out = await mongoRun({ kind: "aggregate", db: "shop", collection: "orders", pipeline: [{ $out: "copy" }] });
  assert.equal(out.ok, false);
  assert.match(out.error, /read-only/);
  const shell = await mongoRun({ kind: "shell", db: "shop", code: "db.orders.deleteMany({})" });
  assert.equal(shell.ok, false);
  const bad = await mongoRun({ kind: "find", db: "shop", collection: "orders", filter: { $nope: 1 } });
  assert.equal(bad.ok, false);
  assert.match(bad.error, /\$nope/);
  const still = await mongoRun({ kind: "count", db: "shop", collection: "orders" });
  assert.equal(mongo.show(still.value), "120");
});

test("mongosh: the shell runs your code when writes are allowed", { skip: !(MONGOSH && up("herdr-dbtest-mongo")) && "scratch Mongo not running" }, async () => {
  const r = await mongoRun({ kind: "shell", writes: true, db: "shop", code: "db.customers.find({name: 'Ada'}, {_id: 0, name: 1})" });
  assert.ok(r.ok, r.error);
  assert.deepEqual(r.value.map((d) => mongo.show(d)), ['{name: "Ada"}']);
});
