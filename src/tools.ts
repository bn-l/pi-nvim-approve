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
    .replace(/[\u2018\u2019\u201B\u2032]/g, "'") // single quotes
    .replace(/[\u201C\u201D\u201F\u2033]/g, '"') // double quotes
    .replace(/[\u2013\u2014\u2015]/g, "-") // en/em/horizontal dash
    .replace(/\u00A0/g, " ") // no-break space
    .replace(/[ \t]+$/gm, ""); // trailing whitespace per line
}

/**
 * Apply edits in-memory to produce proposed content.
 * Mirrors Pi's built-in edit tool logic:
 * - Strips BOM, normalizes CRLF before matching
 * - Falls back to fuzzy matching for typographic quotes / dashes
 * - Validates uniqueness of each oldText match
 */
export function applyEdits(original: string, edits: Edit[]): string {
  // Normalize input – Pi's edit tool normalizes the file before matching
  const working = stripBom(normalizeToLF(original));
  let result = working;

  for (const edit of edits) {
    if (!edit.oldText) {
      throw new Error("oldText must not be empty.");
    }

    let idx = result.indexOf(edit.oldText);
    let matchLength = edit.oldText.length;

    if (idx === -1) {
      // Try fuzzy match with normalized typographic characters
      const fuzzyOld = normalizeForFuzzyMatch(edit.oldText);
      const fuzzyResult = normalizeForFuzzyMatch(result);
      idx = fuzzyResult.indexOf(fuzzyOld);
      if (idx !== -1) {
        // Extract the actual matched text from the result at the fuzzy position
        // (the fuzzy position maps 1:1 since normalization preserves character count)
        matchLength = fuzzyOld.length;
      }
    }

    if (idx === -1) {
      throw new Error("oldText not found in file.");
    }

    // Replace the actual text at idx (may differ from edit.oldText if fuzzy match)
    const actualMatch = result.slice(idx, idx + matchLength);

    // Check uniqueness of the actual matched text in the result
    // Use the actual matched text (which is what's actually in the buffer)
    const nextIdx = result.indexOf(actualMatch, idx + matchLength);
    if (nextIdx !== -1) {
      throw new Error("oldText is not unique in file.");
    }

    result = result.slice(0, idx) + edit.newText + result.slice(idx + matchLength);
  }
  return result;
}

/**
 * After the user edits the proposed buffer in nvim, compact the change
 * back into the smallest possible set of edits relative to the original.
 */
export function compactReplacement(
  original: string,
  accepted: string,
): Edit[] {
  if (original === accepted) return [];

  let start = 0;
  while (
    start < original.length &&
    start < accepted.length &&
    original[start] === accepted[start]
  )
    start++;

  let endOriginal = original.length;
  let endAccepted = accepted.length;
  while (
    endOriginal > start &&
    endAccepted > start &&
    original[endOriginal - 1] === accepted[endAccepted - 1]
  ) {
    endOriginal--;
    endAccepted--;
  }

  // Expand to whole-line boundaries
  start = original.lastIndexOf("\n", Math.max(0, start - 1)) + 1;

  const originalLineEnd = original.indexOf("\n", endOriginal);
  const acceptedLineEnd = accepted.indexOf("\n", endAccepted);
  endOriginal =
    originalLineEnd === -1 ? original.length : originalLineEnd + 1;
  endAccepted =
    acceptedLineEnd === -1 ? accepted.length : acceptedLineEnd + 1;

  const oldText = original.slice(start, endOriginal);
  const newText = accepted.slice(start, endAccepted);

  // Verify uniqueness of oldText
  const first = oldText ? original.indexOf(oldText) : -1;
  const unique =
    oldText &&
    first !== -1 &&
    original.indexOf(oldText, first + oldText.length) === -1;

  if (unique) {
    return [{ oldText, newText }];
  }

  // Fallback: full file replacement
  return [{ oldText: original, newText: accepted }];
}

/**
 * Compute the proposed content for a tool call.
 * For write: the proposed content is the input.content directly.
 * For edit: apply the edits array in-memory.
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
