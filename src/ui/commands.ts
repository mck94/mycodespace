import { homedir } from 'node:os';
import { join } from 'node:path';
import * as vscode from 'vscode';
import { isSamePath, type Environment, type Environments } from '../core/environments.ts';
import { CancelledError, pullFastForward } from '../core/git.ts';
import { MANIFEST_FILE } from '../core/manifest.ts';
import { checkRepoUrl } from '../core/repoUrl.ts';
import { UserError, text } from '../core/text.ts';
import { arrangeFolders, readFolders, writeFolders, type Folder } from '../core/workspaceFile.ts';
import { PREFIX } from './ids.ts';
import { report, withProgress } from './messages.ts';
import type { ProjectTree } from './projectTree.ts';
import { workspaceFileOf, type ProjectEntry, type Session } from './session.ts';

const { t } = vscode.l10n;

/** Tree items pass their node. Tests and other callers may pass the project's id. */
type Target = string | { entry: ProjectEntry } | undefined;

export class Commands {
  private readonly environments: Environments;
  private readonly session: Session;
  private readonly tree: ProjectTree;
  private readonly log: vscode.LogOutputChannel;

  constructor(environments: Environments, session: Session, tree: ProjectTree, log: vscode.LogOutputChannel) {
    this.environments = environments;
    this.session = session;
    this.tree = tree;
    this.log = log;
  }

  register(): vscode.Disposable[] {
    const handlers: Record<string, (argument?: never) => Promise<void>> = {
      addEnvironment: (source?: string) => this.addEnvironment(source),
      switchEnvironment: (id?: string) => this.switchEnvironment(id),
      forgetEnvironment: () => this.forgetEnvironment(),
      updateManifest: () => this.updateManifest(),
      openManifest: () => this.openManifest(),
      refresh: () => this.session.refresh(),
      filter: () => this.tree.askFilter(),
      clearFilter: async () => this.tree.setFilter(''),
      cloneRequired: () => this.cloneRequired(),
      chooseOpenProjects: () => this.chooseOpenProjects(),
      cloneProject: (target?: Target) => this.cloneProject(target),
      linkProject: (target?: Target) => this.linkProject(target),
      unlinkProject: (target?: Target) => this.unlinkProject(target),
      openProject: (target?: Target) => this.openProject(target),
      closeProject: (target?: Target) => this.closeProject(target),
    };
    return Object.entries(handlers).map(([name, run]) =>
      vscode.commands.registerCommand(`${PREFIX}.${name}`, (argument) =>
        report(this.log, () => run(argument as never)),
      ),
    );
  }

  private async addEnvironment(given?: string): Promise<void> {
    const source = typeof given === 'string' ? given : await this.askSource();
    if (!source) return;
    const root = await this.rootFolder();
    if (!root) return;

    const environment = checkRepoUrl(source)
      ? await this.environments.addFromFolder(source, root)
      : await withProgress(t('Adding environment'), (options) =>
          this.environments.addFromUrl(source, root, options),
        );
    await this.switchTo(environment);
    void this.offerRequired();
  }

  private async askSource(): Promise<string | undefined> {
    const fromGit = t('Git repository URL');
    const fromFolder = t('Folder on this computer');
    const kind = await vscode.window.showQuickPick([fromGit, fromFolder], {
      placeHolder: t('Where is the manifest?'),
    });
    if (kind === fromFolder) return pickFolder(t('Use This Folder'));
    if (kind !== fromGit) return undefined;
    const url = await vscode.window.showInputBox({
      prompt: t('URL of the repository that holds {0}', MANIFEST_FILE),
      placeHolder: 'https://example.com/team/environment.git',
      ignoreFocusOut: true,
      validateInput: (value) => {
        switch (checkRepoUrl(value.trim())) {
          case 'credentials':
            return t('Repository URLs must not contain credentials.');
          case 'unsupported':
            return t('Repository URLs must use https or ssh.');
          default:
            return undefined;
        }
      },
    });
    return url?.trim();
  }

  /** Asked once, then kept in the settings. */
  private async rootFolder(): Promise<string | undefined> {
    const configuration = vscode.workspace.getConfiguration(PREFIX);
    const configured = configuration.get<string>('rootFolder')?.trim();
    if (configured) return configured.replace(/^~(?=$|[\\/])/, homedir());

    const choose = t('Choose Folder');
    const answer = await vscode.window.showInformationMessage(
      t('Choose the folder where environments will be kept.'),
      { modal: true, detail: t('Each environment gets its own subfolder. You can change this in the settings.') },
      choose,
    );
    if (answer !== choose) return undefined;
    const folder = await pickFolder(t('Keep Environments Here'));
    if (folder) await configuration.update('rootFolder', folder, vscode.ConfigurationTarget.Global);
    return folder;
  }

