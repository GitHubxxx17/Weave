export interface LineStats {
  readonly added: number;
  readonly removed: number;
}

/** Above this many lines per side the exact line diff is replaced by a counting estimate. */
const exactLineLimit = 3000;
/** DP cells (rows x columns) the exact diff may fill after trimming the common ends. */
const exactCellLimit = 4_000_000;

function splitLines(content: string): string[] {
  if (content === '') return [];
  const lines = content.split('\n');
  if (lines[lines.length - 1] === '') lines.pop();
  return lines;
}

/** Fallback for very large files: compares line multisets instead of positions. */
function estimate(before: readonly string[], after: readonly string[]): LineStats {
  const counts = new Map<string, number>();
  for (const line of before) counts.set(line, (counts.get(line) ?? 0) + 1);
  let common = 0;
  for (const line of after) {
    const left = counts.get(line) ?? 0;
    if (left > 0) {
      counts.set(line, left - 1);
      common += 1;
    }
  }
  return { added: after.length - common, removed: before.length - common };
}

/** Number of added and removed lines between two texts (line-level LCS). */
export function countLineChanges(previous: string, after: string): LineStats {
  if (previous === after) return { added: 0, removed: 0 };
  const before = splitLines(previous);
  const next = splitLines(after);
  let start = 0;
  while (start < before.length && start < next.length && before[start] === next[start]) start += 1;
  let endBefore = before.length;
  let endNext = next.length;
  while (endBefore > start && endNext > start && before[endBefore - 1] === next[endNext - 1]) {
    endBefore -= 1;
    endNext -= 1;
  }
  const a = before.slice(start, endBefore);
  const b = next.slice(start, endNext);
  if (a.length === 0 || b.length === 0) return { added: b.length, removed: a.length };
  if (
    a.length > exactLineLimit ||
    b.length > exactLineLimit ||
    a.length * b.length > exactCellLimit
  )
    return estimate(a, b);
  // Rolling-row LCS length; added/removed follow from it.
  let row = new Uint32Array(b.length + 1);
  let upper = new Uint32Array(b.length + 1);
  for (let i = 1; i <= a.length; i += 1) {
    [row, upper] = [upper, row];
    row[0] = 0;
    for (let j = 1; j <= b.length; j += 1) {
      row[j] = a[i - 1] === b[j - 1] ? upper[j - 1]! + 1 : Math.max(upper[j]!, row[j - 1]!);
    }
  }
  const common = row[b.length]!;
  return { added: b.length - common, removed: a.length - common };
}

export interface ReviewedFileLike {
  readonly existedBefore: boolean;
  readonly previousContent: string;
  readonly afterContent?: string | undefined;
}

const cache = new WeakMap<object, LineStats>();

/**
 * Stats for one reviewed file; a new file counts as all added and a file written
 * empty as all removed. `undefined` when the Server kept no after-content (legacy
 * snapshots), so the numbers would be a guess.
 */
export function fileLineStats(file: ReviewedFileLike): LineStats | undefined {
  if (file.afterContent === undefined) return undefined;
  const hit = cache.get(file);
  if (hit !== undefined) return hit;
  const stats = countLineChanges(file.existedBefore ? file.previousContent : '', file.afterContent);
  cache.set(file, stats);
  return stats;
}

/** Five-cell bar: how many cells are green and red for the given counts. */
export function barCells(stats: LineStats): { readonly added: number; readonly removed: number } {
  const total = stats.added + stats.removed;
  if (total === 0) return { added: 0, removed: 0 };
  let added = Math.round((stats.added / total) * 5);
  if (stats.added > 0 && added === 0) added = 1;
  if (stats.removed > 0 && added === 5) added = 4;
  return { added, removed: 5 - added };
}
