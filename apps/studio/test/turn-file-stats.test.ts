import { expect, it } from 'vitest';
import {
  barCells,
  countLineChanges,
  fileLineStats,
} from '../src/features/file-undo/turn-file-stats.js';

it('counts line additions and removals', () => {
  expect(countLineChanges('', 'a\nb\n')).toEqual({ added: 2, removed: 0 });
  expect(countLineChanges('a\nb\n', '')).toEqual({ added: 0, removed: 2 });
  expect(countLineChanges('a\nb\nc\n', 'a\nB\nc\nd\n')).toEqual({ added: 2, removed: 1 });
  expect(countLineChanges('same\n', 'same\n')).toEqual({ added: 0, removed: 0 });
  expect(countLineChanges('a\nb', 'a\nb\n')).toEqual({ added: 0, removed: 0 });
});

it('treats a new file as all added and unknown after-content as unavailable', () => {
  expect(
    fileLineStats({ existedBefore: false, previousContent: 'ignored', afterContent: 'x\ny' }),
  ).toEqual({ added: 2, removed: 0 });
  expect(fileLineStats({ existedBefore: true, previousContent: 'x' })).toBeUndefined();
});

it('caches stats per file object', () => {
  const file = { existedBefore: true, previousContent: 'a\n', afterContent: 'b\n' };
  expect(fileLineStats(file)).toBe(fileLineStats(file));
});

it('falls back to an estimate for very large changed regions', () => {
  const before = Array.from({ length: 5000 }, (_, index) => `old ${index}`).join('\n');
  const after = Array.from({ length: 5000 }, (_, index) => `new ${index}`).join('\n');
  const started = Date.now();
  expect(countLineChanges(before, after)).toEqual({ added: 5000, removed: 5000 });
  expect(Date.now() - started).toBeLessThan(1000);
});

it('splits the five-cell bar by ratio and keeps both colors visible', () => {
  expect(barCells({ added: 0, removed: 0 })).toEqual({ added: 0, removed: 0 });
  expect(barCells({ added: 10, removed: 0 })).toEqual({ added: 5, removed: 0 });
  expect(barCells({ added: 0, removed: 3 })).toEqual({ added: 0, removed: 5 });
  expect(barCells({ added: 3, removed: 2 })).toEqual({ added: 3, removed: 2 });
  expect(barCells({ added: 1, removed: 100 })).toEqual({ added: 1, removed: 4 });
  expect(barCells({ added: 100, removed: 1 })).toEqual({ added: 4, removed: 1 });
});
