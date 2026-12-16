import { config } from './config.js';

const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
export const MAX_FILE_BYTES = 400 * 1024;
const MAX_COMMIT_FILES = 50;

// Pastas e extensões que não entram na listagem: o app trabalha com código.
const IGNORED_DIRS = /(^|\/)(node_modules|dist|build|\.next|coverage|vendor|\.git|\.idea|\.vscode)\//;
const BINARY_EXT = /\.(png|jpe?g|gif|webp|avif|ico|mp4|mov|mp3|wav|ogg|pdf|zip|gz|7z|woff2?|ttf|otf|eot|exe|dll|so|dylib|class|jar|pyc|lock)$/i;

export function isValidRepo(repo) {
  return typeof repo === 'string' && REPO_RE.test(repo) && !repo.includes('..');
}

export function isValidPath(p) {
  if (typeof p !== 'string' || !p || p.length > 300) return false;
  if (p.startsWith('/') || p.includes('\\') || p.includes('\0')) return false;
  return p.split('/').every((seg) => seg && seg !== '.' && seg !== '..');
}

export function githubConfigured() {
  return Boolean(config.githubToken);
}

async function gh(endpoint, { method = 'GET', body } = {}) {
  if (!config.githubToken) {
    return { ok: false, status: 503, error: 'GITHUB_TOKEN não configurado no servidor.' };
  }
  try {
    const res = await fetch(`${config.githubApiBase}${endpoint}`, {
      method,
      headers: {
        Authorization: `Bearer ${config.githubToken}`,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'MestreCode',
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(30000),
    });
    const text = await res.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = null;
    }
    if (!res.ok) {
      return { ok: false, status: res.status, error: data?.message || `GitHub retornou HTTP ${res.status}`, data };
    }
    return { ok: true, status: res.status, data };
  } catch (err) {
    return { ok: false, status: 502, error: `Falha de conexão com o GitHub: ${err.message}` };
  }
}

export async function listRepos() {
  const r = await gh('/user/repos?per_page=100&sort=updated&affiliation=owner,collaborator,organization_member');
  if (!r.ok) return r;
  const repos = (r.data || [])
    .filter((x) => x.permissions?.push)
    .map((x) => ({
      full_name: x.full_name,
      private: x.private,
      default_branch: x.default_branch,
      updated_at: x.updated_at,
      description: x.description || '',
    }));
  return { ok: true, data: repos };
}

export async function getRepoInfo(repo) {
  if (!isValidRepo(repo)) return { ok: false, status: 400, error: 'Repositório inválido.' };
  const r = await gh(`/repos/${repo}`);
  if (!r.ok) return r;
  return {
    ok: true,
    data: {
      full_name: r.data.full_name,
      private: r.data.private,
      default_branch: r.data.default_branch,
      can_push: Boolean(r.data.permissions?.push),
    },
  };
}

export async function getTree(repo, ref) {
  const r = await gh(`/repos/${repo}/git/trees/${encodeURIComponent(ref)}?recursive=1`);
  if (!r.ok) return r;
  const files = (r.data?.tree || [])
    .filter((e) => e.type === 'blob' && !IGNORED_DIRS.test(e.path) && !BINARY_EXT.test(e.path))
    .map((e) => ({ path: e.path, size: e.size || 0, sha: e.sha }));
  return { ok: true, truncated: Boolean(r.data?.truncated), data: files };
}

export async function getFile(repo, path, ref) {
  if (!isValidPath(path)) return { ok: false, status: 400, error: 'Caminho de arquivo inválido.' };
  const encoded = path.split('/').map(encodeURIComponent).join('/');
  const r = await gh(`/repos/${repo}/contents/${encoded}?ref=${encodeURIComponent(ref)}`);
  if (!r.ok) return r;
  if (r.data?.type !== 'file') return { ok: false, status: 400, error: 'O caminho informado não é um arquivo.' };
  if (r.data.size > MAX_FILE_BYTES) {
    return {
      ok: false,
      status: 413,
      error: `Arquivo muito grande (${r.data.size} bytes). O limite é ${MAX_FILE_BYTES} bytes.`,
    };
  }
  if (r.data.encoding !== 'base64') return { ok: false, status: 502, error: 'Codificação inesperada na resposta do GitHub.' };
  const buf = Buffer.from(r.data.content, 'base64');
  if (buf.includes(0)) return { ok: false, status: 415, error: 'Arquivo binário: não pode ser lido como texto.' };
  return { ok: true, data: { path, sha: r.data.sha, size: buf.length, content: buf.toString('utf8') } };
}

// Grava vários arquivos em um único commit, na branch informada (ou na padrão).
export async function commitFiles(repo, message, files, branch) {
  if (!isValidRepo(repo)) return { ok: false, status: 400, error: 'Repositório inválido.' };
  const cleanMessage = typeof message === 'string' ? message.trim() : '';
  if (!cleanMessage || cleanMessage.length > 200) {
    return { ok: false, status: 400, error: 'Informe uma mensagem de commit com até 200 caracteres.' };
  }
  if (!Array.isArray(files) || files.length === 0 || files.length > MAX_COMMIT_FILES) {
    return { ok: false, status: 400, error: `O commit precisa ter entre 1 e ${MAX_COMMIT_FILES} arquivos.` };
  }
  for (const f of files) {
    if (!isValidPath(f?.path) || typeof f?.content !== 'string') {
      return { ok: false, status: 400, error: 'Arquivo inválido no commit: caminho ou conteúdo incorretos.' };
    }
    if (Buffer.byteLength(f.content, 'utf8') > MAX_FILE_BYTES) {
      return { ok: false, status: 413, error: `O arquivo ${f.path} excede o limite de ${MAX_FILE_BYTES} bytes.` };
    }
  }

  const info = await getRepoInfo(repo);
  if (!info.ok) return info;
  const targetBranch = branch || info.data.default_branch;

  const refRes = await gh(`/repos/${repo}/git/ref/heads/${encodeURIComponent(targetBranch)}`);
  if (!refRes.ok) return refRes;
  const baseSha = refRes.data.object.sha;

  const baseCommit = await gh(`/repos/${repo}/git/commits/${baseSha}`);
  if (!baseCommit.ok) return baseCommit;

  const treeRes = await gh(`/repos/${repo}/git/trees`, {
    method: 'POST',
    body: {
      base_tree: baseCommit.data.tree.sha,
      tree: files.map((f) => ({ path: f.path, mode: '100644', type: 'blob', content: f.content })),
    },
  });
  if (!treeRes.ok) return treeRes;

  const newCommit = await gh(`/repos/${repo}/git/commits`, {
    method: 'POST',
    body: { message: cleanMessage, tree: treeRes.data.sha, parents: [baseSha] },
  });
  if (!newCommit.ok) return newCommit;

  const upd = await gh(`/repos/${repo}/git/refs/heads/${encodeURIComponent(targetBranch)}`, {
    method: 'PATCH',
    body: { sha: newCommit.data.sha, force: false },
  });
  if (!upd.ok) return upd;

  return {
    ok: true,
    data: { sha: newCommit.data.sha, url: newCommit.data.html_url, branch: targetBranch },
  };
}
