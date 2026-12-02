// Tests of the API client's projects: you choose each one's collections in a browser of its folder;
// nothing is found or loaded for you.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as projects from "../../mods/api-client/projects.js";

test("projectOf: the git checkout first (a worktree is its own), else the space's folder, else the folder", () => {
  assert.equal(projects.projectOf("/w/app-wt", "/w/app", "/w/app-wt/src"), "/w/app-wt");
  assert.equal(projects.projectOf(null, "/w/app", "/tmp"), "/w/app");
  assert.equal(projects.projectOf(null, null, "/tmp"), "/tmp");
  assert.equal(projects.projectOf(null, null, null), null);
});

test("folderEntries: folders first (hidden ones too, not node_modules), then .json/.yaml/.yml files, by name; a folder holding a Bruno collection is one", () => {
  const listing = projects.folderEntries("/w/app", {
    folders: ["/w/app/packages", "/w/app/bruno", "/w/app/Api", "/w/app/.git", "/w/app/.bruno", "/w/app/node_modules", "/w/app/dist"],
    files: ["/w/app/tsconfig.json", "/w/app/openapi.yaml", "/w/app/.eslintrc.json"],
    markers: ["/w/app/bruno/bruno.json", "/w/app/packages/x/bruno.json", "/w/app/.bruno/opencollection.yml"],
  });
  assert.deepEqual(listing.entries, [
    { path: "/w/app/.bruno", name: ".bruno", type: "collection" },
    { path: "/w/app/.git", name: ".git", type: "folder" },
    { path: "/w/app/Api", name: "Api", type: "folder" },
    { path: "/w/app/bruno", name: "bruno", type: "collection" },
    { path: "/w/app/dist", name: "dist", type: "folder" },
    { path: "/w/app/packages", name: "packages", type: "folder" },
    { path: "/w/app/openapi.yaml", name: "openapi.yaml", type: "file" },
    { path: "/w/app/tsconfig.json", name: "tsconfig.json", type: "file" },
  ]);
  assert.equal(listing.isCollection, false);
  assert.equal(listing.more, 0);
});

test("folderEntries: a folder that is itself a Bruno collection (bruno.json or opencollection.yml), and a cap", () => {
  assert.equal(projects.folderEntries("/w/shop", { files: ["/w/shop/bruno.json"] }).isCollection, true);
  assert.equal(projects.folderEntries("/w/pets", { files: ["/w/pets/opencollection.yml"] }).isCollection, true);
  const many = projects.folderEntries("/w/big", { files: Array.from({ length: 12 }, (_, i) => `/w/big/f${String(i).padStart(2, "0")}.json`) }, 10);
  assert.equal(many.entries.length, 10);
  assert.equal(many.more, 2);
});

test("treeRows: the open folders' contents under them, indented; loading, failed and empty folders say so", () => {
  const listings = new Map([
    ["/w/app", projects.folderEntries("/w/app", { folders: ["/w/app/packages", "/w/app/docs"], files: ["/w/app/openapi.json"] })],
    ["/w/app/packages", projects.folderEntries("/w/app/packages", { folders: ["/w/app/packages/api", "/w/app/packages/web"] })],
    ["/w/app/packages/api", projects.folderEntries("/w/app/packages/api", { files: ["/w/app/packages/api/spec.yaml"] })],
    ["/w/app/packages/web", projects.folderEntries("/w/app/packages/web", {})],
    ["/w/app/docs", { error: "Permission denied" }],
  ]);
  const rows = projects.treeRows("/w/app", new Set(["/w/app/packages", "/w/app/packages/api", "/w/app/packages/web", "/w/app/docs"]), listings);
  assert.deepEqual(rows.map((r) => [r.depth, r.type, r.name ?? r.text ?? "", Boolean(r.open)]), [
    [0, "folder", "docs", true],
    [1, "error", "Permission denied", false],
    [0, "folder", "packages", true],
    [1, "folder", "api", true],
    [2, "file", "spec.yaml", false],
    [1, "folder", "web", true],
    [2, "empty", "", false],
    [0, "file", "openapi.json", false],
  ]);
  const closed = projects.treeRows("/w/app", new Set(), listings);
  assert.deepEqual(closed.map((r) => r.name), ["docs", "packages", "openapi.json"]);
  assert.deepEqual(projects.treeRows("/w/app", new Set(["/w/app/packages"]), new Map([["/w/app", listings.get("/w/app")], ["/w/app/packages", null]])).map((r) => r.type),
    ["folder", "folder", "loading", "file"]);
  assert.deepEqual(projects.treeRows("/w/app", new Set(), new Map()).map((r) => r.type), ["loading"]);
});

