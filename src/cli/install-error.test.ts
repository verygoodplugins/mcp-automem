import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { expect, it } from 'vitest';
import { InstallError, jsonFileProblem, printableCause } from './install-error.js';

function thrownBy(work: () => unknown): unknown {
  try {
    work();
  } catch (error) {
    return error;
  }
  throw new Error('nothing was thrown');
}

it('repeats our own texts and failed file operations only', () => {
  expect(printableCause(new InstallError('Fixed text.', 'Do this.'))).toBe('Fixed text. Do this.');
  expect(printableCause(thrownBy(() => fs.readFileSync('/no/such/file')))).toBe(
    'ENOENT for /no/such/file.'
  );
  const others = [
    () => JSON.parse('{ "key": fake-key'),
    () => execFileSync('no-such-program', ['fake-key']),
    () => execFileSync(process.execPath, ['-e', 'throw new Error("fake-key")'], { stdio: 'pipe' }),
  ];
  for (const work of others) expect(printableCause(thrownBy(work))).toBeUndefined();
});

it('says why a JSON file could not be used, and nothing of what is in it', () => {
  expect(jsonFileProblem(thrownBy(() => JSON.parse('{"key":fake-key}')))).toBe(
    'It is not valid JSON.'
  );
  expect(jsonFileProblem(thrownBy(() => fs.readFileSync('/no/such/file')))).toBe(
    'ENOENT for /no/such/file.'
  );
  expect(jsonFileProblem(new TypeError('fake-key is not iterable'))).toBe(
    'Its content is not in the expected form.'
  );
});
