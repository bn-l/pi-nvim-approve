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
  // NOTE: We intentionally do NOT strip trailing whitespace here.
  // Doing so would misalign offsets between normalized and original text,
  // corrupting previews when edits contain trailing spaces.
  return text
    .replace(/[‘’‛′]/g, "'")
    .replace(/[“”‟″]/g, '"')
    .replace(/[–—―]/g, "-")
    .replace(/ /g, " ");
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

interface TextLines {
  lines: string[];
  trailingNewline: boolean;
}

interface HashlineSplice {
  index: number;
  deleteCount: number;
  insertLines: string[];
  order: number;
}

/** Split normalized text into line contents while remembering the final LF. */
function textToLines(text: string): TextLines {
  const normalized = stripBom(normalizeToLF(text));
  if (!normalized) return { lines: [], trailingNewline: false };

  const trailingNewline = normalized.endsWith("\n");
  const body = trailingNewline ? normalized.slice(0, -1) : normalized;
  if (!body) return { lines: [""], trailingNewline };

  return { lines: body.split("\n"), trailingNewline };
}

function linesToText(lines: string[], trailingNewline: boolean): string {
  if (lines.length === 0) return "";
  // When trailingNewline is true and the last element is empty, that empty string
  // already represents the trailing LF (e.g. from a split on "\n").
  // Strip it so we don't double-add a newline when joining + appending.
  if (trailingNewline && lines[lines.length - 1] === "") {
    return lines.slice(0, -1).join("\n") + "\n";
  }
  return lines.join("\n") + (trailingNewline ? "\n" : "");
}

function patchLines(input: string): string[] {
  const normalized = stripBom(normalizeToLF(input));
  const body = normalized.endsWith("\n") ? normalized.slice(0, -1) : normalized;
  return body ? body.split("\n") : [];
}

function headerLine(input: string): string {
  const line = patchLines(input)[0]?.trim();
  if (!line) throw new Error("edit tool input has no hashline header");
  if (!line.startsWith("[") || !line.endsWith("]")) {
    throw new Error("edit tool input has invalid hashline header");
  }
  return line;
}

/** Extract the source path from a hashline header like [path/to/file#ABCD]. */
export function extractHashlinePath(input: string): string {
  const header = headerLine(input);
  const target = header.slice(1, -1);
  const hashIndex = target.lastIndexOf("#");
  if (hashIndex <= 0) {
    throw new Error("edit tool hashline header has no path tag");
  }
  return target.slice(0, hashIndex);
}

/** Extract an MV destination path when the patch contains a rename operation. */
export function extractHashlineMoveDestination(input: string): string | undefined {
  for (const line of patchLines(input).slice(1)) {
    const match = /^MV\s+(.+?)\s*$/.exec(line);
    if (match?.[1]) return match[1];
  }
  return undefined;
}

function parsePositiveInteger(raw: string, label: string): number {
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1) {
    throw new Error(`Invalid ${label}: ${raw}`);
  }
  return value;
}

function parseRange(startRaw: string, endRaw: string): { start: number; end: number } {
  const start = parsePositiveInteger(startRaw, "range start");
  const end = parsePositiveInteger(endRaw, "range end");
  if (end < start) throw new Error(`Invalid range: ${start}.=${end}`);
  return { start, end };
}

function isHashlineOperation(line: string): boolean {
  return /^(?:SWAP(?:\.BLK)?|DEL(?:\.BLK)?|INS\.(?:PRE|POST|HEAD|TAIL)|REM|MV)\b/.test(
    line,
  );
}

function decodeBodyRows(rows: string[]): string[] {
  return rows.map((row) => (row.startsWith("+") ? row.slice(1) : row));
}

function collectBody(lines: string[], start: number): { body: string[]; next: number } {
  const body: string[] = [];
  let cursor = start;
  while (cursor < lines.length) {
    const line = lines[cursor]!;
    if (isHashlineOperation(line)) break;
    body.push(line);
    cursor++;
  }
  return { body: decodeBodyRows(body), next: cursor };
}

