// Tests of the Env panel's env files: read as dotenv reads them, edited one key's lines at a time
// (everything else kept byte for byte), grouped into environments (tabs) and projects (folders).
//
// The values a file must give were taken from the dotenv the user's apps load (cargoconnect's
// node_modules/dotenv, 16.4.7): dotenv.parse() was run once on each fixture below and its answer
// pasted here, so these tests hold env.js to what the apps will really read.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as env from "../../mods/env-editor/env.js";

const FIXTURES = {
  basic: ["A=1\nB = two\nexport C=3\nD:  four\nE=\nF\n", { A: "1", B: "two", C: "3", D: "four", E: "" }],
  inline: ["A=abc # note\nB=abc#def\nC='x # y' # c\nD=\"x#y\"\n", { A: "abc", B: "abc", C: "x # y", D: "x#y" }],
  quotes: ["A='single'\nB=\"double\"\nC=`back`\nD='it\\'s'\nE=\"a\\nb\"\nF='a\\nb'\nG=\"say \\\"hi\\\"\"\n",
    { A: "single", B: "double", C: "back", D: "it\\'s", E: "a\nb", F: "a\\nb", G: "say \\\"hi\\\"" }],
  multiline: ["A=\"line1\nline2\"\nB='x\ny'\nC=after\n", { A: "line1\nline2", B: "x\ny", C: "after" }],
  unterminated: ["A='abc\nB=2\n", { A: "'abc", B: "2" }],
  junk: ["A='abc'def\nB=2\n", { A: "'abc'def", B: "2" }],
  keys: ["1A=1\nA.B=2\nA-B=3\n", { "1A": "1", "A.B": "2", "A-B": "3" }],
  crlf: ["A=1\r\nB='x'\r\n", { A: "1", B: "x" }],
  commented: ["# A=1\n#B=2\nC=3\n", { C: "3" }],
  spaces: ["  A = 1  \n\tB=\t2\n", { A: "1", B: "2" }],
  dup: ["A=1\nA=2\n", { A: "2" }],
  empty: ["A=''\nB=\"\"\n", { A: "", B: "" }],
  swallow: ["A=1 #c\n# note\nB=2\n", { A: "1", B: "2" }],
};

test("valuesOf: gives what dotenv 16.4.7 gives, for each fixture", () => {
  for (const [name, [text, want]] of Object.entries(FIXTURES)) assert.deepEqual(env.valuesOf(text), want, name);
});

test("parseEnv: entries in file order with their lines; a multi-line value spans its lines", () => {
  const doc = env.parseEnv("A=\"line1\nline2\"\nB='x\ny'\nC=after\n");
  assert.deepEqual(doc.entries.map((e) => [e.key, e.line, e.end, e.quote, e.on]), [
    ["A", 0, 2, '"', true], ["B", 2, 4, "'", true], ["C", 4, 5, "", true],
  ]);
});

test("parseEnv: comment lines right above a key are its description; a blank line cuts them off", () => {
  const doc = env.parseEnv("# Service\n\n# The API's address\n#   used by the client\nAPI_URL=x\n\n# lonely\n\nPORT=1\n");
  const [api, port] = doc.entries;
  assert.equal(api.description, "The API's address\n  used by the client");
  assert.equal(api.descFrom, 2);
  assert.equal(port.description, "");
});

test("parseEnv: a comment block at the top followed by a blank line is the file's header, not a description", () => {
  assert.equal(env.parseEnv("# Webapp env\n# staging\n\nA=1\n").header, "Webapp env\nstaging");
  const glued = env.parseEnv("# Webapp env\nA=1\n");
  assert.equal(glued.header, null);
  assert.equal(glued.entries[0].description, "Webapp env");
  assert.equal(env.parseEnv("A=1\n").header, null);
});

test("parseEnv: a commented-out KEY=value is an entry that is off, with its own description", () => {
  const doc = env.parseEnv("# old address\n# API_URL='http://old'\n#PORT=1\n# export TOKEN=abc # why\n# Note: not a key\n# see the README\nLIVE=1\n");
  assert.deepEqual(doc.entries.map((e) => [e.key, e.value, e.on, e.description]), [
    ["API_URL", "http://old", false, "old address"],
    ["PORT", "1", false, ""],
    ["TOKEN", "abc", false, ""],
    ["LIVE", "1", true, "Note: not a key\nsee the README"],
  ]);
  assert.deepEqual(env.valuesOf("# A=1\nB=2\n"), { B: "2" });
});

