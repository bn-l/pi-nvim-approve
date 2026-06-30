import type { Edit } from "./types.js";

/** Strip a leading UTF-8 BOM from text. */
export function stripBom(text: string): string {
  return text.startsWith("\uFEFF") ? text.slice(1) : text;
}

/** Normalize CRLF and standalone CR to LF. */
export function normalizeToLF(text: string): string {
  return text.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
}

/** Normalize typographic characters for fuzzy matching. */
export function normalizeForFuzzyMatch(text: string): string {
  return text
    .replace(/[\u2018\u2019\u201B\u2032]/g, "'")
    .replace(/[\u201C\u201D\u201F\u2033]/g, '"')
    .replace(/[\u2013\u2014\u2015]/g, "-")
    .replace(/\u00A0/g, " ");
}

/**
 * Apply edits to produce proposed content.
 *
 * Strategy: normalize the original (BOM + line endings), then match every
 * edit.oldText against the original (not sequentially).  This mirrors Pi's
 * built-in edit tool: all oldText values are matched against the original
 * buffer, edits are checked for overlaps, and the result is applied in one
 * pass.
 */
export function applyEdits(original: string, edits: Edit[]): string {
  const base = stripBom(normalizeToLF(original));
  // Normalize edit fields too (CRLF in oldText/newText would silently mismatch)
  const normalized = edits.map((e) => ({
    oldText: normalizeToLF(e.oldText),
    newText: normalizeToLF(e.newText),
  }));

  // Build a reverse-sorted list of replacement positions (apply back-to-front)
  const replacements: Array<{ index: number; length: number; newText: string }> = [];

  for (const edit of normalized) {
    if (!edit.oldText) {
      throw new Error("oldText must not be empty.");
    }

    let idx = base.indexOf(edit.oldText);
    let matchLength = edit.oldText.length;

    if (idx === -1) {
      // Try fuzzy match with normalized typographic characters
      const fuzzyOld = normalizeForFuzzyMatch(edit.oldText);
      const fuzzyBase = normalizeForFuzzyMatch(base);
      idx = fuzzyBase.indexOf(fuzzyOld);
      if (idx !== -1) {
        matchLength = fuzzyOld.length;
      }
    }

    if (idx === -1) {
      throw new Error("oldText not found in file.");
    }

    // Check uniqueness: count occurrences in the fuzzy-normalized space
    const fuzzyBase = normalizeForFuzzyMatch(base);
    const fuzzyOld = normalizeForFuzzyMatch(edit.oldText);
    let count = 0;
    let cursor = 0;
    while (cursor < fuzzyBase.length) {
      const nextIdx = fuzzyBase.indexOf(fuzzyOld, cursor);
      if (nextIdx === -1) break;
      count++;
      cursor = nextIdx + 1;
    }
    if (count > 1) {
      throw new Error("oldText is not unique in file.");
    }

    replacements.push({ index: idx, length: matchLength, newText: edit.newText });
  }

  // Check for overlapping replacements
  replacements.sort((a, b) => b.index - a.index);
  for (let i = 1; i < replacements.length; i++) {
    const prev = replacements[i - 1]!;
    const curr = replacements[i]!;
    if (curr.index + curr.length > prev.index) {
      throw new Error("Edits overlap — cannot apply.");
    }
  }

  // Apply in reverse order (back to front, so indices stay stable)
  let result = base;
  for (const r of replacements) {
    result = result.slice(0, r.index) + r.newText + result.slice(r.index + r.length);
  }
  return result;
}

/**
 * Compact the change from original to accepted back into the smallest
 * possible set of edits.
 */
export function compactReplacement(
  original: string,
  accepted: string,
): Edit[] {
  // Normalize both before compacting — never emit BOM/CRLF in oldText
  const base = stripBom(normalizeToLF(original));
  const target = stripBom(normalizeToLF(accepted));

  if (base === target) return [];

  let start = 0;
  while (
    start < base.length &&
    start < target.length &&
    base[start] === target[start]
  )
    start++;

  let endOriginal = base.length;
  let endAccepted = target.length;
  while (
    endOriginal > start &&
    endAccepted > start &&
    base[endOriginal - 1] === target[endAccepted - 1]
  ) {
    endOriginal--;
    endAccepted--;
  }

  // Expand to whole-line boundaries
  start = base.lastIndexOf("\n", Math.max(0, start - 1)) + 1;

  const originalLineEnd = base.indexOf("\n", endOriginal);
  const acceptedLineEnd = target.indexOf("\n", endAccepted);
  endOriginal =
    originalLineEnd === -1 ? base.length : originalLineEnd + 1;
  endAccepted =
    acceptedLineEnd === -1 ? target.length : acceptedLineEnd + 1;

  const oldText = base.slice(start, endOriginal);
  const newText = target.slice(start, endAccepted);

  // Verify uniqueness of oldText in the base
  const first = oldText ? base.indexOf(oldText) : -1;
  const unique =
    oldText &&
    first !== -1 &&
    base.indexOf(oldText, first + oldText.length) === -1;

  if (unique) {
    return [{ oldText, newText }];
  }

  // Fallback: full file replacement
  return [{ oldText: base, newText: target }];
}

/**
 * Compute the proposed content for a tool call.
 */
export function computeProposed(
  toolName: string,
  input: Record<string, unknown>,
  original: string,
): string {
  if (toolName === "write") {
    if (typeof input.content !== "string") {
      throw new Error("write tool content must be a string");
    }
    return input.content;
  }

  if (toolName === "edit") {
    const edits = input.edits as Edit[] | undefined;
    if (!Array.isArray(edits)) {
      throw new Error("edit tool input has no edits array");
    }
    return applyEdits(original, edits);
  }

  throw new Error(`Unsupported tool: ${toolName}`);
}