function assertLineRange(
  start: number,
  end: number,
  lineCount: number,
  operation: string,
): void {
  if (start > lineCount || end > lineCount) {
    throw new Error(`${operation} range ${start}.=${end} is outside the file`);
  }
}

function assertLineAnchor(line: number, lineCount: number, operation: string): void {
  if (line > lineCount) {
    throw new Error(`${operation} line ${line} is outside the file`);
  }
}

function assertNonOverlapping(splices: HashlineSplice[]): void {
  const ranges = splices
    .filter((splice) => splice.deleteCount > 0)
    .map((splice) => ({
      start: splice.index,
      end: splice.index + splice.deleteCount,
    }))
    .sort((a, b) => a.start - b.start);

  for (let i = 1; i < ranges.length; i++) {
    const prev = ranges[i - 1]!;
    const curr = ranges[i]!;
    if (curr.start < prev.end) {
      throw new Error("Hashline operations overlap — cannot apply.");
    }
  }

  const insertions = splices.filter((splice) => splice.deleteCount === 0);
  for (const insertion of insertions) {
    for (const range of ranges) {
      if (insertion.index > range.start && insertion.index < range.end) {
        throw new Error("Hashline operations overlap — cannot apply.");
      }
    }
  }
}

/**
 * Apply the hashline patch shape used by pi-hashline-omp's edit tool.
 * Block-level operations are intentionally returned as a raw patch preview.
 */
export function applyHashlinePatch(original: string, input: string): string {
  const lines = patchLines(input);
  if (lines.length === 0) throw new Error("edit tool input is empty");
  extractHashlinePath(input);

  if (lines.slice(1).some((line) => /^(?:SWAP|DEL)\.BLK\b/.test(line))) {
    return stripBom(normalizeToLF(input));
  }

  const base = textToLines(original);
  const splices: HashlineSplice[] = [];
  let sawMove = false;
  let cursor = 1;

  while (cursor < lines.length) {
    const line = lines[cursor]!;
    if (!line.trim()) {
      cursor++;
      continue;
    }

    const swap = /^SWAP\s+(\d+)\.=(\d+):\s*$/.exec(line);
    if (swap?.[1] && swap[2]) {
      const { start, end } = parseRange(swap[1], swap[2]);
      assertLineRange(start, end, base.lines.length, "SWAP");
      const collected = collectBody(lines, cursor + 1);
      splices.push({
        index: start - 1,
        deleteCount: end - start + 1,
        insertLines: collected.body,
        order: splices.length,
      });
      cursor = collected.next;
      continue;
    }

    const del = /^DEL\s+(\d+)\.=(\d+)\s*$/.exec(line);
    if (del?.[1] && del[2]) {
      const { start, end } = parseRange(del[1], del[2]);
      assertLineRange(start, end, base.lines.length, "DEL");
      splices.push({
        index: start - 1,
        deleteCount: end - start + 1,
        insertLines: [],
        order: splices.length,
      });
      cursor++;
      continue;
    }

    const insPre = /^INS\.PRE\s+(\d+):\s*$/.exec(line);
    if (insPre?.[1]) {
      const lineNumber = parsePositiveInteger(insPre[1], "line number");
      assertLineAnchor(lineNumber, base.lines.length, "INS.PRE");
      const collected = collectBody(lines, cursor + 1);
      splices.push({
        index: lineNumber - 1,
        deleteCount: 0,
        insertLines: collected.body,
        order: splices.length,
      });
      cursor = collected.next;
      continue;
    }

    const insPost = /^INS\.POST\s+(\d+):\s*$/.exec(line);
    if (insPost?.[1]) {
      const lineNumber = parsePositiveInteger(insPost[1], "line number");
      assertLineAnchor(lineNumber, base.lines.length, "INS.POST");
      const collected = collectBody(lines, cursor + 1);
      splices.push({
        index: lineNumber,
        deleteCount: 0,
        insertLines: collected.body,
        order: splices.length,
      });
      cursor = collected.next;
      continue;
    }

    if (/^INS\.HEAD:\s*$/.test(line)) {
      const collected = collectBody(lines, cursor + 1);
      splices.push({
        index: 0,
        deleteCount: 0,
        insertLines: collected.body,
        order: splices.length,
      });
      cursor = collected.next;
      continue;
    }

    if (/^INS\.TAIL:\s*$/.test(line)) {
      const collected = collectBody(lines, cursor + 1);
      splices.push({
        index: base.lines.length,
        deleteCount: 0,
        insertLines: collected.body,
        order: splices.length,
      });
      cursor = collected.next;
      continue;
    }

    if (/^REM\s*$/.test(line)) {
      return "";
    }

    if (/^MV\s+.+?\s*$/.test(line)) {
      sawMove = true;
      cursor++;
      continue;
    }

    throw new Error(`Unsupported hashline operation: ${line}`);
  }

  if (splices.length === 0 && sawMove) {
    return stripBom(normalizeToLF(input));
  }

  assertNonOverlapping(splices);

  const result = [...base.lines];
  splices.sort(
    (a, b) =>
      b.index - a.index || b.deleteCount - a.deleteCount || b.order - a.order,
  );
  for (const splice of splices) {
    result.splice(splice.index, splice.deleteCount, ...splice.insertLines);
  }

  return linesToText(result, base.trailingNewline);
}