test("parseEnv: of two entries with one key, the earlier is overridden (dotenv keeps the last)", () => {
  const doc = env.parseEnv("A=1\nB=2\nA=3\n# A=4\n");
  assert.deepEqual(doc.entries.map((e) => e.overridden), [true, false, false, false]);
});

test("formatValue: plain when nothing in it needs quotes, else single quotes, else double, never backticks", () => {
  // Each written form below was checked with dotenv 16.4.7: dotenv.parse("K=" + form) gives the value back.
  const cases = [
    ["plain", "plain"], ["a b", "'a b'"], [" lead", "' lead'"], ["has#hash", "'has#hash'"], ["it's", "\"it's\""],
    ["say \"hi\"", "'say \"hi\"'"], ["C:\\path", "'C:\\path'"], ["multi\nline", "\"multi\\nline\""],
    ["$HOME/x", "$HOME/x"], ["a=b", "a=b"], ["", ""], ["'quoted'", "\"'quoted'\""], ["x`y", "'x`y'"],
    ["tab\there", "'tab\there'"], ["multi\nline'", "\"multi\\nline'\""],
  ];
  for (const [value, written] of cases) assert.equal(env.formatValue(value), written, JSON.stringify(value));
  for (const [value] of cases) assert.equal(env.valuesOf(`K=${env.formatValue(value)}\n`).K, value, `round trip ${JSON.stringify(value)}`);
});

test("formatValue: keeps the value's quotes when the new value fits them", () => {
  assert.equal(env.formatValue("abc", "'"), "'abc'");
  assert.equal(env.formatValue("abc", '"'), '"abc"');
  assert.equal(env.formatValue("it's", "'"), "\"it's\"");
  assert.equal(env.formatValue("abc", "`"), "abc");
});

test("formatValue: a plain value stays plain while dotenv still reads it whole (sz-user-webapp-v2's VITE_APP_NAME=Some App)", () => {
  assert.equal(env.formatValue("Your App", ""), "Your App");
  assert.equal(env.formatValue(" lead", ""), "' lead'");
  assert.equal(env.formatValue("a#b", ""), "'a#b'");
  assert.equal(env.formatValue("'x' y", ""), "\"'x' y\"");
  assert.equal(env.formatValue("it's x", ""), "\"it's x\"");
  assert.equal(env.formatValue("C:\\a b", ""), "'C:\\a b'");
  assert.equal(env.formatValue("Your App"), "'Your App'"); // a new key gets the form every reader agrees on
  assert.equal(env.setValue("A=My App\n", 0, "Your App"), "A=Your App\n");
  assert.equal(env.valuesOf("A=Your App\n").A, "Your App");
});

test("formatValue: a value no env file can hold safely is refused", () => {
  assert.equal(env.formatValue("it's \"both\""), null);
  assert.equal(env.formatValue("a\\b\nc"), null);
  assert.equal(env.formatValue("x'\ny\"z"), null);
});

test("setValue: rewrites only that key's line, keeping export, the separator, the quotes and an inline comment", () => {
  const text = "# head\n\nexport A = 'one' # first\r\nB=two\nC: three\n";
  assert.equal(env.setValue(text, 0, "uno"), "# head\n\nexport A = 'uno' # first\r\nB=two\nC: three\n");
  assert.equal(env.setValue(text, 1, "a b"), "# head\n\nexport A = 'one' # first\r\nB=a b\nC: three\n");
  assert.equal(env.setValue(text, 1, "a#b"), "# head\n\nexport A = 'one' # first\r\nB='a#b'\nC: three\n");
  assert.equal(env.setValue(text, 2, "3"), "# head\n\nexport A = 'one' # first\r\nB=two\nC: 3\n");
});

