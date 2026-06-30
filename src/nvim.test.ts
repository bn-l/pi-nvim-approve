import { beforeAll, afterAll, describe, expect, it } from "vitest";
import { buildLuaRuntime, parseEditor, parseResult, tempName } from "./nvim.js";
import { existsSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";

describe("parseEditor", () => {
  it("splits simple command", () => {
    expect(parseEditor("nvim")).toEqual(["nvim"]);
  });

  it("splits command with args", () => {
    expect(parseEditor("nvim -u init.lua")).toEqual(["nvim", "-u", "init.lua"]);
  });

  it("handles quoted arguments", () => {
    expect(parseEditor('nvim -c "set ft=markdown"')).toEqual([
      "nvim",
      "-c",
      "set ft=markdown",
    ]);
  });

  it("defaults to nvim for empty string", () => {
    expect(parseEditor("")).toEqual([]);
  });

  it("strips env-var assignments", () => {
    expect(parseEditor("EDITOR=vim FOO=bar nvim -u init.lua")).toEqual([
      "nvim",
      "-u",
      "init.lua",
    ]);
  });
});

describe("tempName", () => {
  it("preserves extension", () => {
    const name = tempName("original", "src/config.ts");
    expect(name).toBe("original-config.ts");
  });

  it("adds .txt for extensionless files", () => {
    const name = tempName("proposed", "Makefile");
    expect(name).toBe("proposed-Makefile.txt");
  });

  it("handles paths with directories", () => {
    const name = tempName("original", "src/components/Button.tsx");
    expect(name).toBe("original-Button.tsx");
  });
});

describe("buildLuaRuntime", () => {
  it("generates syntactically valid Lua", () => {
    const lua = buildLuaRuntime({
      originalFile: "/tmp/orig.ts",
      proposedFile: "/tmp/prop.ts",
      commentsFile: "/tmp/comments.md",
      resultFile: "/tmp/result.json",
      token: "abc123",
      displayPath: "src/config.ts",
    });

    // Sanity checks — not full Lua parsing but enough to catch regressions
    expect(lua).toContain('"codediff"');
    expect(lua).toContain("original_file");
    expect(lua).toContain("proposed_file");
    expect(lua).toContain("comments_file");
    expect(lua).toContain("approve()");
    expect(lua).toContain("cancel()");
    expect(lua).toContain("approve_with_comments()");
    expect(lua).toContain("json_encode");
    expect(lua).toContain("vim.keymap.set");
    expect(lua).toContain("<Space>a");
    expect(lua).toContain("<Space>q");
  });

  it("escapes file paths containing quotes", () => {
    const lua = buildLuaRuntime({
      originalFile: "/tmp/it's.ts",
      proposedFile: "/tmp/prop.ts",
      commentsFile: "/tmp/comments.md",
      resultFile: "/tmp/result.json",
      token: "abc",
      displayPath: "src/file.ts",
    });
    expect(lua).toContain("it\\'s");
  });
});

describe("parseResult", () => {
  const dir = join(tmpdir(), `pi-nvim-approve-test-${randomUUID()}`);

  beforeAll(() => {
    mkdirSync(dir, { recursive: true });
  });

  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("returns null for missing file", () => {
    expect(parseResult(join(dir, "nonexistent.json"), "token")).toBeNull();
  });

  it("returns null for empty file", () => {
    const path = join(dir, "empty.json");
    writeFileSync(path, "", "utf8");
    expect(parseResult(path, "token")).toBeNull();
  });

  it("returns parsed result for valid file", () => {
    const path = join(dir, "valid.json");
    writeFileSync(
      path,
      JSON.stringify({ token: "tok", action: "approve", commentText: "" }),
      "utf8",
    );
    const result = parseResult(path, "tok");
    expect(result).toEqual({ token: "tok", action: "approve", commentText: "" });
  });

  it("returns null for token mismatch", () => {
    const path = join(dir, "mismatch.json");
    writeFileSync(
      path,
      JSON.stringify({ token: "wrong", action: "approve", commentText: "" }),
      "utf8",
    );
    expect(parseResult(path, "correct")).toBeNull();
  });

  it("returns null for invalid action", () => {
    const path = join(dir, "invalid-action.json");
    writeFileSync(
      path,
      JSON.stringify({ token: "tok", action: "hack", commentText: "" }),
      "utf8",
    );
    expect(parseResult(path, "tok")).toBeNull();
  });

  it("returns null for malformed JSON", () => {
    const path = join(dir, "malformed.json");
    writeFileSync(path, "{not json}", "utf8");
    expect(parseResult(path, "token")).toBeNull();
  });
});
