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
  editor: "nvim",
};

/** Parse the first non-env-assignment token from an editor command. */
function parseEditorCommand(editor: string): string {
  const parts = editor
    .match(/(?:[^\s"'=]+(?:=[^\s"']+)?|"[^"]*"|'[^']*')+/g)
    ?.map((p) => p.replace(/^['"]|['"]$/g, "")) ?? [];
  const cmdParts = parts.filter((p) => !/^[A-Za-z_][A-Za-z0-9_]*=/.test(p));
  return cmdParts[0] ?? "";
}

/** Warn if the editor command is not Neovim-compatible. */
function validateEditor(editor: string): string {
  const cmd = parseEditorCommand(editor);
  const basename = cmd.split("/").pop() ?? cmd;
  const lower = basename.toLowerCase();

  if (lower === "vim") {
    console.error(
      `[nvim-approve] Editor "${editor}" uses Vim, which cannot run ` +
      `the Neovim Lua diff runtime. Set editor to "nvim" in settings.`,
    );
  } else if (lower !== "nvim") {
    console.error(
      `[nvim-approve] Editor "${editor}" may not support Neovim Lua. ` +
      `Set editor to "nvim" in /nvim-approve settings.`,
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
  const tmpPath = `${CONFIG_PATH}.${randomUUID()}.tmp`;
  await writeFile(tmpPath, data, "utf8");
  renameSync(tmpPath, CONFIG_PATH);
}
