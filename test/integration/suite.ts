import assert from 'node:assert/strict';
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import * as vscode from 'vscode';
import type { Session } from '../../src/ui/session.ts';

/**
 * Runs in two launches: first in an empty window, then in the workspace file that
 * opening a project wrote.
 */
export async function run(): Promise<void> {
  const half = vscode.workspace.workspaceFile ? 'workspace' : 'empty';
  try {
    const extension = vscode.extensions.getExtension<{ session: Session }>('mck94.mycodespace');
    const { session } = await extension!.activate();
    await (half === 'empty' ? emptyWindow(session) : environmentWindow(session));
    note(`done: ${half}`);
  } catch (error) {
    note(`failed: ${half}: ${error instanceof Error ? error.stack : error}`);
    throw error;
  }
}

async function emptyWindow(session: Session): Promise<void> {
  assert.equal(session.environment, undefined);

  await command('addEnvironment', `${process.env['TEST_HOST']}/environment.git`);
  assert.equal(session.manifest?.name, 'Example Shop');
  assert.deepEqual(states(session), { 'orders-api': 'missing', web: 'missing' });
  note('added environment');

  await command('cloneProject', 'orders-api');
  assert.deepEqual(states(session), { 'orders-api': 'cloned', web: 'missing' });
  note('cloned project');

  const manifest = join(session.environment!.manifestDir, 'mycodespace.yaml');
  const original = readFileSync(manifest, 'utf8');
  await writeFile(manifest, original.replace('id: web', 'id: Web'));
  await until(() => session.issues.length === 1, 'the manifest error');
  const problems = vscode.languages.getDiagnostics(vscode.Uri.file(manifest));
  assert.equal(problems[0]?.range.start.line, 9);
  await writeFile(manifest, original);
  await until(() => session.projects.length === 2, 'the repaired manifest');
  note('noticed manifest changes');

  note('done: empty');
  await command('openProject', 'orders-api');
  await new Promise(() => {}); // The window is about to be replaced.
}

async function environmentWindow(session: Session): Promise<void> {
  // Test runs do not keep global state, so the environment is added again.
  // That must find the existing clone instead of making another.
  await command('addEnvironment', `${process.env['TEST_HOST']}/environment.git`);
  assert.equal(session.environment?.id, 'environment');
  assert.deepEqual(folders(), ['Example Shop', 'Orders API']);
  assert.deepEqual(states(session), { 'orders-api': 'open', web: 'missing' });
  note('reopened as a workspace, manifest first');

  await command('cloneProject', 'web');
  await command('openProject', 'web');
  await until(() => states(session)['web'] === 'open', 'the second project');
  assert.deepEqual(folders(), ['Example Shop', 'Orders API', 'Web Store']);

  const orders = session.projects[0]!.state.dir;
  await command('closeProject', 'orders-api');
  await until(() => states(session)['orders-api'] === 'cloned', 'the first project to close');
  assert.deepEqual(folders(), ['Example Shop', 'Web Store']);
  assert.ok(existsSync(join(orders, 'README.md')));
  note('opened and closed projects without touching files');
}

function command(name: string, argument: string): Thenable<unknown> {
  return vscode.commands.executeCommand(`mycodespace.${name}`, argument);
}

function states(session: Session): Record<string, string> {
  return Object.fromEntries(
    session.projects.map(({ project, state, open }) => [project.id, open ? 'open' : state.kind]),
  );
}

function folders(): string[] {
  return (vscode.workspace.workspaceFolders ?? []).map((folder) => folder.name);
}

async function until(condition: () => boolean, what: string): Promise<void> {
  for (let attempt = 0; attempt < 100; attempt++) {
    if (condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Timed out waiting for ${what}`);
}

function note(line: string): void {
  appendFileSync(process.env['TEST_REPORT']!, `${line}\n`);
}
