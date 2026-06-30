import { existsSync, readFileSync, mkdirSync, renameSync } from "node:fs";
import { dirname } from "node:path";
import { homedir } from "node:os";
import { writeFile } from "node:fs/promises";
import type { Config } from "./types.js";

const CONFIG_PATH = `${homedir()}/.pi/agent/nvim-approve.json`;

const DEFAULT_CONFIG: Config = {
  autoApprove: false,
  editor: process.env.VISUAL || process.env.EDITOR || "nvim",
};

export function getConfigPath(): string {
  return CONFIG_PATH;
}

export function loadConfig(): Config {
  try {
    if (!existsSync(CONFIG_PATH)) return { ...DEFAULT_CONFIG };
    const raw = readFileSync(CONFIG_PATH, "utf8");
    const parsed = JSON.parse(raw);
    return {
      autoApprove:
        typeof parsed.autoApprove === "boolean"
          ? parsed.autoApprove
          : typeof parsed.requireApproval === "boolean"
            ? !parsed.requireApproval
            : typeof parsed.enabled === "boolean"
              ? !parsed.enabled
              : DEFAULT_CONFIG.autoApprove,
      editor:
        typeof parsed.editor === "string" && parsed.editor.trim()
          ? parsed.editor
          : DEFAULT_CONFIG.editor,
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
  // Atomic-ish: write to temp then rename (best-effort on the same fs)
  const tmpPath = `${CONFIG_PATH}.tmp`;
  await writeFile(tmpPath, data, "utf8");
  renameSync(tmpPath, CONFIG_PATH);
}
