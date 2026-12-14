// dev-tools bruno-client: runs the Bruno VS Code extension's backend without
// VS Code. Loads the INSTALLED extension's dist/extension.js (never a copy)
// with the stand-in `vscode` module, activates it with a private context, and
// talks to it the way its own web screens do: an "invoke" message into its
// sidebar view, a "response" back; "event" messages are everything it
// broadcasts (collection tree, request progress, script logs).
"use strict";
const Module = require("module");
const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");
const { makeVscode, fileMemento } = require("./vscode-shim.cjs");

// The newest installed copy of the extension, or null.
function findExtension(home = os.homedir()) {
  const root = path.join(home, ".vscode", "extensions");
  let names = [];
  try { names = fs.readdirSync(root).filter((n) => /^bruno-api-client\.bruno-\d/.test(n)); } catch { return null; }
  const version = (n) => n.replace(/^bruno-api-client\.bruno-/, "").split(/[.-]/).map((x) => Number(x) || 0);
  names.sort((a, b) => { const x = version(a), y = version(b); for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return y[i] - x[i]; return 0; });
  for (const n of names) if (fs.existsSync(path.join(root, n, "dist", "extension.js"))) return path.join(root, n);
  return null;
}

let started = null;

// Starts the extension once per process. stateDir holds everything it keeps
// (its globalState, its storage, temp files): nothing of the user's VS Code.
async function startEngine({ extensionDir, stateDir, log = () => {}, openExternal = null }) {
  if (started) return started;
  fs.mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  const tmp = path.join(stateDir, "tmp");
  fs.mkdirSync(tmp, { recursive: true, mode: 0o700 });
  process.env.TMPDIR = tmp; // os.tmpdir() reads it on every call

  const { vscode, registered, missing } = makeVscode({ log, openExternal });
  const load = Module._load;
  Module._load = function (request, ...rest) { return request === "vscode" ? vscode : load.call(this, request, ...rest); };

  const manifest = JSON.parse(fs.readFileSync(path.join(extensionDir, "package.json"), "utf8"));
  const extension = require(path.join(extensionDir, "dist", "extension.js"));
  const storage = path.join(stateDir, "globalStorage");
  fs.mkdirSync(storage, { recursive: true, mode: 0o700 });
  const context = {
    subscriptions: [],
    extensionUri: vscode.Uri.file(extensionDir), extensionPath: extensionDir,
    globalState: fileMemento(path.join(stateDir, "globalState.json")),
    workspaceState: fileMemento(path.join(stateDir, "workspaceState.json")),
    secrets: { get: async () => undefined, store: async () => {}, delete: async () => {}, onDidChange: () => ({ dispose() {} }) },
    globalStorageUri: vscode.Uri.file(storage), globalStoragePath: storage,
    storageUri: vscode.Uri.file(path.join(stateDir, "workspaceStorage")),
    logUri: vscode.Uri.file(path.join(stateDir, "logs")),
    extensionMode: 1,
    asAbsolutePath: (p) => path.join(extensionDir, p),
    environmentVariableCollection: { replace() {}, append() {}, prepend() {}, get() {}, forEach() {}, delete() {}, clear() {} },
    extension: { id: "bruno-api-client.bruno", packageJSON: manifest, extensionUri: vscode.Uri.file(extensionDir) },
  };
  extension.activate(context);

  const provider = registered.webviewViews.get("bruno.sidebarView");
  if (!provider) throw new Error("the extension registered no sidebar view");
  const receivers = [], pending = new Map(), listeners = new Set();
  const webview = {
    options: {}, html: "", cspSource: "vscode-webview:",
    asWebviewUri: (u) => u,
    onDidReceiveMessage(cb) { receivers.push(cb); return { dispose() {} }; },
    async postMessage(message) {
      const m = message == null ? message : JSON.parse(JSON.stringify(message)); // as VS Code serialises it
      if (m?.type === "response" && pending.has(m.requestId)) {
        const p = pending.get(m.requestId);
        pending.delete(m.requestId);
        if (m.error !== undefined) p.reject(new Error(String(m.error))); else p.resolve(m.result);
      } else if (m?.type === "event") {
        for (const fn of [...listeners]) { try { fn(m.channel, m.args ?? []); } catch (err) { log(`event listener failed: ${err?.message ?? err}`); } }
      }
      return true;
    },
  };
  const view = { webview, visible: true, title: "Collections", show() {}, onDidDispose: () => ({ dispose() {} }), onDidChangeVisibility: () => ({ dispose() {} }) };
  await provider.resolveWebviewView(view, { state: undefined }, { isCancellationRequested: false, onCancellationRequested: () => ({ dispose() {} }) });

  function invoke(channel, args = []) {
    const requestId = crypto.randomUUID();
    return new Promise((resolve, reject) => {
      pending.set(requestId, { resolve, reject });
      for (const cb of receivers) cb({ type: "invoke", channel, args, requestId });
    });
  }

  started = {
    version: manifest.version,
    invoke,
    onEvent(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    missing,
    registered,
  };
  return started;
}

module.exports = { findExtension, startEngine };
