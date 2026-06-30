import { existsSync, readFileSync, mkdirSync, renameSync } from "node:fs";
import { dirname, join } from "node:path";
import { homedir } from "node:os";
import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import type { Config } from "./types.js";

function getAgentDir(): string {
  return process.env.PI_CODING_AGENT_DIR || join(homedir(), ".pi", "agent");
}

export function getConfigPath(): string {
  return join(getAgentDir(), "nvim-approve.json");
}

const CONFIG_PATH = getConfigPath();

const DEFAULT_CONFIG: Config = {
  autoApprove: false,
  // Default to nvim — other editors won't work with the Lua runtime
  editor: "nvim",
};

/** Warn if the configured editor is clearly not Neovim-compatible. */
function validateEditor(editor: string): string {
  const lower = editor.toLowerCase();
  // Strip env-var prefixes for checking
  const cmd = lower.replace(/^[a-z_][a-z0-9_]*=.*?\s+/, "").trim();
  if (cmd === "vim" || cmd === "nvim" || cmd.endsWith("/nvim") || cmd.endsWith("/vim")) {
    // Fine — vim may lack Lua API but will get the fallback path
  } else {
    console.error(
      `[nvim-approve] Editor "${editor}" may not support Neovim Lua. ` +
      `The diff runtime requires Neovim. Set editor to "nvim" in /nvim-approve settings.`,
    );
  }
  return editor;
}

export function loadConfig(): Config {
  try {
    if (!existsSync(CONFIG_PATH)) return { ...DEFAULT_CONFIG };
    const raw = readFileSync(CONFIG_PATH, "utf8");
    const parsed = JSON.parse(raw);
    const editor =
      typeof parsed.editor === "string" && parsed.editor.trim()
        ? validateEditor(parsed.editor)
        : DEFAULT_CONFIG.editor;
    return {
      autoApprove:
        typeof parsed.autoApprove === "boolean"
          ? parsed.autoApprove
          : typeof parsed.requireApproval === "boolean"
            ? !parsed.requireApproval
            : typeof parsed.enabled === "boolean"
              ? !parsed.enabled
              : DEFAULT_CONFIG.autoApprove,
      editor,
    };
  } catch (err) {
    console.error("[nvim-approve] Failed to load config, using defaults:", err);
    return { ...DEFAULT_CONFIG };
  }
}

export async function saveConfig(config: Config): Promise<void> {
  const dir = dirname(CONFIG_PATH);
  mkdirSync(dir, { recursive: true });
  const data = JSON.stringify(config, null, 2) + "\n";
  // Atomic write with unique temp path to avoid concurrent-save races
  const tmpPath = `${CONFIG_PATH}.${randomUUID()}.tmp`;
  await writeFile(tmpPath, data, "utf8");
  renameSync(tmpPath, CONFIG_PATH);
}