  private async switchEnvironment(id?: string): Promise<void> {
    const environment =
      typeof id === 'string'
        ? this.environments.get(id)
        : await this.pickEnvironment(t('Choose the environment for this window'));
    if (environment) await this.switchTo(environment);
  }

  private async switchTo(environment: Environment): Promise<void> {
    await this.session.activate(environment.id);
    if (this.session.environment?.id === environment.id) return;
    // This window belongs to another environment's workspace file, which wins.
    await this.openWorkspace(environment, await this.foldersFor(environment, []));
  }

  private async forgetEnvironment(): Promise<void> {
    const environment = await this.pickEnvironment(t('Choose the environment to forget'));
    if (!environment) return;
    const forget = t('Forget');
    const answer = await vscode.window.showWarningMessage(
      t('Forget the environment {0}?', environment.id),
      { modal: true, detail: t('No files are deleted. Everything stays in {0}.', environment.dir) },
      forget,
    );
    if (answer !== forget) return;
    await this.environments.forget(environment.id);
    await this.session.refresh();
  }

  private async pickEnvironment(placeHolder: string): Promise<Environment | undefined> {
    const items = this.environments.list().map((environment) => ({
      label: environment.id,
      description: environment.id === this.session.environment?.id ? t('active') : undefined,
      detail: environment.manifestDir,
      environment,
    }));
    return (await vscode.window.showQuickPick(items, { placeHolder }))?.environment;
  }

  private async updateManifest(): Promise<void> {
    const environment = this.requireEnvironment();
    await withProgress(t('Updating manifest'), ({ signal }) => pullFastForward(environment.manifestDir, signal));
    await this.session.refresh();
  }

  private async openManifest(): Promise<void> {
    const file = join(this.requireEnvironment().manifestDir, MANIFEST_FILE);
    await vscode.window.showTextDocument(vscode.Uri.file(file));
  }

  private async offerRequired(): Promise<void> {
    const missing = this.missingRequired();
    if (missing.length === 0) return;
    const clone = t('Clone Them');
    const answer = await vscode.window.showInformationMessage(
      t('This environment has required projects to clone: {0}', names(missing)),
      clone,
    );
    if (answer === clone) await report(this.log, () => this.cloneAll(missing));
  }

  private async cloneRequired(): Promise<void> {
    this.requireEnvironment();
    const missing = this.missingRequired();
    if (missing.length === 0) {
      void vscode.window.showInformationMessage(t('Every required project is already cloned.'));
      return;
    }
    await this.cloneAll(missing);
  }

  private missingRequired(): ProjectEntry[] {
    return this.session.projects.filter(({ project, state }) => project.required && state.kind === 'missing');
  }

  private async cloneProject(target: Target): Promise<void> {
    const entry = this.requireEntry(target);
    await this.cloneAll([entry]);
  }

  /** One failure does not stop the others. Cancelling does. */
  private async cloneAll(entries: ProjectEntry[]): Promise<void> {
    const environment = this.requireEnvironment();
    const cloned: ProjectEntry[] = [];
    try {
      for (const entry of entries) {
        await report(this.log, async () => {
          try {
            await withProgress(t('Cloning {0}', entry.project.name), (options) =>
              this.environments.cloneProject(environment, entry.project, options),
            );
            cloned.push(entry);
          } catch (error) {
            if (error instanceof CancelledError) entries = [];
            throw error;
          }
        });
        if (entries.length === 0) break;
      }
    } finally {
      await this.session.refresh();
    }
    if (cloned.length > 0) void this.offerOpen(cloned);
  }

  private async offerOpen(entries: ProjectEntry[]): Promise<void> {
    const open = t('Open in Workspace');
    const answer = await vscode.window.showInformationMessage(t('Cloned: {0}', names(entries)), open);
    if (answer !== open) return;
    const ids = entries.map(({ project }) => project.id);
    await report(this.log, () => this.openIds([...this.openProjectIds(), ...ids]));
  }

  private async linkProject(target: Target): Promise<void> {
    const { project } = this.requireEntry(target);
    const folder = await pickFolder(t('Link This Clone'));
    if (!folder) return;
    await this.environments.linkProject(this.requireEnvironment().id, project, folder);
    await this.session.refresh();
  }

  private async unlinkProject(target: Target): Promise<void> {
    const { project } = this.requireEntry(target);
    await this.environments.unlinkProject(this.requireEnvironment().id, project.id);
    await this.session.refresh();
  }