/** Build a hashline edit patch that replaces the whole original with accepted. */
export function buildHashlineReplacementPatch(
  existingPatch: string,
  original: string,
  accepted: string,
): string {
  const header = headerLine(existingPatch);
  const base = textToLines(original);

  // Build body lines directly from accepted to preserve trailing-newline state.
  // textToLines loses whether the string ended in "\n", so we split manually.
  const acceptedNorm = stripBom(normalizeToLF(accepted));
  const acceptedLines = acceptedNorm
    ? acceptedNorm.split("\n")
    : [];
  const body = acceptedLines.map((line) => `+${line}`);

  const parts: string[] = [header];

  if (base.lines.length === 0) {
    parts.push("INS.HEAD:");
    parts.push(...body);
  } else if (acceptedLines.length === 0) {
    parts.push(`DEL 1.=${base.lines.length}`);
  } else {
    parts.push(`SWAP 1.=${base.lines.length}:`);
    parts.push(...body);
  }

  // Preserve any MV line from the original patch so reviewer edits don't drop the move.
  const mvDest = extractHashlineMoveDestination(existingPatch);
  if (mvDest) {
    parts.push(`MV ${mvDest}`);
  }

  return `${parts.join("\n")}\n`;
}

/**
 * Count occurrences of a string in the fuzzy-normalized space.
 * Returns 0 if the needle is empty.
 */
function fuzzyOccurrenceCount(base: string, needle: string): number {
  if (!needle) return 0;
  const fuzzyBase = normalizeForFuzzyMatch(base);
  const fuzzyNeedle = normalizeForFuzzyMatch(needle);
  let count = 0;
  let cursor = 0;
  while (cursor < fuzzyBase.length) {
    const idx = fuzzyBase.indexOf(fuzzyNeedle, cursor);
    if (idx === -1) break;
    count++;
    cursor = idx + 1;
  }
  return count;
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

  // Empty base: reviewer is editing a new file — can't produce edits,
  // return the full accepted content as a "replace nothing" hint.
  // Pi rejects empty oldText, so this is handled by the caller (write path).
  if (!base) {
    return [];
  }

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

  // Verify fuzzy-uniqueness of oldText (Pi's real engine uses fuzzy matching)
  if (oldText && fuzzyOccurrenceCount(base, oldText) === 1) {
    return [{ oldText, newText }];
  }

  // Fallback: full file replacement (only if it passes fuzzy uniqueness too)
  if (fuzzyOccurrenceCount(base, base) === 1) {
    return [{ oldText: base, newText: target }];
  }

  // Can't produce a safe edit — return empty (caller should handle gracefully)
  return [];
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
    if (typeof input.input === "string") {
      return applyHashlinePatch(original, input.input);
    }

    const edits = input.edits as Edit[] | undefined;
    if (!Array.isArray(edits)) throw new Error("edit tool input.input must be a string");
    return applyEdits(original, edits);
  }

  throw new Error(`Unsupported tool: ${toolName}`);
}