test("treeRows: a project that is itself a Bruno collection offers the whole folder first; a capped folder says how many more", () => {
  const listings = new Map([["/w/shop", projects.folderEntries("/w/shop", { folders: ["/w/shop/users"], files: ["/w/shop/bruno.json"] })]]);
  assert.deepEqual(projects.treeRows("/w/shop", new Set(), listings).map((r) => [r.type, r.path]),
    [["collection", "/w/shop"], ["folder", "/w/shop/users"], ["file", "/w/shop/bruno.json"]]);
  const big = new Map([["/w/big", projects.folderEntries("/w/big", { files: ["/w/big/a.json", "/w/big/b.json", "/w/big/c.json"] }, 2)]]);
  assert.deepEqual(projects.treeRows("/w/big", new Set(), big).map((r) => [r.type, r.count ?? null]), [["file", null], ["file", null], ["more", 1]]);
});

test("chosenOf: only what you chose for the project; an older build's last, opened and folders are not carried over", () => {
  assert.deepEqual(projects.chosenOf({ last: "/w/app/packages/common/adk-client/openapi.json", opened: ["/x.json"], folders: ["/w/c"] }), []);
  assert.deepEqual(projects.chosenOf({ chosen: [{ path: "/w/app/api.yaml", kind: "openapi" }, { path: "/w/app/bruno", kind: "bruno" }, { path: 3 }, null, { path: "/w/x", kind: "zip" }] }),
    [{ path: "/w/app/api.yaml", kind: "openapi" }, { path: "/w/app/bruno", kind: "bruno" }]);
  assert.deepEqual(projects.chosenOf(undefined), []);
});

test("withChosen: what you chose goes first, once, with its kind, up to the limit", () => {
  const a = { path: "/w/app/a.yaml", kind: "openapi" }, b = { path: "/w/app/bruno", kind: "bruno" };
  assert.deepEqual(projects.withChosen([a, b], b), [b, a]);
  assert.deepEqual(projects.withChosen(undefined, a), [a]);
  assert.equal(projects.withChosen(Array.from({ length: 12 }, (_, i) => ({ path: `/f${i}`, kind: "openapi" })), a).length, 8);
});

test("chosenTitle: a path in the project relative to it (the project itself by its name); one outside is not", () => {
  assert.equal(projects.chosenTitle("/w/app/packages/api/openapi.yaml", "/w/app"), "packages/api/openapi.yaml");
  assert.equal(projects.chosenTitle("/w/app", "/w/app"), "app");
  assert.equal(projects.chosenTitle("/w/app-wt/openapi.yaml", "/w/app"), null);
  assert.equal(projects.chosenTitle("/x/openapi.yaml", null), null);
});

test("collectionId: a collection's own, or the project's for requests without one", () => {
  assert.equal(projects.collectionId("/w/app/openapi.yaml", "/w/app"), "/w/app/openapi.yaml");
  assert.equal(projects.collectionId(null, "/w/app"), "folder:/w/app");
  assert.notEqual(projects.collectionId(null, "/w/app"), projects.collectionId(null, "/w/app-wt"));
});

test("insideFolder: the project folder itself and what is under it, not a folder that only starts the same", () => {
  assert.equal(projects.insideFolder("/w/app", "/w/app"), true);
  assert.equal(projects.insideFolder("/w/app/api", "/w/app"), true);
  assert.equal(projects.insideFolder("/w/app-wt", "/w/app"), false);
  assert.equal(projects.insideFolder("/w/app", null), false);
});