test("setValue: a multi-line value becomes one line; an off entry stays off", () => {
  assert.equal(env.setValue("A=\"l1\nl2\"\nB=1\n", 0, "x\ny"), "A=\"x\\ny\"\nB=1\n");
  assert.equal(env.setValue("# A=1\nB=2\n", 0, "it's"), "# A=\"it's\"\nB=2\n");
});

test("setValue: refuses a value it can't write safely, with the reason", () => {
  assert.throws(() => env.setValue("A=1\n", 0, "it's \"both\""), { message: env.UNSAFE });
});

test("renameKey: changes the key only; refuses a name that isn't a key", () => {
  assert.equal(env.renameKey("export A = 'one' # c\n", 0, "B_2"), "export B_2 = 'one' # c\n");
  assert.equal(env.renameKey("# A=1\n", 0, "B"), "# B=1\n");
  assert.throws(() => env.renameKey("A=1\n", 0, "has space"), { message: env.BAD_KEY });
  assert.throws(() => env.renameKey("A=1\n", 0, "9A"), { message: env.BAD_KEY });
});

test("setOn: turning a key off comments its line, turning it on uncomments it", () => {
  assert.equal(env.setOn("A=1\nB=2\n", 1, false), "A=1\n# B=2\n");
  assert.equal(env.setOn("# A=1\n#B=2\n#  C=3\n", 0, true), "A=1\n#B=2\n#  C=3\n");
  assert.equal(env.setOn("#B=2\n", 0, true), "B=2\n");
  assert.equal(env.setOn("#  C=3\n", 0, true), " C=3\n");
  assert.throws(() => env.setOn("A=\"l1\nl2\"\n", 0, false), { message: env.MULTI_LINE });
});

test("removeEntry: removes the key's lines and its description, never the top of the file's comment block", () => {
  assert.equal(env.removeEntry("A=1\n# about B\nB=2\nC=3\n", 1), "A=1\nC=3\n");
  assert.equal(env.removeEntry("A=\"l1\nl2\"\nB=1\n", 0), "B=1\n");
  assert.equal(env.removeEntry("# Webapp env\nA=1\nB=2\n", 0), "# Webapp env\nB=2\n");
  assert.equal(env.removeEntry("A=1\nB=2", 1), "A=1\n");
});

test("addEntry: appends the key (and its description) at the end, ending the file with a newline", () => {
  assert.equal(env.addEntry("A=1\n", "B", "two words"), "A=1\nB='two words'\n");
  assert.equal(env.addEntry("A=1", "B", "2"), "A=1\nB=2\n");
  assert.equal(env.addEntry("", "B", "2", "what B is\nsecond line"), "# what B is\n# second line\nB=2\n");
  assert.equal(env.addEntry("A=1\r\n", "B", "2"), "A=1\r\nB=2\r\n");
  assert.throws(() => env.addEntry("", "bad key", "1"), { message: env.BAD_KEY });
  assert.throws(() => env.addEntry("", "B", "it's \"both\""), { message: env.UNSAFE });
});

test("edits keep everything else byte for byte, CRLF and missing final newline included", () => {
  const text = "# top\r\n\r\nA=1\r\n# x\r\nB=2";
  const doc = env.parseEnv(text);
  assert.equal(env.setValue(text, doc.entries.findIndex((e) => e.key === "A"), "9"), "# top\r\n\r\nA=9\r\n# x\r\nB=2");
});

test("changedKeys: the keys whose value or on/off differs, and the ones added or removed", () => {
  assert.deepEqual([...env.changedKeys("A=1\nB=2\n# C=3\nD=4\n", "A=1\nB=9\nC=3\nE=5\n")].sort(), ["B", "C", "D", "E"]);
  assert.equal(env.changedKeys("A=1\n", "A=1\n").size, 0);
});

test("envNameOf: .env.<name> and <name>.env name an environment; .env is its own; anything else is not an env file", () => {
  assert.equal(env.envNameOf(".env"), ".env");
  assert.equal(env.envNameOf(".env.staging"), "staging");
  assert.equal(env.envNameOf(".env.agent.local"), "agent.local");
  assert.equal(env.envNameOf("dev.env"), "dev");
  assert.equal(env.envNameOf(".envrc"), null);
  assert.equal(env.envNameOf("env"), null);
  assert.equal(env.envNameOf(".env.swp"), null);
  assert.equal(env.envNameOf(".env.local~"), null);
  assert.equal(env.envNameOf("config.json"), null);
});

