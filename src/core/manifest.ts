import { LineCounter, isMap, isScalar, isSeq, parseDocument, type Node, type YAMLMap } from 'yaml';
import { checkRepoUrl } from './repoUrl.ts';
import { text, type Text } from './text.ts';

export const MANIFEST_FILE = 'mycodespace.yaml';
const SUPPORTED_VERSION = 1;

export interface DocsSource {
  name?: string;
  /** Absent when the documentation lives in the project's own repository. */
  repo?: string;
  path: string;
}

export interface Project {
  id: string;
  name: string;
  description?: string;
  repo: string;
  branch?: string;
  required: boolean;
  type?: string;
  solution?: string;
  tags: string[];
  docs: DocsSource[];
}

export interface Manifest {
  name: string;
  context: { location: 'manifest' | 'project'; path: string };
  docs: DocsSource[];
  projects: Project[];
}

export interface Issue {
  severity: 'error' | 'warning';
  text: Text;
  /** One-based. */
  line: number;
}

export interface ManifestResult {
  /** Absent when there is at least one error. */
  manifest?: Manifest;
  issues: Issue[];
}

export function parseManifest(source: string): ManifestResult {
  const lines = new LineCounter();
  const document = parseDocument(source, { lineCounter: lines });
  const reader = new Reader(lines);

  for (const error of document.errors) {
    reader.report('error', text('Invalid YAML: {0}', error.message.split('\n')[0]!), error.pos[0]);
  }
  if (reader.failed) return { issues: reader.issues };

  const root = document.contents;
  if (!isMap(root)) {
    reader.report('error', text('The manifest must be a list of named fields.'), 0);
    return { issues: reader.issues };
  }

  const manifest = reader.manifest(root);
  return reader.failed ? { issues: reader.issues } : { manifest, issues: reader.issues };
}

/** Relative, inside its repository, and spelled the same way on every system. */
export function isSafeRelativePath(path: string): boolean {
  if (/[\\\u0000-\u001f]/.test(path) || /^\/|^[A-Za-z]:/.test(path)) return false;
  return !path.split('/').includes('..');
}

/** Ids name folders, so Windows device names are out too. */
export function isValidId(id: string): boolean {
  return (
    id.length <= 64 &&
    /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id) &&
    !/^(?:con|prn|aux|nul|com\d|lpt\d)$/.test(id)
  );
}

class Reader {
  readonly issues: Issue[] = [];
  private readonly lines: LineCounter;

  constructor(lines: LineCounter) {
    this.lines = lines;
  }

  get failed(): boolean {
    return this.issues.some((issue) => issue.severity === 'error');
  }

  report(severity: Issue['severity'], value: Text, at: Node | number | null | undefined): void {
    const offset = typeof at === 'number' ? at : (at?.range?.[0] ?? 0);
    this.issues.push({ severity, text: value, line: Math.max(1, this.lines.linePos(offset).line) });
  }

  manifest(map: YAMLMap): Manifest {
    const version = map.get('version');
    if (version !== SUPPORTED_VERSION) {
      const at = (map.get('version', true) as Node | undefined) ?? map;
      this.report(
        'error',
        typeof version === 'number' && version > SUPPORTED_VERSION
          ? text('Manifest version {0} is newer than this extension supports. Update the extension.', String(version))
          : text('The field "{0}" must be {1}.', 'version', String(SUPPORTED_VERSION)),
        at,
      );
      return { name: '', context: { location: 'manifest', path: 'contexts' }, docs: [], projects: [] };
    }

    this.knownFields(map, ['version', 'name', 'context', 'docs', 'projects']);
    const projects = this.maps(map, 'projects').map((item) => ({ item, project: this.project(item) }));
    const seen = new Set<string>();
    for (const { item, project } of projects) {
      if (project.id && seen.has(project.id)) {
        this.report('error', text('The project id "{0}" is used more than once.', project.id), item.get('id', true) as Node);
      }
      seen.add(project.id);
    }

    return {
      name: this.string(map, 'name', true) ?? '',
      context: this.context(map),
      docs: this.maps(map, 'docs').map((item) => this.docs(item, true)),
      projects: projects.map(({ project }) => project),
    };
  }

  private context(parent: YAMLMap): Manifest['context'] {
    const defaults: Manifest['context'] = { location: 'manifest', path: 'contexts' };
    const node = parent.get('context', true) as Node | undefined;
    if (!node || isNull(node)) return defaults;
    if (!isMap(node)) {
      this.report('error', text('The field "{0}" must contain named fields.', 'context'), node);
      return defaults;
    }
    this.knownFields(node, ['location', 'path']);
    const location = this.string(node, 'location') ?? defaults.location;
    if (location !== 'manifest' && location !== 'project') {
      this.report(
        'error',
        text('The field "{0}" must be {1}.', 'location', '"manifest" | "project"'),
        node.get('location', true) as Node,
      );
      return defaults;
    }
    return { location, path: this.path(node, 'path') ?? defaults.path };
  }

