import { useEffect, useMemo, useState } from 'react';
import { apiFetch } from '../api';
import type { StagedFile, TreeFile } from '../types';

const MAX_RENDERED_LINES = 5000;

interface FilesProps {
  repo: string;
  refreshKey: number;
  onMention: (path: string) => void;
  onStage: (files: StagedFile[]) => void;
  staged: StagedFile[];
}

export function Files({ repo, refreshKey, onMention, onStage, staged }: FilesProps) {
  const [files, setFiles] = useState<TreeFile[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [filter, setFilter] = useState('');

  const [selected, setSelected] = useState('');
  const [content, setContent] = useState('');
  const [original, setOriginal] = useState('');
  const [editing, setEditing] = useState(false);
  const [fileLoading, setFileLoading] = useState(false);
  const [fileError, setFileError] = useState('');

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError('');
    setSelected('');
    setContent('');
    setOriginal('');
    setEditing(false);

    apiFetch<{ files: TreeFile[] }>(`/api/repos/${repo}/tree`)
      .then((r) => {
        if (!cancelled) setFiles(r.files);
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(err instanceof Error ? err.message : 'Falha ao listar arquivos.');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [repo, refreshKey]);

  async function open(path: string) {
    setSelected(path);
    setEditing(false);
    setFileError('');
    setFileLoading(true);
    try {
      const r = await apiFetch<{ content: string }>(`/api/repos/${repo}/file?path=${encodeURIComponent(path)}`);
      setContent(r.content);
      setOriginal(r.content);
    } catch (err) {
      setContent('');
      setOriginal('');
      setFileError(err instanceof Error ? err.message : 'Falha ao abrir o arquivo.');
    } finally {
      setFileLoading(false);
    }
  }

  const visible = useMemo(() => {
    const q = filter.trim().toLowerCase();
    return q ? files.filter((f) => f.path.toLowerCase().includes(q)) : files;
  }, [files, filter]);

  const lines = useMemo(() => content.split('\n'), [content]);
  const isStaged = staged.some((f) => f.path === selected);

  function saveToChanges() {
    onStage([{ path: selected, content, previous: original }]);
    setEditing(false);
  }

  if (selected) {
    return (
      <div className="files">
        <div className="file-head">
          <button type="button" className="link" onClick={() => setSelected('')}>
            ← Arquivos
          </button>
          <span className="file-path">{selected}</span>
          {isStaged && <span className="badge">Pendente</span>}
        </div>

        <div className="file-actions">
          <button type="button" className="secondary" onClick={() => onMention(selected)}>
            Mencionar no chat
          </button>
          {!editing && (
            <button type="button" className="secondary" onClick={() => setEditing(true)} disabled={fileLoading || !!fileError}>
              Editar
            </button>
          )}
          {editing && (
            <>
              <button type="button" className="primary" onClick={saveToChanges}>
                Salvar em Mudanças
              </button>
              <button
                type="button"
                className="secondary"
                onClick={() => {
                  setContent(original);
                  setEditing(false);
                }}
              >
                Cancelar
              </button>
            </>
          )}
        </div>

        {fileError && <div className="alert error">{fileError}</div>}
        {fileLoading && <div className="muted pad">Carregando…</div>}

        {!fileLoading && !fileError && editing && (
          <textarea
            className="file-edit"
            value={content}
            onChange={(e) => setContent(e.target.value)}
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
          />
        )}

        {!fileLoading && !fileError && !editing && (
          <pre className="file-view">
            {lines.slice(0, MAX_RENDERED_LINES).map((line, i) => (
              <div key={i} className="file-line">
                <span className="ln">{i + 1}</span>
                <span className="lc">{line || ' '}</span>
              </div>
            ))}
            {lines.length > MAX_RENDERED_LINES && (
              <div className="muted pad">
                Mostrando as primeiras {MAX_RENDERED_LINES} de {lines.length} linhas. Use "Editar" para ver o arquivo completo.
              </div>
            )}
          </pre>
        )}
      </div>
    );
  }

  return (
    <div className="files">
      <div className="files-head">
        <input
          type="search"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          placeholder="Filtrar arquivos…"
        />
        <span className="muted">{files.length} arquivos</span>
      </div>

      {loading && <div className="muted pad">Carregando arquivos…</div>}
      {error && <div className="alert error">{error}</div>}
      {!loading && !error && visible.length === 0 && <div className="muted pad">Nenhum arquivo encontrado.</div>}

      <div className="file-list">
        {visible.map((f) => (
          <button key={f.path} type="button" className="file-item" onClick={() => void open(f.path)}>
            <span className="file-item-path">{f.path}</span>
            {staged.some((s) => s.path === f.path) && <span className="badge">Pendente</span>}
            <span className="muted">{f.size} B</span>
          </button>
        ))}
      </div>
    </div>
  );
}
