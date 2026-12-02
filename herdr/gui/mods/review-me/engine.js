// The review-me binary, run as the engine: one request per run, one line of
// JSON back. Everything this mod knows about the repository comes through
// here; the binary applies the same rules as in the terminal pane (see the
// plugin's SECURITY.md, "The desktop app's mod").
import { exec, home, appHome, readTextFile } from "herdr";

// Where the binary and the plugin's config folder are. install.sh writes
// config.json beside this file; without it the defaults below are used.
export async function settingsOf() {
  const defaults = {
    engine: `${home()}/Workspace/dev-tools/herdr/plugins/review-me/bin/review-me`,
    config_dir: `${home()}/.config/herdr/plugins/config/bbotiroff.herdr-review-me`,
  };
  try {
    const text = await readTextFile(`${appHome()}/mods/review-me/config.json`);
    if (!text) return defaults;
    const saved = JSON.parse(text);
    return {
      engine: typeof saved.engine === "string" && saved.engine.startsWith("/") ? saved.engine : defaults.engine,
      config_dir: typeof saved.config_dir === "string" && saved.config_dir.startsWith("/") ? saved.config_dir : defaults.config_dir,
    };
  } catch {
    return defaults;
  }
}

// An error the engine answered with. kind is what the mod handles: not_a_repo,
// too_large, no_turn, busy, no_base, exit, nothing_staged, no_suggestion,
// bad_request; "" for anything else.
export class EngineError extends Error {
  constructor(answer) {
    super(answer.error || "the engine failed");
    this.kind = answer.kind ?? "";
    this.code = answer.code ?? 0;
    this.stderr = answer.stderr ?? "";
    // For a commit git or your hooks refused: the text that hands what they
    // printed to the agent, if you send it.
    this.fix = answer.fix ?? "";
  }
}

// How long each request may take. A commit runs your hooks; a suggestion
// waits up to three minutes for the program.
const LIMITS = { commit: 330000, suggest: 200000, "start-turn": 60000, changes: 60000, diff: 60000 };

export class Engine {
  constructor(settings, repo) {
    this.binary = settings.engine;
    this.configDir = settings.config_dir;
    this.dataRoot = `${settings.config_dir}/data`;
    this.repo = repo;
    this.pending = 0; // requests not answered yet
  }

  // Answers a request about this engine's repository, or another folder.
  async ask(request, params = {}, folder = this.repo) {
    this.pending++;
    try { return await this.answer(request, params, folder); } finally { this.pending--; }
  }

  async answer(request, params, folder) {
    let result;
    try {
      result = await exec(this.binary, ["engine", request, folder, this.configDir, JSON.stringify(params)], { timeout: LIMITS[request] ?? 30000 });
    } catch (e) {
      throw new EngineError({ error: `could not run ${this.binary}: ${e?.message ?? e}`, kind: "no_engine" });
    }
    const line = result.stdout.trim().split("\n").pop() ?? "";
    let answer;
    try { answer = JSON.parse(line); } catch {
      throw new EngineError({ error: (result.stderr || result.stdout || `review-me exited with ${result.code}`).trim(), kind: "no_engine" });
    }
    if (!answer.ok) throw new EngineError(answer);
    return answer.result ?? null;
  }

  // The file a running commit writes what git and the hooks print to.
  commitLog(token) { return `${this.dataRoot}/gui/commit-${token}.log`; }
}