  private project(map: YAMLMap): Project {
    this.knownFields(map, [
      'id', 'name', 'description', 'repo', 'branch', 'required', 'type', 'solution', 'tags', 'docs',
    ]);
    const id = this.string(map, 'id', true) ?? '';
    if (id && !isValidId(id)) {
      this.report(
        'error',
        text('The project id "{0}" is not valid. Use lowercase letters, digits and hyphens.', id),
        map.get('id', true) as Node,
      );
    }
    const branch = this.string(map, 'branch');
    if (branch && !/^(?!-)[^\s~^:?*[\\\u0000-\u001f]+$/.test(branch)) {
      this.report('error', text('"{0}" is not a valid branch name.', branch), map.get('branch', true) as Node);
    }
    return {
      id,
      name: this.string(map, 'name') ?? id,
      description: this.string(map, 'description'),
      repo: this.repo(map, true) ?? '',
      branch,
      required: this.boolean(map, 'required'),
      type: this.string(map, 'type'),
      solution: this.path(map, 'solution'),
      tags: this.strings(map, 'tags'),
      docs: this.maps(map, 'docs').map((item) => this.docs(item, false)),
    };
  }

  private docs(map: YAMLMap, repoRequired: boolean): DocsSource {
    this.knownFields(map, ['name', 'repo', 'path']);
    return {
      name: this.string(map, 'name'),
      repo: this.repo(map, repoRequired),
      path: this.path(map, 'path') ?? '.',
    };
  }

  private repo(map: YAMLMap, required: boolean): string | undefined {
    const url = this.string(map, 'repo', required);
    if (!url) return undefined;
    const problem = checkRepoUrl(url);
    const node = map.get('repo', true) as Node;
    // The URL is left out of the message: it may hold the secret we are refusing.
    if (problem === 'credentials') {
      this.report('error', text('Repository URLs must not contain credentials.'), node);
    } else if (problem) {
      this.report('error', text('Repository URLs must use https or ssh.'), node);
    }
    return url;
  }

  private path(map: YAMLMap, key: string): string | undefined {
    const value = this.string(map, key);
    if (value !== undefined && !isSafeRelativePath(value)) {
      this.report(
        'error',
        text('"{0}" must be a relative path with forward slashes that stays inside its repository.', value),
        map.get(key, true) as Node,
      );
    }
    return value;
  }

  private string(map: YAMLMap, key: string, required = false): string | undefined {
    const node = map.get(key, true) as Node | undefined;
    if (!node || isNull(node)) {
      if (required) this.report('error', text('The field "{0}" is missing.', key), node ?? map);
      return undefined;
    }
    if (!isScalar(node) || typeof node.value !== 'string' || !node.value.trim()) {
      this.report('error', text('The field "{0}" must be text.', key), node);
      return undefined;
    }
    return node.value.trim();
  }

  private boolean(map: YAMLMap, key: string): boolean {
    const node = map.get(key, true) as Node | undefined;
    if (!node || isNull(node)) return false;
    if (isScalar(node) && typeof node.value === 'boolean') return node.value;
    this.report('error', text('The field "{0}" must be {1}.', key, 'true | false'), node);
    return false;
  }

  private strings(map: YAMLMap, key: string): string[] {
    return this.list(map, key).flatMap((node) => {
      if (isScalar(node) && typeof node.value === 'string') return [node.value];
      this.report('error', text('Every item of "{0}" must be text.', key), node);
      return [];
    });
  }

  private maps(map: YAMLMap, key: string): YAMLMap[] {
    return this.list(map, key).flatMap((node) => {
      if (isMap(node)) return [node];
      this.report('error', text('Every item of "{0}" must contain named fields.', key), node);
      return [];
    });
  }

  private list(map: YAMLMap, key: string): Node[] {
    const node = map.get(key, true) as Node | undefined;
    if (!node || isNull(node)) return [];
    if (isSeq(node)) return node.items as Node[];
    this.report('error', text('The field "{0}" must be a list.', key), node);
    return [];
  }

  private knownFields(map: YAMLMap, known: string[]): void {
    for (const { key } of map.items) {
      const name = isScalar(key) ? String(key.value) : '';
      if (!known.includes(name)) this.report('warning', text('Unknown field "{0}".', name), key as Node);
    }
  }
}

function isNull(node: Node): boolean {
  return isScalar(node) && node.value === null;
}
