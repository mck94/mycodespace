import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readdir, rename, rm, rmdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { UserError, text } from './text.ts';

export interface CloneOptions {
  branch?: string;
  signal?: AbortSignal;
  /** Receives git's latest progress line, such as "Receiving objects: 42%". */
  onProgress?: (line: string) => void;
}

/**
 * Clones into a temporary sibling folder and renames it at the end, so an
 * interrupted clone never looks like a finished one.
 */
export async function clone(url: string, target: string, options: CloneOptions = {}): Promise<void> {
  await assertFree(target);
  await mkdir(dirname(target), { recursive: true });
  const partial = `${target}.partial-${randomBytes(4).toString('hex')}`;
  const args = ['clone', '--progress', '--config', 'core.longpaths=true'];
  if (options.branch) args.push('--branch', options.branch);
  args.push('--', url, partial);

  try {
    await run(args, options);
    if (existsSync(target)) await rmdir(target);
    await renameWithRetry(partial, target);
  } catch (error) {
    await rm(partial, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }).catch(() => {});
    throw error;
  }
}

/** Brings a clone up to date only when that cannot lose or merge anything. */
export async function pullFastForward(dir: string, signal?: AbortSignal): Promise<void> {
  await run(['-C', dir, 'pull', '--ff-only'], { signal });
}

/** URLs of every remote, or undefined when the folder is not the root of a repository. */
export async function remoteUrls(dir: string): Promise<string[] | undefined> {
  if (!existsSync(join(dir, '.git'))) return undefined;
  try {
    // Reads the configuration itself: "git remote get-url" would apply URL rewrites.
    const output = await run(['-C', dir, 'config', '--get-regexp', '^remote\\..*\\.url$']);
    return output.split('\n').flatMap((line) => line.trim().split(' ').slice(1, 2));
  } catch (error) {
    if (error instanceof GitError && error.exitCode === 1) return [];
    throw error;
  }
}

export class GitError extends UserError {
  readonly exitCode: number | null;

  constructor(message: string, exitCode: number | null) {
    super(text('Git failed: {0}', message));
    this.exitCode = exitCode;
  }
}

export class CancelledError extends Error {}

async function assertFree(target: string): Promise<void> {
  if (!existsSync(target)) return;
  const entries = await readdir(target).catch(() => ['?']);
  if (entries.length > 0) throw new UserError(text('The folder {0} already exists and is not empty.', target));
}

async function renameWithRetry(from: string, to: string): Promise<void> {
  // Antivirus scanners on Windows briefly lock files that were just written.
  for (let attempt = 1; ; attempt++) {
    try {
      return await rename(from, to);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code ?? '';
      if (attempt === 10 || !['EPERM', 'EACCES', 'EBUSY'].includes(code)) throw error;
      await new Promise((resolve) => setTimeout(resolve, attempt * 100));
    }
  }
}

function run(args: string[], { signal, onProgress }: CloneOptions = {}): Promise<string> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new CancelledError());
    const child = spawn('git', args, {
      // Never a repository: Windows looks for git.exe in the working folder first.
      cwd: homedir(),
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let stdout = '';
    let stderr = '';
    const abort = () => child.kill();
    signal?.addEventListener('abort', abort, { once: true });

    child.stdout.setEncoding('utf8').on('data', (chunk: string) => (stdout += chunk));
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
      stderr = (stderr + chunk).slice(-20_000);
      const line = chunk.split(/[\r\n]+/).filter(Boolean).pop();
      if (line) onProgress?.(line.trim());
    });
    child.on('error', (error: NodeJS.ErrnoException) => {
      signal?.removeEventListener('abort', abort);
      reject(
        error.code === 'ENOENT'
          ? new UserError(text('Git was not found. Install it and restart VS Code.'))
          : error,
      );
    });
    child.on('close', (code) => {
      signal?.removeEventListener('abort', abort);
      if (signal?.aborted) reject(new CancelledError());
      else if (code === 0) resolve(stdout);
      else reject(new GitError(explain(stderr), code));
    });
  });
}

/** Git's own words, without the progress lines that precede them. */
function explain(stderr: string): string {
  const lines = stderr.split(/[\r\n]+/).map((line) => line.trim()).filter(Boolean);
  const start = lines.findIndex((line) => /^(fatal|error|remote: .*(error|denied|not found))/i.test(line));
  return (start >= 0 ? lines.slice(start) : lines.slice(-3)).join(' ') || 'unknown error';
}
