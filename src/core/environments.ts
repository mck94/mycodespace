import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';
import * as git from './git.ts';
import { MANIFEST_FILE, parseManifest, type ManifestResult, type Project } from './manifest.ts';
import { checkRepoUrl, isSameRepo, repoName } from './repoUrl.ts';
import { UserError, text, type Text } from './text.ts';

/** What the extension remembers about an environment. Everything else is read from disk. */
export interface Environment {
  /** Also the name of the environment's folder. */
  id: string;
  /** Folder that holds the projects cloned by the extension. */
  dir: string;
  /** Clone, or the developer's own folder, with the manifest. */
  manifestDir: string;
  /** Clones the developer already had, by project id. */
  links: Record<string, string>;
}

export interface EnvironmentStore {
  load(): Environment[];
  save(environments: Environment[]): Promise<void>;
}

export type CloneState =
  | { kind: 'missing'; dir: string }
  | { kind: 'cloned'; dir: string }
  | { kind: 'error'; dir: string; text: Text };

/** Starts with an underscore, which project ids cannot. */
const MANIFEST_FOLDER = '_manifest';

export class Environments {
  private readonly store: EnvironmentStore;

  constructor(store: EnvironmentStore) {
    this.store = store;
  }

  list(): Environment[] {
    return this.store.load();
  }

  get(id: string): Environment | undefined {
    return this.list().find((environment) => environment.id === id);
  }

  /** Clones the manifest repository, or reuses the clone left by a forgotten environment. */
  async addFromUrl(url: string, root: string, options: git.CloneOptions = {}): Promise<Environment> {
    const problem = checkRepoUrl(url);
    if (problem === 'credentials') throw new UserError(text('Repository URLs must not contain credentials.'));
    if (problem) throw new UserError(text('Repository URLs must use https or ssh.'));

    const known = this.list();
    for (const environment of known) {
      if (await hasRemote(environment.manifestDir, url)) return environment;
    }

    const base = slug(repoName(url));
    for (let suffix = 1; ; suffix++) {
      const id = suffix === 1 ? base : `${base}-${suffix}`;
      const dir = join(root, id);
      const manifestDir = join(dir, MANIFEST_FOLDER);
      if (known.some((environment) => environment.id === id)) continue;
      if (existsSync(manifestDir)) {
        if (!(await hasRemote(manifestDir, url))) continue;
      } else {
        await git.clone(url, manifestDir, options);
      }
      return this.add({ id, dir, manifestDir, links: {} });
    }
  }

  async addFromFolder(folder: string, root: string): Promise<Environment> {
    const manifestDir = resolve(folder);
    if (!existsSync(join(manifestDir, MANIFEST_FILE))) {
      throw new UserError(text('There is no {0} file in {1}.', MANIFEST_FILE, manifestDir));
    }
    const known = this.list();
    const existing = known.find((environment) => isSamePath(environment.manifestDir, manifestDir));
    if (existing) return existing;

    const base = slug(manifestDir.split(/[\\/]/).pop() ?? '');
    let id = base;
    for (let suffix = 2; known.some((environment) => environment.id === id); suffix++) id = `${base}-${suffix}`;
    return this.add({ id, dir: join(root, id), manifestDir, links: {} });
  }

  /** Only forgets: every file stays on disk. */
  async forget(id: string): Promise<void> {
    await this.store.save(this.list().filter((environment) => environment.id !== id));
  }

  async readManifest(environment: Environment): Promise<ManifestResult> {
    const file = join(environment.manifestDir, MANIFEST_FILE);
    try {
      return parseManifest(await readFile(file, 'utf8'));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      const missing = text('There is no {0} file in {1}.', MANIFEST_FILE, environment.manifestDir);
      return { issues: [{ severity: 'error', text: missing, line: 1 }] };
    }
  }

  projectDir(environment: Environment, project: Project): string {
    return environment.links[project.id] ?? join(environment.dir, project.id);
  }

  async cloneState(environment: Environment, project: Project): Promise<CloneState> {
    const dir = this.projectDir(environment, project);
    const linked = project.id in environment.links;
    if (!existsSync(dir)) {
      return linked
        ? { kind: 'error', dir, text: text('The linked folder {0} no longer exists.', dir) }
        : { kind: 'missing', dir };
    }
    try {
      const urls = await git.remoteUrls(dir);
      if (!urls) return { kind: 'error', dir, text: text('The folder {0} is not a git repository.', dir) };
      if (!urls.some((url) => isSameRepo(url, project.repo))) {
        return { kind: 'error', dir, text: text('The repository in {0} is not the one in the manifest.', dir) };
      }
      return { kind: 'cloned', dir };
    } catch (error) {
      if (error instanceof UserError) return { kind: 'error', dir, text: error.text };
      throw error;
    }
  }

  async cloneProject(environment: Environment, project: Project, options: git.CloneOptions = {}): Promise<void> {
    await git.clone(project.repo, join(environment.dir, project.id), { ...options, branch: project.branch });
  }

  async linkProject(environmentId: string, project: Project, folder: string): Promise<void> {
    const dir = resolve(folder);
    const urls = await git.remoteUrls(dir);
    if (!urls) throw new UserError(text('The folder {0} is not a git repository.', dir));
    if (!urls.some((url) => isSameRepo(url, project.repo))) {
      throw new UserError(text('The repository in {0} is not the one in the manifest.', dir));
    }
    await this.updateLinks(environmentId, (links) => ({ ...links, [project.id]: dir }));
  }

  async unlinkProject(environmentId: string, projectId: string): Promise<void> {
    await this.updateLinks(environmentId, ({ [projectId]: _removed, ...links }) => links);
  }

  private async updateLinks(
    id: string,
    change: (links: Record<string, string>) => Record<string, string>,
  ): Promise<void> {
    await this.store.save(
      this.list().map((environment) =>
        environment.id === id ? { ...environment, links: change(environment.links) } : environment,
      ),
    );
  }

  private async add(environment: Environment): Promise<Environment> {
    await this.store.save([...this.list(), environment]);
    return environment;
  }
}

export function isSamePath(a: string, b: string): boolean {
  // relative() already ignores case on Windows.
  return relative(a, b) === '';
}

async function hasRemote(dir: string, url: string): Promise<boolean> {
  const urls = await git.remoteUrls(dir).catch(() => undefined);
  return !!urls?.some((remote) => isSameRepo(remote, url));
}

function slug(name: string): string {
  return (
    name
      .normalize('NFD')
      .toLowerCase()
      .replace(/[̀-ͯ]/g, '')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 50) || 'environment'
  );
}
