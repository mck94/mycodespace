import { join } from 'node:path';
import * as vscode from 'vscode';
import { Environments, type Environment } from './core/environments.ts';
import { MANIFEST_FILE } from './core/manifest.ts';
import { Commands } from './ui/commands.ts';
import { PREFIX, PRODUCT } from './ui/ids.ts';
import { report, translate } from './ui/messages.ts';
import { ProjectTree } from './ui/projectTree.ts';
import { Session } from './ui/session.ts';

const ENVIRONMENTS_KEY = 'environments';

export async function activate(context: vscode.ExtensionContext): Promise<{ session: Session }> {
  const log = vscode.window.createOutputChannel(PRODUCT, { log: true });
  const environments = new Environments({
    load: () => context.globalState.get<Environment[]>(ENVIRONMENTS_KEY, []),
    save: async (value) => context.globalState.update(ENVIRONMENTS_KEY, value),
  });
  const session = new Session(environments, context.workspaceState);
  const tree = new ProjectTree(session);
  const diagnostics = vscode.languages.createDiagnosticCollection(PREFIX);
  const watcher = new ManifestWatcher(() => void report(log, () => session.refresh()));

  context.subscriptions.push(
    log,
    session,
    tree,
    diagnostics,
    watcher,
    ...new Commands(environments, session, tree, log).register(),
    session.onDidChange(() => {
      showIssues(session, diagnostics);
      watcher.watch(session.environment?.manifestDir);
    }),
    vscode.workspace.onDidChangeWorkspaceFolders(() => void report(log, () => session.refresh())),
  );

  await report(log, () => session.refresh());
  return { session };
}

function showIssues(session: Session, diagnostics: vscode.DiagnosticCollection): void {
  diagnostics.clear();
  if (!session.environment) return;
  diagnostics.set(
    vscode.Uri.file(join(session.environment.manifestDir, MANIFEST_FILE)),
    session.issues.map(({ severity, text, line }) => {
      const range = new vscode.Range(line - 1, 0, line - 1, Number.MAX_SAFE_INTEGER);
      const level = severity === 'error' ? vscode.DiagnosticSeverity.Error : vscode.DiagnosticSeverity.Warning;
      const diagnostic = new vscode.Diagnostic(range, translate(text), level);
      diagnostic.source = PRODUCT;
      return diagnostic;
    }),
  );
}

class ManifestWatcher implements vscode.Disposable {
  private dir: string | undefined;
  private watcher: vscode.FileSystemWatcher | undefined;
  private readonly changed: () => void;

  constructor(changed: () => void) {
    this.changed = changed;
  }

  watch(dir: string | undefined): void {
    if (dir === this.dir) return;
    this.dispose();
    this.dir = dir;
    if (!dir) return;
    this.watcher = vscode.workspace.createFileSystemWatcher(
      new vscode.RelativePattern(vscode.Uri.file(dir), MANIFEST_FILE),
    );
    this.watcher.onDidChange(this.changed);
    this.watcher.onDidCreate(this.changed);
    this.watcher.onDidDelete(this.changed);
  }

  dispose(): void {
    this.watcher?.dispose();
    this.watcher = undefined;
  }
}
