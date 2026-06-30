import { describe, it, expect } from "vitest";
import { applyEdits, compactReplacement, computeProposed, normalizeForFuzzyMatch, normalizeToLF, stripBom } from "./tools.js";

describe("applyEdits", () => {
  it("replaces a single unique oldText", () => {
    const result = applyEdits("hello world", [
      { oldText: "hello", newText: "goodbye" },
    ]);
    expect(result).toBe("goodbye world");
  });

  it("applies multiple non-overlapping edits", () => {
    const result = applyEdits("a\nb\nc\n", [
      { oldText: "a", newText: "A" },
      { oldText: "c", newText: "C" },
    ]);
    expect(result).toBe("A\nb\nC\n");
  });

  it("throws when edits overlap", () => {
    expect(() =>
      applyEdits("abcdef", [
        { oldText: "abc", newText: "X" },
        { oldText: "bcd", newText: "Y" },
      ]),
    ).toThrow("overlap");
  });

  it("throws when oldText is empty", () => {
    expect(() => applyEdits("foo", [{ oldText: "", newText: "bar" }])).toThrow(
      "oldText must not be empty",
    );
  });

  it("throws when oldText not found", () => {
    expect(() =>
      applyEdits("foo", [{ oldText: "xyz", newText: "bar" }]),
    ).toThrow("oldText not found in file");
  });

  it("throws when oldText is not unique", () => {
    expect(() =>
      applyEdits("foo foo", [{ oldText: "foo", newText: "bar" }]),
    ).toThrow("not unique");
  });

  it("handles newline characters in edits", () => {
    const result = applyEdits("hello\nworld\n", [
      { oldText: "hello\n", newText: "hi\nthere\n" },
    ]);
    expect(result).toBe("hi\nthere\nworld\n");
  });

  it("normalizes CRLF in oldText/newText", () => {
    const result = applyEdits("line1\nline2\n", [
      { oldText: "line1\r\n", newText: "LINE1\r\n" },
    ]);
    expect(result).toBe("LINE1\nline2\n");
  });

  // BOM / CRLF / fuzzy matching

  it("handles BOM in original content", () => {
    const original = "\uFEFF" + "line1\nline2\n";
    const result = applyEdits(original, [{ oldText: "line1", newText: "LINE1" }]);
    expect(result).toBe("LINE1\nline2\n");
  });

  it("handles CRLF in original content", () => {
    const original = "line1\r\nline2\r\n";
    const result = applyEdits(original, [{ oldText: "line1", newText: "LINE1" }]);
    expect(result).toBe("LINE1\nline2\n");
  });

  it("fuzzy-matches typographic quotes in oldText", () => {
    const original = 'const title = "Hello";\n';
    const result = applyEdits(original, [
      { oldText: 'const title = \u201CHello\u201D;', newText: "done();" },
    ]);
    expect(result).toBe("done();\n");
  });

  it("fuzzy uniqueness check catches fuzzy-equivalent duplicates", () => {
    const original = 'call("a");\ncall("a");\n';
    const fuzzyEdit = 'call(\u201Ca\u201D);';
    expect(() =>
      applyEdits(original, [{ oldText: fuzzyEdit, newText: "done();" }]),
    ).toThrow("not unique");
  });
});

describe("compactReplacement", () => {
  it("returns empty array when no changes", () => {
    const edits = compactReplacement("hello", "hello");
    expect(edits).toHaveLength(0);
  });

  it("compacts a small diff to the smallest unique span", () => {
    const original = "import a\nimport b\nimport c\n";
    const accepted = "import a\nimport b\nimport d\n";
    const edits = compactReplacement(original, accepted);
    expect(edits).toHaveLength(1);
    expect(edits[0]!.oldText).toBe("import c\n");
    expect(edits[0]!.newText).toBe("import d\n");
  });

  it("falls back to full replacement when change is not unique", () => {
    const original = "dup\ndup\n";
    const accepted = "dup\nDUP\n";
    const edits = compactReplacement(original, accepted);
    expect(edits).toHaveLength(1);
    expect(edits[0]!.oldText).toBe(original);
    expect(edits[0]!.newText).toBe(accepted);
  });

  it("handles single-line additions", () => {
    const original = "hello\n";
    const accepted = "hello\nworld\n";
    const edits = compactReplacement(original, accepted);
    expect(edits).toHaveLength(1);
    expect(edits[0]!.newText).toContain("world");
  });

  it("strips BOM from original and accepted before compacting", () => {
    const original = "\uFEFF" + "line1\n";
    const accepted = "\uFEFF" + "line2\n";
    const edits = compactReplacement(original, accepted);
    expect(edits).toHaveLength(1);
    expect(edits[0]!.oldText).not.toContain("\uFEFF");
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
    ).toThrow("must be a string");
  });

  it("applies edits array for edit tool", () => {
    const result = computeProposed(
      "edit",
      { edits: [{ oldText: "hello", newText: "hi" }] },
      "hello world",
    );
    expect(result).toBe("hi world");
  });

  it("throws if edit has no edits array", () => {
    expect(() =>
      computeProposed("edit", { path: "file.txt" }, ""),
    ).toThrow();
  });

  it("throws for unsupported tool name", () => {
    expect(() => computeProposed("unknown", {}, "")).toThrow(
      "Unsupported tool: unknown",
    );
  });
});

describe("stripBom", () => {
  it("removes a leading UTF-8 BOM", () => {
    expect(stripBom("\uFEFFexport const x = 1;")).toBe("export const x = 1;");
  });

  it("leaves text without BOM unchanged", () => {
    expect(stripBom("export const x = 1;")).toBe("export const x = 1;");
  });
});

describe("normalizeToLF", () => {
  it("normalizes CRLF and CR to LF", () => {
    expect(normalizeToLF("a\r\nb\rc\n")).toBe("a\nb\nc\n");
  });
});

describe("normalizeForFuzzyMatch", () => {
  it("normalizes typographic quotes and dashes", () => {
    expect(normalizeForFuzzyMatch('"hi"\u2014there')).toBe('"hi"-there');
  });
});
