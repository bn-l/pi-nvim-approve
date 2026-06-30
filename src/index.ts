import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { loadConfig } from "./config.js";
import { reviewInNvim } from "./nvim.js";
import { registerSettingsCommand } from "./settings.js";
import { compactReplacement, computeProposed } from "./tools.js";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

/**
 * Normalize a path from a tool call to match Pi's conventions.
 * Strips the leading @ that Pi's edit tool prepends to relative paths,
 * and resolves against cwd.
 */
function normalizePath(rawPath: string, cwd: string): string {
  // Strip @ prefix — Pi prepends this for relative paths
  const clean = rawPath.startsWith("@") ? rawPath.slice(1) : rawPath;
  // Resolve relative to cwd, preserve absolute paths
  return resolve(cwd, clean);
}

async function readText(path: string): Promise<string> {
  try {
    return readFileSync(path, "utf8");
  } catch (err: any) {
    // ENOENT = new file — return empty, let diff show it
    if (err?.code === "ENOENT") {
      console.error(`[nvim-approve] New file: ${path}`);
      return "";
    }
    console.error(`[nvim-approve] Failed to read ${path}:`, err);
    throw err;
  }
}

export default function (pi: ExtensionAPI) {
  // Skip in sub-agent children
  if (process.env.PI_SUBAGENT_CHILD === "1") return;

  // ── Slash command ──────────────────────────────────────
  registerSettingsCommand(pi);

  // ── Tool call interception ─────────────────────────────
  pi.on("tool_call", async (event, ctx: ExtensionContext) => {
    // Re-read config on every tool call so settings changes take effect
    const currentConfig = loadConfig();
    if (currentConfig.autoApprove) return undefined;
    if (event.toolName !== "edit" && event.toolName !== "write") return undefined;

    const input = event.input as Record<string, unknown>;
    if (typeof input.path !== "string") return undefined;

    const displayPath = normalizePath(input.path, ctx.cwd);

    // Skip review in non-interactive modes
    if (!ctx.hasUI) return undefined;

    const original = await readText(displayPath);

    // Compute proposed content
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

    // Skip review if no actual changes
    if (original === proposed) {
      return undefined;
    }

    // ── Open nvim for review ───────────────────────────
    const { result, acceptedContent, proposedModified } = reviewInNvim(
      currentConfig,
      ctx.cwd,
      original,
      proposed,
      displayPath,
    );

    // ── Interpret result ──────────────────────────────

    // Explicit cancel (cq! → non-zero exit, no result file)
    if (result === null) {
      console.error(`[nvim-approve] Cancelled: ${displayPath}`);
      ctx.abort();
      return { block: true, reason: "nvim-approve: cancelled" };
    }

    // Reject
    if (result.action === "reject") {
      console.error(`[nvim-approve] Rejected: ${displayPath}`);
      return {
        block: true,
        reason: `nvim-approve: change rejected for ${displayPath}`,
      };
    }

    // Rethink (comment): agent gets feedback, should retry
    if (result.action === "comment") {
      console.error(`[nvim-approve] Rethink requested for ${displayPath}: ${result.commentText.slice(0, 80)}`);
      return {
        block: true,
        reason:
          `nvim-approve: rethink requested for ${displayPath}\n\n` +
          result.commentText,
      };
    }

    // Approve
    if (result.action === "approve") {
      console.error(`[nvim-approve] Approved: ${displayPath}${proposedModified ? " (user-edited)" : ""}`);
      if (event.toolName === "write") {
        input.content = acceptedContent;
      } else if (acceptedContent !== proposed) {
        // Reviewer modified the proposed content — replace tool edits
        // with compacted diff of accepted vs original.
        // But if they reverted to original, kill the edit entirely.
        if (acceptedContent === original) {
          return { block: true, reason: `nvim-approve: change reverted — no edits to apply for ${displayPath}` };
        }
        try {
          const replacement = compactReplacement(original, acceptedContent);
          if (replacement.length > 0) {
            input.edits = replacement;
          } else {
            // compactReplacement failed — use full file replacement
            console.error(`[nvim-approve] Compact failed — using full replacement for ${displayPath}`);
            input.edits = [{ oldText: original, newText: acceptedContent }];
          }
        } catch {
          // If compaction throws, use full file replacement
          console.error(`[nvim-approve] Compact threw — using full replacement for ${displayPath}`);
          input.edits = [{ oldText: original, newText: acceptedContent }];
        }
      }

      return undefined; // Let tool proceed
    }

    return undefined;
  });
}
