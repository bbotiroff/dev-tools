// Secrets (tokens, passwords) are kept in the macOS login keychain, not in
// the mod's own files. On other systems they are kept in memory only, for as
// long as the app runs.
import { exec, window } from "herdr";

const memory = new Map();
const mac = () => (window()?.platform ?? "macos") === "macos";

export async function getSecret(service, account) {
  if (!mac()) return memory.get(`${service}\u0000${account}`) ?? null;
  try {
    const r = await exec("security", ["find-generic-password", "-s", service, "-a", account, "-w"], { timeout: 10000 });
    return r.code === 0 ? r.stdout.replace(/\n$/, "") : null;
  } catch { return null; }
}

// The value is an argument of `security` for the moment it runs: visible in
// the process list to your own user, as when you type it in a terminal.
export async function setSecret(service, account, value) {
  if (!mac()) { memory.set(`${service}\u0000${account}`, value); return; }
  if (!value) { await deleteSecret(service, account); return; }
  const r = await exec("security", ["add-generic-password", "-U", "-s", service, "-a", account, "-w", value], { timeout: 10000 });
  if (r.code !== 0) throw new Error(`could not save to the keychain: ${r.stderr.trim()}`);
}

export async function deleteSecret(service, account) {
  if (!mac()) { memory.delete(`${service}\u0000${account}`); return; }
  try { await exec("security", ["delete-generic-password", "-s", service, "-a", account], { timeout: 10000 }); } catch { /* not there */ }
}
