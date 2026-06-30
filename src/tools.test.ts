import { describe, expect, it } from "vitest";
import { applyEdits, compactReplacement, computeProposed } from "./tools.js";

describe("applyEdits", () => {
  it("replaces a single unique oldText", () => {
    const result = applyEdits("hello world", [
      { oldText: "hello", newText: "hi" },
    ]);
    expect(result).toBe("hi world");
  });

  it("applies multiple non-overlapping edits", () => {
    const result = applyEdits("one two three", [
      { oldText: "one", newText: "1" },
      { oldText: "three", newText: "3" },
    ]);
    expect(result).toBe("1 two 3");
  });

  it("throws when oldText is empty", () => {
    expect(() =>
      applyEdits("content", [{ oldText: "", newText: "x" }]),
    ).toThrow("oldText must not be empty");
  });

  it("throws when oldText not found", () => {
    expect(() =>
      applyEdits("content", [{ oldText: "missing", newText: "x" }]),
    ).toThrow("oldText not found");
  });

  it("throws when oldText is not unique", () => {
    expect(() =>
      applyEdits("same same", [{ oldText: "same", newText: "changed" }]),
    ).toThrow("oldText is not unique");
  });

  it("handles newline characters in edits", () => {
    const result = applyEdits("line1\nline2\nline3", [
      { oldText: "line2", newText: "line2-modified" },
    ]);
    expect(result).toBe("line1\nline2-modified\nline3");
  });
});

describe("compactReplacement", () => {
  it("returns empty array when no changes", () => {
    expect(compactReplacement("same", "same")).toEqual([]);
  });

  it("compacts a small diff to the smallest unique span", () => {
    const original = "import a\nimport b\nimport c\n";
    const accepted = "import a\nimport b\nimport d\n";
    const edits = compactReplacement(original, accepted);
    expect(edits).toHaveLength(1);
    expect(edits[0].oldText).toBe("import c\n");
    expect(edits[0].newText).toBe("import d\n");
  });

  it("falls back to full replacement when change is not unique", () => {
    const original = "dup\ndup\n";
    const accepted = "dup\nDUP\n";
    const edits = compactReplacement(original, accepted);
    expect(edits).toHaveLength(1);
    expect(edits[0].oldText).toBe(original);
    expect(edits[0].newText).toBe(accepted);
  });

  it("handles single-line additions", () => {
    const original = "hello\n";
    const accepted = "hello\nworld\n";
    const edits = compactReplacement(original, accepted);
    expect(edits).toHaveLength(1);
    expect(edits[0].newText).toContain("world");
  });
});

describe("computeProposed", () => {
  it("returns content for write tool", () => {
    const result = computeProposed("write", { content: "new content" }, "");
    expect(result).toBe("new content");
  });

  it("throws if write content is not a string", () => {
    expect(() =>
      computeProposed("write", { content: 123 }, ""),
    ).toThrow("write tool content must be a string");
  });

  it("applies edits array for edit tool", () => {
    const result = computeProposed(
      "edit",
      { edits: [{ oldText: "old", newText: "new" }] },
      "old text",
    );
    expect(result).toBe("new text");
  });

  it("throws if edit has no edits array", () => {
    expect(() => computeProposed("edit", {}, "original")).toThrow(
      "edit tool input has no edits array",
    );
  });

  it("throws for unsupported tool name", () => {
    expect(() => computeProposed("unknown", {}, "")).toThrow(
      "Unsupported tool: unknown",
    );
  });
});
