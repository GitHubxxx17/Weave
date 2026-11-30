import { commandNamePattern } from '@weave/plugin';
import { describe, expect, it } from 'vitest';
import { builtinActionCommands, builtinCommandsId, reviewCommand } from '../src/index.js';

describe('built-in action commands', () => {
  it('lists /compact and /status with a title, a description and an arguments hint', () => {
    expect(builtinActionCommands.map((action) => action.name)).toEqual(['compact', 'status']);
    for (const action of builtinActionCommands) {
      expect(action.title.trim()).not.toBe('');
      expect(action.description.trim()).not.toBe('');
      expect(action.argumentsHint.trim()).not.toBe('');
    }
  });

  it('uses names a plugin command could also take, so they can be reserved', () => {
    for (const action of builtinActionCommands) {
      expect(commandNamePattern.test(action.name)).toBe(true);
    }
  });

  it('does not share a name with /review', () => {
    expect(builtinActionCommands.map((action) => action.name)).not.toContain(reviewCommand.name);
  });

  it('is frozen, so a host cannot change what is reserved', () => {
    expect(Object.isFrozen(builtinActionCommands)).toBe(true);
    expect(builtinActionCommands.every((action) => Object.isFrozen(action))).toBe(true);
  });

  it('names the builtin plugin whose commands are reserved', () => {
    expect(builtinCommandsId).toBe('builtin-commands');
  });
});
