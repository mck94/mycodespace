import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseManifest } from '../../src/core/manifest.ts';
import { format } from '../../src/core/text.ts';

const header = 'version: 1\nname: Example Shop\n';
const project = (extra = '', id = 'orders-api') =>
  `${header}projects:\n  - id: ${id}\n    repo: https://example.com/shop/orders-api.git\n${extra}`;

const errors = (source: string) =>
  parseManifest(source)
    .issues.filter((issue) => issue.severity === 'error')
    .map((issue) => `${issue.line}: ${format(issue.text)}`);

test('reads a complete manifest', () => {
  const { manifest, issues } = parseManifest(`
version: 1
name: Example Shop
context:
  location: project
  path: ai
docs:
  - name: Handbook
    repo: https://example.com/shop/handbook.git
    path: docs
projects:
  - id: orders-api
    name: Orders API
    description: Receives orders.
    repo: git@example.com:shop/orders-api.git
    branch: release/1.x
    required: true
    type: dotnet
    solution: src/Orders.sln
    tags: [backend]
    docs:
      - path: docs
`);
  assert.deepEqual(issues, []);
  assert.deepEqual(manifest?.context, { location: 'project', path: 'ai' });
  assert.equal(manifest?.docs[0]?.repo, 'https://example.com/shop/handbook.git');
  assert.deepEqual(manifest?.projects[0], {
    id: 'orders-api',
    name: 'Orders API',
    description: 'Receives orders.',
    repo: 'git@example.com:shop/orders-api.git',
    branch: 'release/1.x',
    required: true,
    type: 'dotnet',
    solution: 'src/Orders.sln',
    tags: ['backend'],
    docs: [{ name: undefined, repo: undefined, path: 'docs' }],
  });
});

test('fills in defaults', () => {
  const { manifest } = parseManifest(project());
  assert.deepEqual(manifest?.context, { location: 'manifest', path: 'contexts' });
  assert.equal(manifest?.projects[0]?.name, 'orders-api');
  assert.equal(manifest?.projects[0]?.required, false);
});

test('accepts an environment without projects', () => {
  assert.deepEqual(parseManifest(header).manifest?.projects, []);
});

test('reports unknown fields as warnings and keeps going', () => {
  const { manifest, issues } = parseManifest(project('    colour: red\n'));
  assert.ok(manifest);
  assert.deepEqual(issues.map((issue) => [issue.severity, issue.line]), [['warning', 6]]);
});

test('refuses versions it does not know', () => {
  assert.match(errors('version: 2\nname: x\n')[0]!, /^1: Manifest version 2 is newer/);
  assert.match(errors('name: x\n')[0]!, /"version" must be 1/);
});

test('points at the line of each error', () => {
  assert.deepEqual(errors(project('    required: sometimes\n')), [
    '6: The field "required" must be true | false.',
  ]);
  assert.match(errors('version: 1\nname: [\n')[0]!, /Invalid YAML/);
  assert.equal(errors('').length, 1);
  assert.equal(errors('- just\n- a list\n').length, 1);
});

test('refuses ids that cannot name a folder', () => {
  for (const id of ['Orders', 'a_b', '-a', 'a--b', '"../x"', 'con', 'com1']) {
    assert.match(errors(project('', id)).join(), /is not valid/, id);
  }
});

test('refuses repeated ids', () => {
  const twice = project('  - id: orders-api\n    repo: https://example.com/a/b.git\n');
  assert.deepEqual(errors(twice), ['6: The project id "orders-api" is used more than once.']);
});

test('refuses paths that leave the repository', () => {
  for (const path of ['../other', 'a/../../b', '/etc', 'C:/Windows', "'a\\b'"]) {
    assert.match(errors(project(`    solution: ${path}\n`)).join(), /must be a relative path/, path);
  }
});

test('refuses branch names that git would read as options', () => {
  assert.match(errors(project('    branch: --upload-pack=x\n')).join(), /not a valid branch/);
});

test('never repeats a refused credential in the message', () => {
  const message = errors(`${header}projects:\n  - id: a\n    repo: https://u:hunter2@example.com/a/b\n`).join();
  assert.match(message, /must not contain credentials/);
  assert.doesNotMatch(message, /hunter2/);
});
