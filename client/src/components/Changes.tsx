import { useState, type Dispatch, type SetStateAction } from 'react';
import { apiFetch } from '../api';
import type { StagedFile } from '../types';
import { DiffView } from './Diff';

interface ChangesProps {
  repo: string;
  staged: StagedFile[];
  setStaged: Dispatch<SetStateAction<StagedFile[]>>;
  onCommitted: () => void;
}

export function Changes({ repo, staged, setStaged, onCommitted }: ChangesProps) {
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState<{ url: string; sha: string } | null>(null);
  const [closed, setClosed] = useState<Record<string, boolean>>({});

  function discard(path: string) {
    setStaged((prev) => prev.filter((f) => f.path !== path));
  }

  async function commit() {
    if (busy || staged.length === 0) return;
    setBusy(true);
    setError('');
    setDone(null);
    try {
      const r = await apiFetch<{ sha: string; url: string; branch: string }>(`/api/repos/${repo}/commit`, {
        method: 'POST',
        body: JSON.stringify({
          message: message.trim() || 'Alterações pelo MestreCode',
          files: staged.map((f) => ({ path: f.path, content: f.content })),
        }),
      });
      setDone({ url: r.url, sha: r.sha });
      setStaged([]);
      setMessage('');
      onCommitted();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao gravar no GitHub.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="changes">
      <h2>Mudanças pendentes</h2>
      <p className="muted">
        Nada é gravado no GitHub até você confirmar o commit. Revise as alterações abaixo antes de enviar.
      </p>

      {done && (
        <div className="alert success">
          Commit gravado no GitHub ({done.sha.slice(0, 7)}).{' '}
          <a href={done.url} target="_blank" rel="noreferrer noopener">
            Ver no GitHub
          </a>
        </div>
      )}
      {error && <div className="alert error">{error}</div>}

      {staged.length === 0 && !done && <div className="muted pad">Nenhuma mudança pendente.</div>}

      {staged.map((f) => {
        const isClosed = Boolean(closed[f.path]);
        return (
          <div key={f.path} className="change-card">
            <div className="change-head">
              <span className="file-path">{f.path}</span>
              <span className={`badge ${f.previous === null ? 'new' : ''}`}>
                {f.previous === null ? 'Novo' : 'Alterado'}
              </span>
              <button type="button" className="link" onClick={() => setClosed((prev) => ({ ...prev, [f.path]: !isClosed }))}>
                {isClosed ? 'Mostrar' : 'Ocultar'}
              </button>
              <button type="button" className="link danger-text" onClick={() => discard(f.path)} disabled={busy}>
                Descartar
              </button>
            </div>
            {!isClosed && <DiffView previous={f.previous} content={f.content} />}
          </div>
        );
      })}

      {staged.length > 0 && (
        <div className="commit-box">
          <input
            type="text"
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            placeholder="Mensagem do commit"
            maxLength={200}
          />
          <button type="button" className="primary" onClick={() => void commit()} disabled={busy}>
            {busy ? 'Gravando…' : `Commit no GitHub (${staged.length})`}
          </button>
        </div>
      )}
    </div>
  );
}
