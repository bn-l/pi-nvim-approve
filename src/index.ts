import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { loadConfig } from "./config.js";
import { reviewInNvim } from "./nvim.js";
import { registerSettingsCommand } from "./settings.js";
import { compactReplacement, computeProposed } from "./tools.js";
import type { Edit } from "./types.js";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

/** Strip leading @ from paths (Pi's edit tool sometimes prepends this). */
function cleanPath(path: string): string {
  return path.startsWith("@") ? path.slice(1) : path;
}

async function readText(path: string): Promise<string> {
  try {
    return readFileSync(path, "utf8");
  } catch (err: any) {
    // ENOENT = new file — return empty, let diff show it
    if (err?.code === "ENOENT") return "";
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

    const displayPath = cleanPath(input.path);
    const absPath = resolve(ctx.cwd, displayPath);

    // Skip review in non-interactive modes
    if (!ctx.hasUI) return undefined;

    const original = await readText(absPath);

    // Compute proposed content
    let proposed: string;
    try {
      proposed = computeProposed(event.toolName, input, original);
    } catch (error) {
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
    const { result, acceptedContent } = reviewInNvim(
      currentConfig,
      ctx.cwd,
      original,
      proposed,
      displayPath,
    );

    // ── Interpret result ──────────────────────────────

    // Explicit cancel (cq! → non-zero exit, no result file)
    if (result === null) {
      ctx.abort();
      return { block: true, reason: "nvim-approve: cancelled" };
    }

    // Reject
    if (result.action === "reject") {
      return {
        block: true,
        reason: `nvim-approve: change rejected for ${displayPath}`,
      };
    }

    // Rethink (comment): agent gets feedback, should retry
    if (result.action === "comment") {
      return {
        block: true,
        reason:
          `nvim-approve: rethink requested for ${displayPath}\n\n` +
          result.commentText,
      };
    }

    // Approve
    if (result.action === "approve") {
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
            input.edits = [{ oldText: original, newText: acceptedContent }];
          }
        } catch {
          // If compaction throws, use full file replacement
          input.edits = [{ oldText: original, newText: acceptedContent }];
        }
      }

      return undefined; // Let tool proceed
    }

    return undefined;
  });
}
