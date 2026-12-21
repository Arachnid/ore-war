// Artifacts, for this machine: bare git repositories in a folder, behind the binding's own shape (cloud/src/artifacts.ts)
// and git's own HTTP server (`git http-backend`), so the stand-in and the tests push and read teams' programs through
// the same code as the Worker (cloud/src/team-repo.ts). Listens on 127.0.0.1 only.
import { execFile, spawn } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { promisify } from 'node:util';
import type { ArtifactsNamespace, ArtifactsRepo } from '../cloud/src/artifacts';
import { teamRepoName, teamRepoRead } from '../cloud/src/team-repo';

const run = promisify(execFile);
const NAME = /^[a-z0-9][a-z0-9-]{0,62}$/;

/** A request as Node's server has it, as the Worker's code takes it: its body streamed. */
export function nodeRequest(req: http.IncomingMessage): Request {
  const headers = new Headers();
  for (const [k, v] of Object.entries(req.headers)) if (typeof v === 'string' && !['connection', 'transfer-encoding', 'expect', 'host'].includes(k)) headers.set(k, v);
  return new Request(`http://local${req.url ?? '/'}`, { method: req.method, headers, ...(req.method === 'POST' ? { body: Readable.toWeb(req) as ReadableStream, duplex: 'half' } : {}) } as RequestInit);
}

export interface DevGit {
  ns: ArtifactsNamespace;
  /** Where a runner on this machine reads a team's programs (ChallengeDeps.repo). */
  repo(team: string, code: string): string;
  close(): void;
}

export async function devGit(dir: string): Promise<DevGit> {
  mkdirSync(dir, { recursive: true });
  const at = (name: string): string => { if (!NAME.test(name)) throw new Error(`"${name}" is no repository's name`); return join(dir, `${name}.git`); };
  const git = async (name: string, ...args: string[]): Promise<string> => (await run('git', ['--git-dir', at(name), ...args], { maxBuffer: 32 << 20 })).stdout;
  let base = '';
  const open = (name: string): ArtifactsRepo => ({
    info: async () => ({ remote: `${base}/git/${name}` }),
    createToken: async () => ({ plaintext: 'local' }),
    readFile: async ({ ref, path }) => { try { return new Blob([await git(name, 'show', `${ref}:${path}`)]); } catch { return null; } },
    log: async (o = {}) => (await git(name, 'log', `--max-count=${o.limit ?? 50}`, '--format=%H', o.ref ?? 'main', '--')).split('\n').filter(Boolean).map((hash) => ({ hash })),
  });
  const ns: ArtifactsNamespace = {
    get: async (name) => { if (!existsSync(at(name))) throw new Error(`no repository ${name}`); return open(name); },
    create: async (name) => { await run('git', ['init', '-q', '--bare', '-b', 'main', at(name)]); await git(name, 'config', 'http.receivepack', 'true'); },
  };

  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', base);
    if (url.pathname.startsWith('/read/')) {
      req.resume();
      teamRepoRead(new URL(url.pathname.slice('/read'.length) + url.search, 'http://team.internal'), ns)
        .then(async (r) => { res.writeHead(r.status); res.end(await r.text()); }, () => { res.writeHead(500); res.end(); });
      return;
    }
    if (!url.pathname.startsWith('/git/')) { req.resume(); res.writeHead(404); res.end(); return; }
    // git http-backend is a CGI program: the request in its environment and stdin, headers and then the body out.
    const child = spawn('git', ['http-backend'], { env: {
      PATH: process.env.PATH, GIT_PROJECT_ROOT: dir, GIT_HTTP_EXPORT_ALL: '1', REQUEST_METHOD: req.method, QUERY_STRING: url.search.slice(1),
      PATH_INFO: url.pathname.slice('/git'.length).replace(/^\/([^/]+)/, '/$1.git'), CONTENT_TYPE: req.headers['content-type'] ?? '',
      HTTP_CONTENT_ENCODING: String(req.headers['content-encoding'] ?? ''), GIT_PROTOCOL: String(req.headers['git-protocol'] ?? ''), REMOTE_USER: 'team', REMOTE_ADDR: '127.0.0.1',
    } });
    child.stdin.on('error', () => {});
    req.pipe(child.stdin);
    let head: Buffer | null = Buffer.alloc(0);
    child.stdout.on('data', (d: Buffer) => {
      if (!head) { res.write(d); return; }
      head = Buffer.concat([head, d]);
      const end = head.indexOf('\r\n\r\n');
      if (end < 0) return;
      const headers: Record<string, string> = {};
      for (const l of head.subarray(0, end).toString('latin1').split('\r\n')) { const i = l.indexOf(':'); headers[l.slice(0, i).toLowerCase()] = l.slice(i + 1).trim(); }
      const status = Number.parseInt(headers.status ?? '200', 10);
      delete headers.status;
      res.writeHead(status, headers);
      res.write(head.subarray(end + 4));
      head = null;
    });
    child.on('close', () => { if (head) res.writeHead(500); res.end(); });
  });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { ns, repo: (team, code) => `${base}/read/${teamRepoName(team)}/${code}`, close: () => { server.closeAllConnections(); server.close(); } };
}
