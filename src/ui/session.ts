import { join } from 'node:path';
import * as vscode from 'vscode';
import {
  isSamePath,
  type CloneState,
  type Environment,
  type Environments,
} from '../core/environments.ts';
import type { Issue, Manifest, Project } from '../core/manifest.ts';
import { PREFIX } from './ids.ts';

export interface ProjectEntry {
  project: Project;
  state: CloneState;
  linked: boolean;
  open: boolean;
}

const ACTIVE_KEY = 'activeEnvironment';
const CONCURRENCY = 8;

/** The active environment of this window, as last read from disk. */
export class Session implements vscode.Disposable {
  environment: Environment | undefined;
  manifest: Manifest | undefined;
  issues: Issue[] = [];
  projects: ProjectEntry[] = [];

  private readonly changed = new vscode.EventEmitter<void>();
  readonly onDidChange = this.changed.event;
  private reading: Promise<void> | undefined;
  private again = false;
  private readonly environments: Environments;
  private readonly memory: vscode.Memento;

  constructor(environments: Environments, memory: vscode.Memento) {
    this.environments = environments;
    this.memory = memory;
  }

  async activate(id: string | undefined): Promise<void> {
    await this.memory.update(ACTIVE_KEY, id);
    await this.refresh();
  }

  /** Reads everything again. Calls made meanwhile share one extra pass. */
  refresh(): Promise<void> {
    if (this.reading) {
      this.again = true;
      return this.reading;
    }
    this.reading = (async () => {
      try {
        do {
          this.again = false;
          await this.read();
        } while (this.again);
      } finally {
        this.reading = undefined;
      }
    })();
    return this.reading;
  }

  dispose(): void {
    this.changed.dispose();
  }

  private async read(): Promise<void> {
    const environment = this.resolveActive();
    const { manifest, issues } = environment
      ? await this.environments.readManifest(environment)
      : { manifest: undefined, issues: [] };
    const projects =
      environment && manifest
        ? await mapLimited(manifest.projects, (project) => this.entry(environment, project))
        : [];

    Object.assign(this, { environment, manifest, issues, projects });
    await Promise.all([
      setContext('hasEnvironments', this.environments.list().length > 0),
      setContext('active', !!environment),
      setContext('ready', !!manifest),
    ]);
    this.changed.fire();
  }

  /** A window opened from an environment's workspace file always shows that environment. */
  private resolveActive(): Environment | undefined {
    const all = this.environments.list();
    const file = vscode.workspace.workspaceFile;
    const fromFile =
      file?.scheme === 'file'
        ? all.find((environment) => isSamePath(workspaceFileOf(environment), file.fsPath))
        : undefined;
    return fromFile ?? all.find((environment) => environment.id === this.memory.get(ACTIVE_KEY));
  }

  private async entry(environment: Environment, project: Project): Promise<ProjectEntry> {
    const state = await this.environments.cloneState(environment, project);
    return {
      project,
      state,
      linked: project.id in environment.links,
      open: state.kind === 'cloned' && isOpen(state.dir),
    };
  }
}

export function workspaceFileOf(environment: Environment): string {
  return join(environment.dir, `${environment.id}.code-workspace`);
}

export function setContext(key: string, value: unknown): Thenable<unknown> {
  return vscode.commands.executeCommand('setContext', `${PREFIX}.${key}`, value);
}

function isOpen(dir: string): boolean {
  return (vscode.workspace.workspaceFolders ?? []).some(
    (folder) => folder.uri.scheme === 'file' && isSamePath(folder.uri.fsPath, dir),
  );
}

async function mapLimited<T, R>(items: T[], run: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await run(items[index]!);
    }
  };
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  return results;
}
