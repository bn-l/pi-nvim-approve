import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { loadConfig } from "./config.js";
import { reviewInNvim } from "./nvim.js";
import { registerSettingsCommand } from "./settings.js";
import {
  buildHashlineReplacementPatch,
  compactReplacement,
  computeProposed,
  extractHashlineMoveDestination,
  extractHashlinePath,
  normalizeToLF,
  stripBom,
} from "./tools.js";
import { readFileSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { homedir } from "node:os";

/**
 * Normalize a tool-call path to match Pi's resolution conventions:
 * - Strips leading @ prefix (Pi's relative-path marker)
 * - Expands ~/ to $HOME
 * - Handles file:// URIs (with proper URL decoding)
 * - Resolves relative paths against cwd
 */
function normalizePath(rawPath: string, cwd: string): string {
  let clean = rawPath.startsWith("@") ? rawPath.slice(1) : rawPath;

  // file:// URIs — use proper URL-to-path conversion
  if (clean.startsWith("file://")) {
    try {
      clean = fileURLToPath(clean);
    } catch {
      clean = clean.slice("file://".length);
    }
  }

  // Tilde expansion
  if (clean.startsWith("~/") || clean === "~") {
    clean = clean === "~" ? homedir() : resolve(homedir(), clean.slice(2));
  }

  return isAbsolute(clean) ? clean : resolve(cwd, clean);
}

async function readText(path: string): Promise<string> {
  try {
    return readFileSync(path, "utf8");
  } catch (err: any) {
    if (err?.code === "ENOENT") {
      console.error(`[nvim-approve] New file: ${path}`);
      return "";
    }
    console.error(`[nvim-approve] Failed to read ${path}:`, err);
    throw err;
  }
}

function toolSourcePath(toolName: string, input: Record<string, unknown>): string | undefined {
  if (typeof input.path === "string") return input.path;
  if (toolName === "edit" && typeof input.input === "string") {
    return extractHashlinePath(input.input);
  }
  return undefined;
}

function reviewDisplayPath(
  toolName: string,
  input: Record<string, unknown>,
  fallbackPath: string,
  cwd: string,
): string {
  if (toolName !== "edit" || typeof input.input !== "string") return fallbackPath;

  const destination = extractHashlineMoveDestination(input.input);
  return destination ? normalizePath(destination, cwd) : fallbackPath;
}

function isRawHashlinePreview(
  input: Record<string, unknown>,
  proposed: string,
): boolean {
  return (
    typeof input.input === "string" &&
    proposed === stripBom(normalizeToLF(input.input))
  );
}

export default function (pi: ExtensionAPI) {
  if (process.env.PI_SUBAGENT_CHILD === "1") return;

  registerSettingsCommand(pi);

  pi.on("tool_call", async (event, ctx: ExtensionContext) => {
    const currentConfig = loadConfig();
    if (currentConfig.autoApprove) return undefined;
    if (event.toolName !== "edit" && event.toolName !== "write") return undefined;

    const input = event.input as Record<string, unknown>;

    // Only take over the terminal in TUI mode
    if (ctx.mode !== "tui") return undefined;

    let sourcePath: string;
    try {
      const rawPath = toolSourcePath(event.toolName, input);
      if (!rawPath) return undefined;
      sourcePath = normalizePath(rawPath, ctx.cwd);
    } catch (error) {
      console.error("[nvim-approve] Failed to parse tool path:", error);
      return {
        block: true,
        reason: `nvim-approve: failed to parse tool path (${error instanceof Error ? error.message : String(error)})`,
      };
    }

    const displayPath = reviewDisplayPath(event.toolName, input, sourcePath, ctx.cwd);
    const original = await readText(sourcePath);

    let proposed: string;
    try {
      proposed = computeProposed(event.toolName, input, original);
    } catch (error) {
      console.error(`[nvim-approve] Preview failed for ${displayPath}:`, error);
      return {
        block: true,
        reason: `nvim-approve: preview failed (${error instanceof Error ? error.message : String(error)})`,
      };
    }

    if (original === proposed) return undefined;

    // NOTE: TUI is not stopped before nvim — the SDK doesn't expose tui.stop().
    // This is a known limitation; terminal takeover may cause visual artifacts.
    const { result, acceptedContent, proposedModified } = reviewInNvim(
      currentConfig,
      ctx.cwd,
      original,
      proposed,
      displayPath,
    );

    if (result === null) {
      console.error(`[nvim-approve] Cancelled: ${displayPath}`);
      ctx.abort();
      return { block: true, reason: "nvim-approve: cancelled" };
    }

    if (result.action === "reject") {
      console.error(`[nvim-approve] Rejected: ${displayPath}`);
      ctx.abort();
      return {
        block: true,
        reason: `nvim-approve: change rejected for ${displayPath}`,
      };
    }

    if (result.action === "comment") {
      console.error(
        `[nvim-approve] Rethink requested for ${displayPath}: ${result.commentText.slice(0, 80)}`,
      );
      return {
        block: true,
        reason:
          `nvim-approve: rethink requested for ${displayPath}\n\n` +
          result.commentText,
      };
    }

    if (result.action === "approve") {
      console.error(
        `[nvim-approve] Approved: ${displayPath}${proposedModified ? " (user-edited)" : ""}`,
      );

      if (event.toolName === "write") {
        input.content = acceptedContent;
      } else if (acceptedContent !== proposed) {
        if (acceptedContent === original) {
          return {
            block: true,
            reason: `nvim-approve: change reverted — no edits to apply for ${displayPath}`,
          };
        }
        if (typeof input.input === "string") {
          input.input = isRawHashlinePreview(input, proposed)
            ? acceptedContent
            : buildHashlineReplacementPatch(input.input, original, acceptedContent);
          return undefined;
        }
        try {
          const replacement = compactReplacement(original, acceptedContent);
          if (replacement.length > 0) {
            input.edits = replacement;
          } else {
            console.error(
              `[nvim-approve] Compact failed — using full replacement for ${displayPath}`,
            );
            input.edits = [{ oldText: original, newText: acceptedContent }];
          }
        } catch {
          console.error(
            `[nvim-approve] Compact threw — using full replacement for ${displayPath}`,
          );
          input.edits = [{ oldText: original, newText: acceptedContent }];
        }
      }

      return undefined;
    }

    return undefined;
  });
}
