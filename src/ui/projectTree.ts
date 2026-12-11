import { join } from 'node:path';
import * as vscode from 'vscode';
import { MANIFEST_FILE, type Issue } from '../core/manifest.ts';
import { PREFIX, VIEW } from './ids.ts';
import { translate } from './messages.ts';
import { setContext, type ProjectEntry, type Session } from './session.ts';

type Node = { issue: Issue } | { entry: ProjectEntry };

const { t } = vscode.l10n;

export class ProjectTree implements vscode.TreeDataProvider<Node>, vscode.Disposable {
  private readonly changed = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this.changed.event;
  private readonly view: vscode.TreeView<Node>;
  private readonly session: Session;
  private readonly subscription: vscode.Disposable;
  private filter = '';

  constructor(session: Session) {
    this.session = session;
    this.view = vscode.window.createTreeView(VIEW, { treeDataProvider: this });
    this.subscription = session.onDidChange(() => this.update());
  }

  async askFilter(): Promise<void> {
    const value = await vscode.window.showInputBox({
      prompt: t('Show only projects whose name or tags contain this text'),
      value: this.filter,
    });
    if (value !== undefined) this.setFilter(value);
  }

  setFilter(value: string): void {
    this.filter = value.trim();
    void setContext('filtered', this.filter !== '');
    this.update();
  }

  getChildren(parent?: Node): Node[] {
    if (parent) return [];
    const issues = this.session.issues.filter((issue) => issue.severity === 'error');
    const entries = this.session.projects.filter((entry) => matches(entry, this.filter));
    return [...issues.map((issue) => ({ issue })), ...entries.map((entry) => ({ entry }))];
  }

  getTreeItem(node: Node): vscode.TreeItem {
    return 'issue' in node ? this.issueItem(node.issue) : projectItem(node.entry);
  }

  dispose(): void {
    this.subscription.dispose();
    this.view.dispose();
    this.changed.dispose();
  }

  private update(): void {
    this.view.description = this.session.manifest?.name ?? this.session.environment?.id;
    this.view.message = this.filter ? t('Filter: {0}', this.filter) : undefined;
    this.changed.fire();
  }

  private issueItem(issue: Issue): vscode.TreeItem {
    const item = new vscode.TreeItem(translate(issue.text));
    item.description = t('line {0}', issue.line);
    item.tooltip = translate(issue.text);
    item.iconPath = new vscode.ThemeIcon('error', new vscode.ThemeColor('list.errorForeground'));
    const file = join(this.session.environment?.manifestDir ?? '', MANIFEST_FILE);
    const position = new vscode.Position(issue.line - 1, 0);
    item.command = {
      command: 'vscode.open',
      title: t('Open Manifest'),
      arguments: [vscode.Uri.file(file), { selection: new vscode.Range(position, position) }],
    };
    return item;
  }
}

function matches({ project }: ProjectEntry, filter: string): boolean {
  const wanted = filter.toLowerCase();
  return [project.name, project.id, ...project.tags].some((value) => value.toLowerCase().includes(wanted));
}

function projectItem({ project, state, linked, open }: ProjectEntry): vscode.TreeItem {
  const kind = open ? 'open' : state.kind;
  const { label, icon } = appearance(kind);
  const item = new vscode.TreeItem(project.name);
  item.id = `${PREFIX}.project.${project.id}`;
  item.iconPath = icon;
  item.contextValue = `project.${kind}${linked ? '.linked' : ''}`;
  item.description = [label, project.required ? t('required') : '', ...project.tags].filter(Boolean).join(' · ');
  // Plain text on purpose: the manifest must not be able to add links or markup.
  item.tooltip = [
    project.name,
    project.description,
    state.kind === 'error' ? translate(state.text) : label,
    state.kind === 'missing' ? project.repo : state.dir,
  ]
    .filter(Boolean)
    .join('\n');
  item.accessibilityInformation = { label: `${project.name}, ${item.description}` };
  return item;
}

function appearance(kind: 'open' | ProjectEntry['state']['kind']): { label: string; icon: vscode.ThemeIcon } {
  switch (kind) {
    case 'open':
      return { label: t('open'), icon: new vscode.ThemeIcon('folder-opened', new vscode.ThemeColor('charts.green')) };
    case 'cloned':
      return { label: t('cloned'), icon: new vscode.ThemeIcon('folder') };
    case 'missing':
      return { label: t('not cloned'), icon: new vscode.ThemeIcon('cloud') };
    case 'error':
      return {
        label: t('needs attention'),
        icon: new vscode.ThemeIcon('warning', new vscode.ThemeColor('list.warningForeground')),
      };
  }
}
