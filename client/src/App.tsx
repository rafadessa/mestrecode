import { useCallback, useEffect, useState } from 'react';
import { apiFetch, getToken, setToken } from './api';
import { Changes } from './components/Changes';
import { Chat } from './components/Chat';
import { Files } from './components/Files';
import { Login } from './components/Login';
import type { AppConfig, ChatMessage, RepoInfo, StagedFile, Tab } from './types';

function readText(key: string): string {
  try {
    return localStorage.getItem(key) || '';
  } catch {
    return '';
  }
}

function readJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function writeJson(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Armazenamento cheio ou indisponível: os dados continuam só nesta sessão.
  }
}

export function App() {
  const [authed, setAuthed] = useState<boolean>(() => Boolean(getToken()));
  const [checking, setChecking] = useState<boolean>(() => Boolean(getToken()));
  const [config, setConfig] = useState<AppConfig | null>(null);
  const [repos, setRepos] = useState<RepoInfo[]>([]);
  const [repo, setRepo] = useState<string>(() => readText('mc:repo'));
  const [tab, setTab] = useState<Tab>('chat');
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [staged, setStaged] = useState<StagedFile[]>([]);
  const [composer, setComposer] = useState('');
  const [refreshKey, setRefreshKey] = useState(0);
  const [reviewEnabled, setReviewEnabled] = useState<boolean>(() => readText('mc:review') !== '0');

  // Confere se o token guardado ainda é válido.
  useEffect(() => {
    if (!getToken()) {
      setChecking(false);
      return;
    }
    apiFetch('/api/auth/me')
      .then(() => setAuthed(true))
      .catch(() => setAuthed(false))
      .finally(() => setChecking(false));
  }, []);

  useEffect(() => {
    const onUnauthorized = () => setAuthed(false);
    window.addEventListener('mc:unauthorized', onUnauthorized);
    return () => window.removeEventListener('mc:unauthorized', onUnauthorized);
  }, []);

  // Carrega a configuração e os repositórios assim que o usuário entra.
  useEffect(() => {
    if (!authed) return;
    let cancelled = false;
    (async () => {
      try {
        const cfg = await apiFetch<AppConfig>('/api/config');
        if (cancelled) return;
        setConfig(cfg);
        const r = await apiFetch<{ repos: RepoInfo[]; defaultRepo: string }>('/api/repos');
        if (cancelled) return;
        setRepos(r.repos);
        setRepo((prev) => {
          const valid = prev && (prev === r.defaultRepo || r.repos.some((x) => x.full_name === prev));
          const next = valid ? prev : r.repos[0]?.full_name || r.defaultRepo;
          try {
            localStorage.setItem('mc:repo', next);
          } catch {
            // sem armazenamento local
          }
          return next;
        });
      } catch {
        // Sem configuração: cada aba mostra o que falta.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [authed]);

  // Conversa e mudanças ficam separadas por repositório.
  useEffect(() => {
    if (!repo) return;
    setMessages(readJson<ChatMessage[]>(`mc:chat:${repo}`, []));
    setStaged(readJson<StagedFile[]>(`mc:staged:${repo}`, []));
  }, [repo]);

  useEffect(() => {
    if (!repo) return;
    const timer = setTimeout(() => writeJson(`mc:chat:${repo}`, messages), 400);
    return () => clearTimeout(timer);
  }, [repo, messages]);

  useEffect(() => {
    if (!repo) return;
    writeJson(`mc:staged:${repo}`, staged);
  }, [repo, staged]);

  const stageFiles = useCallback((files: StagedFile[]) => {
    setStaged((prev) => {
      const next = [...prev];
      for (const f of files) {
        const i = next.findIndex((x) => x.path === f.path);
        if (i >= 0) next[i] = { ...next[i], content: f.content };
        else next.push(f);
      }
      return next;
    });
  }, []);

  function changeRepo(next: string) {
    setRepo(next);
    try {
      localStorage.setItem('mc:repo', next);
    } catch {
      // sem armazenamento local
    }
  }

  function toggleReview(value: boolean) {
    setReviewEnabled(value);
    try {
      localStorage.setItem('mc:review', value ? '1' : '0');
    } catch {
      // sem armazenamento local
    }
  }

  function mention(path: string) {
    setComposer((prev) => `${prev}${prev && !prev.endsWith(' ') ? ' ' : ''}@${path} `);
    setTab('chat');
  }

  function logout() {
    setToken('');
    setAuthed(false);
    setConfig(null);
    setRepos([]);
  }

  if (checking) return <div className="boot">Carregando…</div>;
  if (!authed) return <Login onSuccess={() => setAuthed(true)} />;

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <img src="/icons/icon-192.png" alt="" />
          <span>MestreCode</span>
        </div>
        <select className="repo-select" value={repo} onChange={(e) => changeRepo(e.target.value)} aria-label="Repositório">
          {repo && !repos.some((r) => r.full_name === repo) && <option value={repo}>{repo}</option>}
          {repos.map((r) => (
            <option key={r.full_name} value={r.full_name}>
              {r.full_name}
              {r.private ? ' (privado)' : ''}
            </option>
          ))}
        </select>
        <button type="button" className="link" onClick={logout}>
          Sair
        </button>
      </header>

      <nav className="tabs">
        <button type="button" className={tab === 'chat' ? 'active' : ''} onClick={() => setTab('chat')}>
          Chat
        </button>
        <button type="button" className={tab === 'files' ? 'active' : ''} onClick={() => setTab('files')}>
          Arquivos
        </button>
        <button type="button" className={tab === 'changes' ? 'active' : ''} onClick={() => setTab('changes')}>
          Mudanças
          {staged.length > 0 && <span className="count">{staged.length}</span>}
        </button>
      </nav>

      {config && !config.github && (
        <div className="alert warn banner">GITHUB_TOKEN não configurado no servidor: arquivos e commits estão indisponíveis.</div>
      )}

      <main className="content">
        {/* O chat fica sempre montado: uma conversa em andamento continua ao trocar de aba. */}
        <div className={tab === 'chat' ? 'pane' : 'pane hidden'}>
          <Chat
            repo={repo}
            messages={messages}
            setMessages={setMessages}
            onStage={stageFiles}
            reviewEnabled={reviewEnabled}
            setReviewEnabled={toggleReview}
            composer={composer}
            setComposer={setComposer}
            onOpenChanges={() => setTab('changes')}
            stagedCount={staged.length}
            claudeReady={config?.claude !== false}
            geminiReady={config?.gemini !== false}
          />
        </div>
        {tab === 'files' && (
          <div className="pane">
            <Files repo={repo} refreshKey={refreshKey} onMention={mention} onStage={stageFiles} staged={staged} />
          </div>
        )}
        {tab === 'changes' && (
          <div className="pane">
            <Changes
              repo={repo}
              staged={staged}
              setStaged={setStaged}
              onCommitted={() => setRefreshKey((k) => k + 1)}
            />
          </div>
        )}
      </main>
    </div>
  );
}