  private async openProject(target: Target): Promise<void> {
    const { project } = this.requireEntry(target);
    await this.openIds([...this.openProjectIds(), project.id]);
  }

  private async closeProject(target: Target): Promise<void> {
    const { project } = this.requireEntry(target);
    await this.openIds(this.openProjectIds().filter((id) => id !== project.id));
  }

  private async chooseOpenProjects(): Promise<void> {
    this.requireEnvironment();
    const items = this.session.projects
      .filter(({ state }) => state.kind === 'cloned')
      .map(({ project, open }) => ({
        label: project.name,
        description: project.tags.join(' · '),
        picked: open,
        id: project.id,
      }));
    if (items.length === 0) {
      void vscode.window.showInformationMessage(t('Clone a project first.'));
      return;
    }
    const chosen = await vscode.window.showQuickPick(items, {
      canPickMany: true,
      placeHolder: t('Choose the projects to keep open'),
    });
    if (chosen) await this.openIds(chosen.map(({ id }) => id));
  }

  private openProjectIds(): string[] {
    return this.session.projects.filter(({ open }) => open).map(({ project }) => project.id);
  }

  private async openIds(ids: string[]): Promise<void> {
    const environment = this.requireEnvironment();
    const selected = this.session.projects
      .filter(({ project, state }) => ids.includes(project.id) && state.kind === 'cloned')
      .map(({ project, state }) => ({ name: project.name, path: state.dir }));
    await this.openWorkspace(environment, await this.foldersFor(environment, selected));
  }

  private async foldersFor(environment: Environment, selected: Folder[]): Promise<Folder[]> {
    const { manifest } = await this.environments.readManifest(environment);
    const file = workspaceFileOf(environment);
    const isCurrent = isCurrentWorkspace(file);
    const current = isCurrent ? currentFolders() : await readFolders(file);
    const managed = (manifest?.projects ?? []).map((project) => this.environments.projectDir(environment, project));
    // Switching to an environment brings back the projects it had open.
    const reopened =
      isCurrent || this.session.environment?.id === environment.id
        ? []
        : current.filter((folder) => managed.some((path) => isSamePath(path, folder.path)));
    return arrangeFolders(
      current,
      { name: manifest?.name ?? environment.id, path: environment.manifestDir },
      selected.length > 0 ? selected : reopened,
      managed,
    );
  }

  private async openWorkspace(environment: Environment, folders: Folder[]): Promise<void> {
    const file = workspaceFileOf(environment);
    if (isCurrentWorkspace(file)) {
      replaceFolders(folders);
      return;
    }
    await writeFolders(file, folders);
    // Reuse the window only when there is nothing in it to lose.
    const hasContent = !!vscode.workspace.workspaceFolders?.length || vscode.workspace.textDocuments.some((d) => d.isDirty);
    await vscode.commands.executeCommand('vscode.openFolder', vscode.Uri.file(file), { forceNewWindow: hasContent });
  }

  private requireEnvironment(): Environment {
    if (!this.session.environment) throw new UserError(text('Choose an environment first.'));
    return this.session.environment;
  }

  private requireEntry(target: Target): ProjectEntry {
    const id = typeof target === 'string' ? target : target?.entry.project.id;
    const entry = this.session.projects.find(({ project }) => project.id === id);
    if (!entry) throw new UserError(text('That project is no longer in the manifest.'));
    return entry;
  }
}

function isCurrentWorkspace(file: string): boolean {
  const current = vscode.workspace.workspaceFile;
  return current?.scheme === 'file' && isSamePath(current.fsPath, file);
}

function currentFolders(): Folder[] {
  return (vscode.workspace.workspaceFolders ?? []).map(({ name, uri }) => ({ name, path: uri.fsPath }));
}

/**
 * Changes as few folders as possible: replacing the first one restarts every
 * extension in the window.
 */
function replaceFolders(folders: Folder[]): void {
  const current = currentFolders();
  let start = 0;
  while (
    start < current.length &&
    start < folders.length &&
    isSamePath(current[start]!.path, folders[start]!.path)
  ) {
    start++;
  }
  if (start === current.length && start === folders.length) return;
  vscode.workspace.updateWorkspaceFolders(
    start,
    current.length - start,
    ...folders.slice(start).map(({ name, path }) => ({ name, uri: vscode.Uri.file(path) })),
  );
}

async function pickFolder(openLabel: string): Promise<string | undefined> {
  const picked = await vscode.window.showOpenDialog({
    canSelectFiles: false,
    canSelectFolders: true,
    openLabel,
  });
  return picked?.[0]?.fsPath;
}

function names(entries: ProjectEntry[]): string {
  return entries.map(({ project }) => project.name).join(', ');
}
