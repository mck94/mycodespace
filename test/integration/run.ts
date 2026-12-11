import { existsSync } from 'node:fs';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { runTests } from '@vscode/test-electron';
import { createRemotes } from '../support/remotes.ts';

// Set VSCODE_PATH to use an installed VS Code instead of downloading one.
const project = join(import.meta.dirname, '..', '..');
const remotes = await createRemotes();
const userData = join(remotes.dir, 'user-data');
const report = join(remotes.dir, 'report.txt');
await mkdir(join(userData, 'User'), { recursive: true });
await writeFile(
  join(userData, 'User', 'settings.json'),
  JSON.stringify({
    'mycodespace.rootFolder': join(remotes.dir, 'root'),
    'telemetry.telemetryLevel': 'off',
    'update.mode': 'none',
    'chat.disableAIFeatures': true,
  }),
);

const launch = (...args: string[]) =>
  runTests({
    vscodeExecutablePath: process.env['VSCODE_PATH'],
    extensionDevelopmentPath: project,
    extensionTestsPath: join(project, 'dist', 'test', 'suite.cjs'),
    extensionTestsEnv: { ...remotes.env, TEST_REPORT: report, TEST_HOST: 'https://git.example.com/shop' },
    launchArgs: [
      ...args,
      `--user-data-dir=${userData}`,
      `--extensions-dir=${join(remotes.dir, 'extensions')}`,
      '--disable-workspace-trust',
      '--skip-welcome',
      '--skip-release-notes',
    ],
  });
const reported = async () => (existsSync(report) ? await readFile(report, 'utf8') : '');

try {
  // Opening a project replaces the window, which VS Code treats as a failed test
  // run. The report tells whether everything before that point succeeded.
  await launch().catch(() => {});
  if (!(await reported()).includes('done: empty')) throw new Error('The empty window half failed.');

  // Continues in the workspace file that the extension itself wrote.
  await launch(join(remotes.dir, 'root', 'environment', 'environment.code-workspace'));
  if (!(await reported()).includes('done: workspace')) throw new Error('The workspace half did not finish.');
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  console.log(`\n${await reported()}`);
  await rm(remotes.dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }).catch(() => {});
}
