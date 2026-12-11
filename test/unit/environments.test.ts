import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { after, beforeEach, test } from 'node:test';
import { Environments, type Environment } from '../../src/core/environments.ts';
import { CancelledError, clone } from '../../src/core/git.ts';
import { createRemotes, git, HOST, type Remotes } from '../support/remotes.ts';

let remotes: Remotes;
let root: string;
let saved: Environment[];
let environments: Environments;
const created: Remotes[] = [];

beforeEach(async () => {
  remotes = await createRemotes();
  created.push(remotes);
  Object.assign(process.env, remotes.env);
  root = join(remotes.dir, 'root');
  saved = [];
  environments = new Environments({ load: () => saved, save: async (value) => void (saved = value) });
});

after(async () => {
  for (const { dir } of created) await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

async function setUp() {
  const environment = await environments.addFromUrl(`${HOST}/environment.git`, root);
  const { manifest } = await environments.readManifest(environment);
  return { environment, orders: manifest!.projects[0]!, web: manifest!.projects[1]! };
}

test('adds an environment from a repository, once', async () => {
  const { environment } = await setUp();
  assert.equal(environment.id, 'environment');
  assert.ok(existsSync(join(root, 'environment', '_manifest', 'mycodespace.yaml')));
  assert.deepEqual(await environments.addFromUrl(`${HOST}/Environment`, root), environment);
  assert.equal(saved.length, 1);
});

test('reuses the manifest clone of a forgotten environment', async () => {
  const { environment } = await setUp();
  await environments.forget(environment.id);
  assert.deepEqual(saved, []);
  assert.ok(existsSync(environment.manifestDir));
  assert.deepEqual(await environments.addFromUrl(`${HOST}/environment.git`, root), environment);
});

test('adds an environment from a folder that has a manifest', async () => {
  const folder = join(remotes.dir, 'Meu Ambiente');
  await mkdir(folder);
  await assert.rejects(environments.addFromFolder(folder, root), /There is no mycodespace.yaml/);
  await writeFile(join(folder, 'mycodespace.yaml'), 'version: 1\nname: x\n');
  const environment = await environments.addFromFolder(folder, root);
  assert.equal(environment.id, 'meu-ambiente');
  assert.equal(environment.manifestDir, folder);
});

test('clones a project on the branch of the manifest', async () => {
  const { environment, orders } = await setUp();
  assert.equal((await environments.cloneState(environment, orders)).kind, 'missing');
  const progress: string[] = [];
  await environments.cloneProject(environment, orders, { onProgress: (line) => progress.push(line) });
  assert.equal((await environments.cloneState(environment, orders)).kind, 'cloned');
  assert.equal(git(['branch', '--show-current'], join(environment.dir, orders.id)), 'develop');
  assert.ok(progress.length > 0);
  await assert.rejects(environments.cloneProject(environment, orders), /already exists and is not empty/);
});

test('leaves nothing behind when a clone fails or is cancelled', async () => {
  const { environment, orders } = await setUp();
  const before = await readdir(environment.dir);
  const missing = { ...orders, repo: `${HOST}/nowhere.git` };
  await assert.rejects(environments.cloneProject(environment, missing), /Git failed: fatal:/);
  await assert.rejects(
    environments.cloneProject(environment, orders, { signal: AbortSignal.abort() }),
    CancelledError,
  );
  const controller = new AbortController();
  const running = clone(orders.repo, join(environment.dir, orders.id), { signal: controller.signal });
  setTimeout(() => controller.abort(), 15);
  await running.catch((error) => assert.ok(error instanceof CancelledError));
  await rm(join(environment.dir, orders.id), { recursive: true, force: true });
  assert.deepEqual(await readdir(environment.dir), before);
});

test('links only a clone of the same repository', async () => {
  const { environment, orders, web } = await setUp();
  const existing = join(remotes.dir, 'my orders');
  git(['clone', '-q', orders.repo, existing]);

  await assert.rejects(environments.linkProject(environment.id, web, existing), /not the one in the manifest/);
  await assert.rejects(environments.linkProject(environment.id, orders, remotes.dir), /not a git repository/);
  await environments.linkProject(environment.id, orders, existing);
  assert.deepEqual(await environments.cloneState(saved[0]!, orders), { kind: 'cloned', dir: existing });

  await environments.unlinkProject(environment.id, orders.id);
  assert.equal((await environments.cloneState(saved[0]!, orders)).kind, 'missing');
  assert.ok(existsSync(existing));
});

test('explains a folder that does not hold the expected repository', async () => {
  const { environment, orders } = await setUp();
  const dir = join(environment.dir, orders.id);
  await mkdir(dir);
  await writeFile(join(dir, 'notes.txt'), 'x');
  assert.equal((await environments.cloneState(environment, orders)).kind, 'error');
  const broken = { ...environment, links: { [orders.id]: join(remotes.dir, 'gone') } };
  assert.equal((await environments.cloneState(broken, orders)).kind, 'error');
});

test('reports a missing manifest instead of failing', async () => {
  const { environment } = await setUp();
  await rm(join(environment.manifestDir, 'mycodespace.yaml'));
  const { manifest, issues } = await environments.readManifest(environment);
  assert.equal(manifest, undefined);
  assert.equal(issues.length, 1);
});
