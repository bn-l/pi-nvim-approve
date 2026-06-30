/**
 * E2E tests for pi-nvim-approve.
 *
 * Tests the full review loop using a mock nvim script that simulates
 * approve / reject / comment behavior via the PI_NVIM_APPROVE_MOCK_MODE
 * environment variable.
 *
 * Opt-in via: PI_NVIM_APPROVE_MOCK=1 npx vitest run src/e2e.test.ts
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdirSync, writeFileSync, rmSync, chmodSync, mkdtempSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { reviewInNvim } from "./nvim.js";

const MOCK_ENABLED = process.env.PI_NVIM_APPROVE_MOCK === "1";

function createMockNvim(dir: string): string {
  const lines = [
    "#!/usr/bin/env bash",
    "set -euo pipefail",
    'MODE="${PI_NVIM_APPROVE_MOCK_MODE:-approve}"',
    'TOKEN="${PI_NVIM_APPROVE_TOKEN:-mock}"',
    '# find runtime dir from -u flag',
    'RUNTIME_DIR=""',
    'for ((i=1; i<=$#; i++)); do',
    '  if [[ "${!i}" == "-u" ]]; then',
    "    j=$((i+1))",
    '    RUNTIME_DIR=$(dirname "${!j}")',
    "    break",
    "  fi",
    "done",
    'if [[ -z "$RUNTIME_DIR" ]]; then echo "mock-nvim: no runtime dir" >&2; exit 1; fi',
    'RESULT_FILE="${RUNTIME_DIR}/result.json"',
    'COMMENTS_FILE="${RUNTIME_DIR}/comments.md"',
    'PROPOSED_FILE=$(ls "$RUNTIME_DIR"/proposed-* 2>/dev/null | head -1)',
    'case "$MODE" in',
    "  approve)",
    '    printf \'{"token":"%s","action":"approve","commentText":""}\' "$TOKEN" > "$RESULT_FILE"',
    "    exit 0 ;;",
    "  approve-edited)",
    '    if [[ -n "$PROPOSED_FILE" && -f "$PROPOSED_FILE" ]]; then',
    '      printf "// edited by reviewer" >> "$PROPOSED_FILE"',
    "    fi",
    '    printf \'{"token":"%s","action":"approve","commentText":""}\' "$TOKEN" > "$RESULT_FILE"',
    "    exit 0 ;;",
    "  reject)",
    "    exit 1 ;;",
    "  comment)",
    '    printf "Use async/await" > "$COMMENTS_FILE"',
    '    printf \'{"token":"%s","action":"comment","commentText":"Use async/await"}\' "$TOKEN" > "$RESULT_FILE"',
    "    exit 0 ;;",
    "  *)",
    '    echo "Unknown mode: $MODE" >&2; exit 1 ;;',
    "esac",
  ];
  const script = lines.join("\n") + "\n";
  const path = join(dir, "nvim");
  writeFileSync(path, script, "utf8");
  chmodSync(path, 0o755);
  return path;
}

const describeE2E = MOCK_ENABLED ? describe : describe.skip;

describeE2E("pi-nvim-approve e2e (mock nvim)", () => {
  let mockDir: string;
  let mockNvimPath: string;

  beforeAll(() => {
    mockDir = mkdtempSync(join(tmpdir(), "pi-nvim-approve-e2e-"));
    mockNvimPath = createMockNvim(mockDir);
    process.env.PATH = `${mockDir}:${process.env.PATH}`;
  });

  afterAll(() => {
    rmSync(mockDir, { recursive: true, force: true });
  });

  // ── approve ──────────────────────────────────────────

  it("approve: returns result with action=approve, content unchanged", () => {
    process.env.PI_NVIM_APPROVE_MOCK_MODE = "approve";

    const { result, proposedModified, acceptedContent } = reviewInNvim(
      { autoApprove: false, editor: mockNvimPath },
      mockDir,
      "line1\nline2\n",
      "line1\nline2-modified\n",
      "test.ts",
    );

    expect(result).not.toBeNull();
    expect(result!.action).toBe("approve");
    expect(proposedModified).toBe(false);
    expect(acceptedContent).toBe("line1\nline2-modified\n");
  });

  // ── approve-edited ───────────────────────────────────

  it("approve-edited: captures user edits to proposed content", () => {
    process.env.PI_NVIM_APPROVE_MOCK_MODE = "approve-edited";

    const { result, proposedModified, acceptedContent } = reviewInNvim(
      { autoApprove: false, editor: mockNvimPath },
      mockDir,
      "original content\n",
      "proposed content\n",
      "test.ts",
    );

    expect(result).not.toBeNull();
    expect(result!.action).toBe("approve");
    expect(proposedModified).toBe(true);
    expect(acceptedContent).toContain("// edited by reviewer");
  });

  // ── reject ────────────────────────────────────────────

  it("reject: returns null result on nvim exit 1", () => {
    process.env.PI_NVIM_APPROVE_MOCK_MODE = "reject";

    const { result } = reviewInNvim(
      { autoApprove: false, editor: mockNvimPath },
      mockDir,
      "original\n",
      "proposed\n",
      "test.ts",
    );

    expect(result).toBeNull();
  });

  // ── comment / rethink ─────────────────────────────────

  it("comment: returns comment action with feedback text", () => {
    process.env.PI_NVIM_APPROVE_MOCK_MODE = "comment";

    const { result, proposedModified } = reviewInNvim(
      { autoApprove: false, editor: mockNvimPath },
      mockDir,
      "original\n",
      "proposed\n",
      "test.ts",
    );

    expect(result).not.toBeNull();
    expect(result!.action).toBe("comment");
    expect(result!.commentText).toBe("Use async/await");
    expect(proposedModified).toBe(false);
  });

  // ── approve with comments (rethink) ─────────────────

  it("comment: user writes comments but doesn't edit proposed (pure rethink)", () => {
    process.env.PI_NVIM_APPROVE_MOCK_MODE = "comment";

    const { result, proposedModified, acceptedContent } = reviewInNvim(
      { autoApprove: false, editor: mockNvimPath },
      mockDir,
      "original content\n",
      "proposed content\n",
      "test.ts",
    );

    expect(result).not.toBeNull();
    expect(result!.action).toBe("comment");
    expect(result!.commentText).toBe("Use async/await");
    // Proposed file NOT edited, so acceptedContent should match original proposed
    expect(proposedModified).toBe(false);
    expect(acceptedContent).toBe("proposed content\n");
  });

  // ── new file ──────────────────────────────────────────

  it("new file: handles empty original content", () => {
    process.env.PI_NVIM_APPROVE_MOCK_MODE = "approve";

    const { result, acceptedContent } = reviewInNvim(
      { autoApprove: false, editor: mockNvimPath },
      mockDir,
      "",
      "new file content\n",
      "newfile.ts",
    );

    expect(result).not.toBeNull();
    expect(result!.action).toBe("approve");
    expect(acceptedContent).toBe("new file content\n");
  });

  // ── temp cleanup ──────────────────────────────────────

  it("temp cleanup: verifies no temp files leak after review", () => {
    process.env.PI_NVIM_APPROVE_MOCK_MODE = "approve";

    const before = new Set(
      readdirSync(tmpdir()).filter((f: string) => f.startsWith("pi-approve-")),
    );

    reviewInNvim(
      { autoApprove: false, editor: mockNvimPath },
      mockDir,
      "orig",
      "prop",
      "test.ts",
    );

    const after = readdirSync(tmpdir()).filter((f: string) =>
      f.startsWith("pi-approve-"),
    );
    const leaked = after.filter((f: string) => !before.has(f));

    expect(leaked).toEqual([]);
  });
});
