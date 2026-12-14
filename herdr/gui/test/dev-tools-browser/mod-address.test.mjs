// Tests of the browser panel's address field: what is typed, as the URL to open. The cases
// browserc.py's normalize_url has (test/browserc/test_browserc.py) give the same URLs here.
import { test } from "node:test";
import assert from "node:assert/strict";
import { normalizeAddress, displayUrl, isBlankPage, SEARCH } from "../../mods/dev-tools-browser/address.js";

test("normalizeAddress: matches browserc cases", () => {
  const cases = [
    ["3000", "http://localhost:3000"],
    [":5173", "http://localhost:5173"],
    ["localhost:5173/x?y=1", "http://localhost:5173/x?y=1"],
    ["127.0.0.1:8080/a", "http://127.0.0.1:8080/a"],
    ["http://127.0.0.1:8080/a", "http://127.0.0.1:8080/a"],
    ["http://[::1]:3000/", "http://[::1]:3000/"],
    ["http://0.0.0.0:3000", "http://localhost:3000"],
    ["0.0.0.0:8000/x", "http://localhost:8000/x"],
    ["https://example.com/p", "https://example.com/p"],
    ["example.com", "https://example.com"],
    ["  http://localhost:3000  ", "http://localhost:3000"],
    ["about:blank", "about:blank"],
    ["file:///tmp/a.html", "file:///tmp/a.html"],
  ];
  for (const [typed, want] of cases) assert.equal(normalizeAddress(typed), want, typed);
});

test("normalizeAddress: local forms", () => {
  assert.equal(normalizeAddress("[::1]:3000"), "http://[::1]:3000");
  assert.equal(normalizeAddress(":3000/x"), "http://localhost:3000/x");
  assert.equal(normalizeAddress("localhost"), "http://localhost");
  assert.equal(normalizeAddress("LOCALHOST:3000"), "http://LOCALHOST:3000");
  assert.equal(normalizeAddress("127.0.0.1"), "http://127.0.0.1");
});

test("normalizeAddress: host port is http", () => {
  assert.equal(normalizeAddress("myapp:8080"), "http://myapp:8080");
  assert.equal(normalizeAddress("myapp:8080/api?x=1"), "http://myapp:8080/api?x=1");
  assert.equal(normalizeAddress("dev.example.com:8443/"), "http://dev.example.com:8443/");
});

test("normalizeAddress: spaces and bare words search", () => {
  assert.equal(normalizeAddress("how to center a div"), `${SEARCH}how%20to%20center%20a%20div`);
  assert.equal(normalizeAddress("react"), `${SEARCH}react`);
  assert.equal(normalizeAddress("a&b=c d"), `${SEARCH}a%26b%3Dc%20d`);
});

test("normalizeAddress: known schemes keep spaces", () => {
  assert.equal(normalizeAddress("http://localhost:3000/a b"), "http://localhost:3000/a b");
  assert.equal(normalizeAddress("file:///tmp/my page.html"), "file:///tmp/my page.html");
});

test("normalizeAddress: other schemes kept", () => {
  assert.equal(normalizeAddress("chrome://version"), "chrome://version");
  assert.equal(normalizeAddress("view-source:https://example.com"), "view-source:https://example.com");
});

test("normalizeAddress: empty is null", () => {
  assert.equal(normalizeAddress(""), null);
  assert.equal(normalizeAddress("   "), null);
  assert.equal(normalizeAddress(null), null);
  assert.equal(normalizeAddress(undefined), null);
});

test("displayUrl: blank pages show nothing", () => {
  for (const url of ["about:blank", "chrome://newtab/", "chrome://new-tab-page/", "", null, undefined]) {
    assert.equal(isBlankPage(url), true, String(url));
    assert.equal(displayUrl(url), "", String(url));
  }
  assert.equal(displayUrl("http://localhost:3000/"), "http://localhost:3000/");
  assert.equal(isBlankPage("about:blank#x"), false);
});
