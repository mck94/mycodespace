import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, relative, resolve } from 'node:path';
import { applyEdits, modify, parse, type ParseError } from 'jsonc-parser';
import { isSamePath } from './environments.ts';
import { UserError, text } from './text.ts';

export interface Folder {
  path: string;
  name?: string;
}

/**
 * The manifest goes first, because some agents only read configuration from the
 * first folder. Folders the developer added by hand stay, at the end.
 */
export function arrangeFolders(
  current: Folder[],
  manifest: Folder,
  selected: Folder[],
  managedPaths: string[],
): Folder[] {
  const managed = [manifest.path, ...managedPaths];
  const own = current.filter((folder) => !managed.some((path) => isSamePath(path, folder.path)));
  return [manifest, ...selected, ...own];
}

/** Absolute folders of a workspace file, or none when it does not exist yet. */
export async function readFolders(file: string): Promise<Folder[]> {
  if (!existsSync(file)) return [];
  const { folders } = parseWorkspace(await readFile(file, 'utf8'), file);
  return folders.map((folder) => ({ ...folder, path: resolve(dirname(file), folder.path) }));
}

/** Replaces only the folders, keeping the developer's settings and comments. */
export async function writeFolders(file: string, folders: Folder[]): Promise<void> {
  const source = existsSync(file) ? await readFile(file, 'utf8') : '{}';
  parseWorkspace(source, file);
  const value = folders.map(({ name, path }) => ({ ...(name ? { name } : {}), path: portable(dirname(file), path) }));
  const edits = modify(source, ['folders'], value, {
    formattingOptions: { insertSpaces: true, tabSize: 2, eol: '\n' },
  });
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, applyEdits(source, edits), 'utf8');
}

function parseWorkspace(source: string, file: string): { folders: Folder[] } {
  const errors: ParseError[] = [];
  const value = parse(source, errors, { allowTrailingComma: true }) as { folders?: unknown } | undefined;
  if (errors.length > 0 || typeof value !== 'object' || value === null) {
    throw new UserError(text('The workspace file {0} is not valid.', file));
  }
  const folders = Array.isArray(value.folders) ? value.folders : [];
  return { folders: folders.filter((folder): folder is Folder => typeof folder?.path === 'string') };
}

function portable(base: string, path: string): string {
  const result = relative(base, path);
  return isAbsolute(result) ? path : result.replaceAll('\\', '/') || '.';
}
