import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { after, before, test } from 'node:test';
import { arrangeFolders, readFolders, writeFolders } from '../../src/core/workspaceFile.ts';

let dir: string;
before(async () => void (dir = await mkdtemp(join(tmpdir(), 'workspace-'))));
after(() => rm(dir, { recursive: true, force: true }));

test('puts the manifest first and keeps folders added by hand', () => {
  const [manifest, orders, web, notes] = ['m', 'orders', 'web', 'notes'].map((path) => ({ path: resolve(path) }));
  assert.deepEqual(
    arrangeFolders([notes!, orders!, manifest!], manifest!, [web!], [orders!.path, web!.path]),
    [manifest, web, notes],
  );
});

test('writes relative paths and reads them back', async () => {
  const file = join(dir, 'new', 'shop.code-workspace');
  const folders = [{ name: 'Example Shop', path: join(dir, 'new', '_manifest') }, { path: join(dir, 'elsewhere') }];
  assert.deepEqual(await readFolders(file), []);
  await writeFolders(file, folders);
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')).folders, [
    { name: 'Example Shop', path: '_manifest' },
    { path: '../elsewhere' },
  ]);
  assert.deepEqual(await readFolders(file), folders);
});

test('keeps settings and comments of an existing file', async () => {
  const file = join(dir, 'kept.code-workspace');
  await writeFile(file, '{\n  // mine\n  "folders": [],\n  "settings": { "editor.tabSize": 3 },\n}\n');
  await writeFolders(file, [{ path: join(dir, 'a') }]);
  const source = await readFile(file, 'utf8');
  assert.match(source, /\/\/ mine/);
  assert.match(source, /"editor\.tabSize": 3/);
  assert.match(source, /"path": "a"/);
});

test('never overwrites a file it cannot read', async () => {
  const file = join(dir, 'broken.code-workspace');
  await writeFile(file, '{ "folders": [');
  await assert.rejects(writeFolders(file, []), /is not valid/);
  assert.equal(await readFile(file, 'utf8'), '{ "folders": [');
});