test("tabOrder: .env, then local, dev, staging, production as present, the rest A to Z, example last", () => {
  assert.deepEqual(env.tabOrder(["example", "lite", "production", "staging", "emulator", "local", ".env", "dev", "cargoconnectstaging", "local"]),
    [".env", "local", "dev", "staging", "production", "cargoconnectstaging", "emulator", "lite", "example"]);
  assert.deepEqual(env.tabOrder(["prod", "development"]), ["development", "prod"]);
});

test("envFilesFrom: env files from git's NUL-separated lists, without folders (ignored or nested checkouts), sorted, capped", () => {
  const tracked = "packages/web/.env.local\0.env.example\0README.md\0";
  const ignored = ".env\0node_modules/\0.claude/worktrees/x/\0packages/web/.env.local\0config/dev.env\0";
  assert.deepEqual(env.envFilesFrom([tracked, ignored]), { files: [".env", ".env.example", "config/dev.env", "packages/web/.env.local"], more: 0 });
  assert.deepEqual(env.envFilesFrom(["a/.env\0b/.env\0c/.env\0"], 2), { files: ["a/.env", "b/.env"], more: 1 });
});

test("projectsOf: one project per folder holding env files, the top folder first, each env's file", () => {
  assert.deepEqual(env.projectsOf(["packages/web/.env.local", ".env.example", "packages/web/.env.staging", "config/dev.env"]), [
    { dir: "", files: { example: ".env.example" } },
    { dir: "config", files: { dev: "config/dev.env" } },
    { dir: "packages/web", files: { local: "packages/web/.env.local", staging: "packages/web/.env.staging" } },
  ]);
});

test("labelOf: the folder's last part stands out; the top folder is named after the repository", () => {
  assert.deepEqual(env.labelOf("packages/apps/webapp", "cargoconnect"), { lead: "packages/apps/", last: "webapp" });
  assert.deepEqual(env.labelOf("", "cargoconnect"), { lead: "", last: "cargoconnect" });
});

test("gapsOf: keys the project's other env files have on, missing here (neither on nor off), with where they are", () => {
  const byEnv = {
    local: { live: ["API", "SENTRY", "ONLY_LOCAL"], off: [] },
    staging: { live: ["API"], off: ["ONLY_LOCAL"] },
    production: { live: ["API", "SENTRY"], off: ["OLD"] },
  };
  assert.deepEqual(env.gapsOf(byEnv, "staging"), [{ key: "SENTRY", in: ["local", "production"] }]);
  assert.deepEqual(env.gapsOf(byEnv, "production"), [{ key: "ONLY_LOCAL", in: ["local"] }]);
  assert.deepEqual(env.gapsOf(byEnv, "local"), []);
});

test("createNameOf: a new file for an environment follows the project's naming", () => {
  assert.equal(env.createNameOf({ local: "web/.env.local" }, "staging"), ".env.staging");
  assert.equal(env.createNameOf({ local: "config/local.env", prod: "config/prod.env" }, "staging"), "staging.env");
  assert.equal(env.createNameOf({}, "staging"), ".env.staging");
  assert.equal(env.createNameOf({ local: "config/local.env" }, ".env"), ".env");
});

test("reloadDue: a change waits for quiet and a gap after the last load; nothing changed waits for the poll", () => {
  const loaded = { dirtyAt: null, loadedAt: 1000, loadMs: 100 };
  assert.equal(env.reloadDue({ ...loaded, loadedAt: null }, 99999), false);
  assert.equal(env.reloadDue(loaded, 1000 + env.POLL_MS - 1), false);
  assert.equal(env.reloadDue(loaded, 1000 + env.POLL_MS), true);
  assert.equal(env.reloadDue({ ...loaded, dirtyAt: 2000 }, 2000 + env.QUIET_MS - 1), false);
  assert.equal(env.reloadDue({ ...loaded, dirtyAt: 2000 }, 2000 + env.QUIET_MS), true);
  assert.equal(env.reloadDue({ ...loaded, dirtyAt: 1100 }, 1500), false);
});
