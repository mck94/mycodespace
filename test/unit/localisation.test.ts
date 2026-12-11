import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

const root = join(import.meta.dirname, '..', '..');
const readJson = (file: string): Record<string, string> => JSON.parse(readFileSync(join(root, file), 'utf8'));
const placeholders = (value: string) => [...value.matchAll(/\{\d+\}/g)].map(String).sort();

function assertTranslated(english: Record<string, string>, translated: Record<string, string>): void {
  assert.deepEqual(Object.keys(translated).sort(), Object.keys(english).sort());
  for (const [key, value] of Object.entries(english)) {
    assert.deepEqual(placeholders(translated[key]!), placeholders(value), key);
  }
}

test('every message in the code has a Portuguese translation', () => {
  const messages: Record<string, string> = {};
  for (const file of readdirSync(join(root, 'src'), { recursive: true, encoding: 'utf8' })) {
    if (!file.endsWith('.ts')) continue;
    const source = readFileSync(join(root, 'src', file), 'utf8');
    for (const [, message] of source.matchAll(/\b(?:t|text)\(\s*'((?:[^'\\]|\\.)*)'/g)) {
      messages[message!] = message!;
    }
  }
  assert.ok(Object.keys(messages).length > 40);
  assertTranslated(messages, readJson('l10n/bundle.l10n.pt-br.json'));
});

test('package.json texts exist in both languages', () => {
  const used = readFileSync(join(root, 'package.json'), 'utf8').matchAll(/"%([^%"]+)%"/g);
  const english = readJson('package.nls.json');
  assert.deepEqual([...new Set([...used].map(([, key]) => key!))].sort(), Object.keys(english).sort());
  assertTranslated(english, readJson('package.nls.pt-br.json'));
});
