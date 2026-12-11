import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** An invented host. Git is told to find its repositories in a local folder. */
export const HOST = 'https://git.example.com/shop';

export interface Remotes {
  dir: string;
  /** Makes git, and only git, resolve HOST locally. */
  env: Record<string, string>;
}

export function git(args: string[], cwd?: string): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

export async function createRemotes(): Promise<Remotes> {
  const dir = await mkdtemp(join(tmpdir(), 'environment-'));
  const manifest = `version: 1
name: Example Shop
projects:
  - id: orders-api
    name: Orders API
    repo: ${HOST}/orders-api.git
    branch: develop
    required: true
    tags: [backend]
  - id: web
    name: Web Store
    repo: ${HOST}/web.git
    tags: [frontend]
`;
  await createRepo(dir, 'environment', {
    'mycodespace.yaml': manifest,
    'AGENTS.md': '# Example Shop\n',
  });
  await createRepo(dir, 'orders-api', { 'README.md': '# Orders API\n' });
  git(['branch', 'develop'], join(dir, 'remotes', 'orders-api.git'));
  await createRepo(dir, 'web', { 'README.md': '# Web Store\n' });
  return {
    dir,
    env: {
      GIT_CONFIG_COUNT: '1',
      GIT_CONFIG_KEY_0: `url.file:///${join(dir, 'remotes').replaceAll('\\', '/').replace(/^\//, '')}/.insteadOf`,
      GIT_CONFIG_VALUE_0: `${HOST}/`,
    },
  };
}

async function createRepo(dir: string, name: string, files: Record<string, string>): Promise<void> {
  const path = join(dir, 'remotes', `${name}.git`);
  await mkdir(path, { recursive: true });
  git(['init', '-q', '-b', 'main'], path);
  for (const [file, content] of Object.entries(files)) await writeFile(join(path, file), content);
  git(['add', '.'], path);
  git(['-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-q', '-m', 'Initial'], path);
}
