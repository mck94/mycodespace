/**
 * Repository URLs come from manifests, which are untrusted input.
 * Only https and ssh are accepted, and never with credentials inside.
 */

export type RepoUrlProblem = 'unsupported' | 'credentials';

interface RepoLocation {
  host: string;
  path: string;
}

const SCP_LIKE = /^(?:([A-Za-z0-9_][\w.-]*)@)?([A-Za-z0-9][\w.-]*):(?!\/\/)([^\s:\\][^\s\\]*)$/;

export function checkRepoUrl(url: string): RepoUrlProblem | undefined {
  if (/[\s\\\u0000-\u001f]/.test(url)) return 'unsupported';

  if (/^(https|ssh):\/\//i.test(url)) {
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      return 'unsupported';
    }
    if (parsed.password) return 'credentials';
    if (!/^[A-Za-z0-9[]/.test(parsed.hostname) || parsed.pathname.length < 2) return 'unsupported';
    if (parsed.protocol === 'https:' && parsed.username && !isHarmlessUser(parsed)) return 'credentials';
    return undefined;
  }

  // A single letter before the colon is a Windows drive, not a host.
  const scp = SCP_LIKE.exec(url);
  return scp && scp[2]!.length > 1 ? undefined : 'unsupported';
}

/**
 * Azure DevOps hands out URLs such as https://org@dev.azure.com/org/..., where the
 * user name only repeats the organisation. Any other user name could be a token.
 */
function isHarmlessUser(url: URL): boolean {
  return url.username === 'git' || url.username === url.pathname.split('/')[1];
}

/** Whether two URLs point to the same repository, whatever the protocol. */
export function isSameRepo(a: string, b: string): boolean {
  const left = locate(a);
  const right = locate(b);
  return !!left && !!right && left.host === right.host && left.path === right.path;
}

/** Last segment of the repository path, for naming folders. */
export function repoName(url: string): string {
  return locate(url)?.path.split('/').pop() ?? '';
}

function locate(url: string): RepoLocation | undefined {
  let host: string;
  let path: string;
  if (/^[a-z]+:\/\//i.test(url)) {
    try {
      const parsed = new URL(url);
      host = parsed.hostname;
      path = parsed.pathname;
    } catch {
      return undefined;
    }
  } else {
    const scp = SCP_LIKE.exec(url);
    if (!scp || scp[2]!.length === 1) return undefined;
    host = scp[2]!;
    path = scp[3]!;
  }
  try {
    path = decodeURIComponent(path);
  } catch {
    // Keep the path as written when it is not valid percent-encoding.
  }
  path = path.toLowerCase().replace(/^\/+|\/+$/g, '').replace(/\.git$/, '');
  return normaliseAzureDevOps({ host: host.toLowerCase(), path });
}

/** Azure DevOps serves one repository under several hosts and path shapes. */
function normaliseAzureDevOps({ host, path }: RepoLocation): RepoLocation {
  const legacy = /^([^.]+)\.visualstudio\.com$/.exec(host);
  if (legacy && legacy[1] !== 'vs-ssh') {
    host = 'dev.azure.com';
    path = `${legacy[1]}/${path.replace(/^defaultcollection\//, '')}`;
  }
  if (host === 'ssh.dev.azure.com' || host === 'vs-ssh.visualstudio.com') {
    host = 'dev.azure.com';
    path = path.replace(/^v3\//, '');
  }
  if (host === 'dev.azure.com') {
    // "org/_git/repo" is short for a project and repository with the same name.
    path = path.replace(/^([^/]+)\/_git\/([^/]+)$/, '$1/$2/$2').replace('/_git/', '/');
  }
  return { host, path };
}
