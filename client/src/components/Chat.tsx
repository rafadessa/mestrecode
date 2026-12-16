import { useEffect, useRef, useState, type Dispatch, type KeyboardEvent, type SetStateAction } from 'react';
import { streamChat } from '../api';
import { uid, type ChatMessage, type Review, type StagedFile, type ToolActivity } from '../types';
import { Markdown } from './Markdown';

const TOOL_LABELS: Record<string, string> = {
  list_files: 'Listando arquivos',
  read_file: 'Lendo',
  write_file: 'Escrevendo',
};

const SUGGESTIONS = [
  'Explique a estrutura deste repositório e o que cada parte faz.',
  'Liste os arquivos e aponte o que pode ser melhorado.',
  'Crie um README.md descrevendo o projeto.',
];

interface ChatProps {
  repo: string;
  messages: ChatMessage[];
  setMessages: Dispatch<SetStateAction<ChatMessage[]>>;
  onStage: (files: StagedFile[]) => void;
  reviewEnabled: boolean;
  setReviewEnabled: (value: boolean) => void;
  composer: string;
  setComposer: (value: string) => void;
  onOpenChanges: () => void;
  stagedCount: number;
  writerReady: boolean;
  reviewReady: boolean;
}

function ToolChip({ tool }: { tool: ToolActivity }) {
  const label = TOOL_LABELS[tool.name] || tool.name;
  let detail = tool.detail;
  if (tool.status === 'running') {
    detail = tool.name === 'write_file' ? `${tool.detail.length} caracteres…` : '…';
  }
  const icon = tool.status === 'ok' ? '✓' : tool.status === 'error' ? '✕' : '…';
  return (
    <span className={`chip ${tool.status}`}>
      {icon} {label}
      {detail ? `: ${detail}` : ''}
    </span>
  );
}

function ReviewCard({ review, onFix, disabled }: { review: Review; onFix: () => void; disabled: boolean }) {
  return (
    <div className="review">
      <div className="review-head">Revisão do Gemini{review.status === 'streaming' ? '…' : ''}</div>
      {review.status === 'error' && <div className="alert error">{review.message}</div>}
      {review.status === 'skipped' && <div className="muted">{review.message}</div>}
      {review.text && <Markdown text={review.text} />}
      {review.status === 'done' && review.text && (
        <button type="button" className="secondary" onClick={onFix} disabled={disabled}>
          Aplicar as correções
        </button>
      )}
    </div>
  );
}

export function Chat({
  repo,
  messages,
  setMessages,
  onStage,
  reviewEnabled,
  setReviewEnabled,
  composer,
  setComposer,
  onOpenChanges,
  stagedCount,
  writerReady,
  reviewReady,
}: ChatProps) {
  const [busy, setBusy] = useState(false);
  const controllerRef = useRef<AbortController | null>(null);
  const endRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages]);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 200)}px`;
  }, [composer]);

  function applyEvent(id: string, event: string, data: Record<string, unknown>) {
    setMessages((prev) =>
      prev.map((m) => {
        if (m.id !== id) return m;
        switch (event) {
          case 'text':
            return { ...m, text: m.text + String(data.delta || ''), notice: undefined };
          case 'status':
            return data.phase === 'rate_limit'
              ? {
                  ...m,
                  notice: `Aguardando o limite de requisições do Gemini (${Math.ceil(Number(data.wait_ms) / 1000)}s)…`,
                }
              : m;
          case 'tool_start':
            return {
              ...m,
              tools: [
                ...(m.tools || []),
                { id: String(data.id), name: String(data.name), detail: '', status: 'running' as const },
              ],
            };
          case 'tool_input':
            return {
              ...m,
              tools: (m.tools || []).map((t) =>
                t.id === data.id ? { ...t, detail: t.detail + String(data.delta || '') } : t,
              ),
            };
          case 'tool_result':
            return {
              ...m,
              tools: (m.tools || []).map((t) =>
                t.id === data.id
                  ? { ...t, status: data.ok ? ('ok' as const) : ('error' as const), detail: String(data.summary || '') }
                  : t,
              ),
            };
          case 'review_start':
            return { ...m, review: { status: 'streaming' as const, text: '' } };
          case 'review':
            return {
              ...m,
              review: { status: 'streaming' as const, text: (m.review?.text || '') + String(data.delta || '') },
            };
          case 'review_done':
            return m.review ? { ...m, review: { ...m.review, status: 'done' as const } } : m;
          case 'review_error':
            return {
              ...m,
              review: { status: 'error' as const, text: '', message: String(data.message || 'Falha na revisão.') },
            };
          case 'review_skipped':
            return {
              ...m,
              review: { status: 'skipped' as const, text: '', message: String(data.reason || '') },
            };
          case 'refusal':
            return { ...m, error: `O modelo recusou o pedido (categoria: ${String(data.category)}).` };
          case 'error':
            return { ...m, error: String(data.message || 'Erro.'), streaming: false };
          case 'done':
            return { ...m, streaming: false };
          default:
            return m;
        }
      }),
    );
  }

  async function send(text: string) {
    const clean = text.trim();
    if (!clean || busy) return;

    const userMsg: ChatMessage = { id: uid(), role: 'user', text: clean };
    const assistantId = uid();
    const assistantMsg: ChatMessage = { id: assistantId, role: 'assistant', text: '', tools: [], streaming: true };
    const history = [...messages, userMsg]
      .filter((m) => m.text.trim())
      .map((m) => ({ role: m.role, content: m.text }));

    setMessages((prev) => [...prev, userMsg, assistantMsg]);
    setComposer('');
    setBusy(true);

    const controller = new AbortController();
    controllerRef.current = controller;
    try {
      await streamChat(
        { repo, message: clean, history, review: reviewEnabled },
        {
          signal: controller.signal,
          onEvent: (event, data) => {
            if (event === 'staged') {
              onStage([
                {
                  path: String(data.path),
                  content: String(data.content),
                  previous: data.previous === null || data.previous === undefined ? null : String(data.previous),
                },
              ]);
              return;
            }
            applyEvent(assistantId, event, data);
          },
        },
      );
    } catch (err) {
      const aborted = err instanceof DOMException && err.name === 'AbortError';
      const message = aborted ? 'Resposta interrompida.' : err instanceof Error ? err.message : 'Falha na conversa.';
      setMessages((prev) => prev.map((m) => (m.id === assistantId ? { ...m, error: message } : m)));
    } finally {
      controllerRef.current = null;
      setBusy(false);
      setMessages((prev) => prev.map((m) => (m.id === assistantId ? { ...m, streaming: false } : m)));
    }
  }

  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing) return;
    // No celular, Enter quebra a linha; o envio é pelo botão.
    if (window.matchMedia('(pointer: coarse)').matches) return;
    e.preventDefault();
    void send(composer);
  }

  function clearChat() {
    if (busy) return;
    if (!window.confirm('Apagar esta conversa?')) return;
    setMessages([]);
  }

  return (
    <div className="chat">
      <div className="chat-scroll">
        {messages.length === 0 && (
          <div className="empty">
            <h2>Olá! O que vamos construir?</h2>
            <p className="muted">
              Peça uma alteração no repositório <b>{repo}</b>. O Gemini escreve, outro modelo Gemini revisa e você aprova o
              commit.
            </p>
            <div className="suggestions">
              {SUGGESTIONS.map((s) => (
                <button key={s} type="button" className="suggestion" onClick={() => void send(s)} disabled={busy || !writerReady}>
                  {s}
                </button>
              ))}
            </div>
          </div>
        )}

        {messages.map((m) => (
          <div key={m.id} className={`msg ${m.role}`}>
            {m.role === 'user' ? (
              <div className="bubble">{m.text}</div>
            ) : (
              <div className="assistant-body">
                {m.tools && m.tools.length > 0 && (
                  <div className="chips">
                    {m.tools.map((t) => (
                      <ToolChip key={t.id} tool={t} />
                    ))}
                  </div>
                )}
                {m.text && <Markdown text={m.text} />}
                {m.streaming && !m.text && <div className="thinking">Pensando…</div>}
                {m.notice && <div className="muted">{m.notice}</div>}
                {m.review && (
                  <ReviewCard
                    review={m.review}
                    disabled={busy}
                    onFix={() => void send(`Aplique as correções sugeridas na revisão abaixo:\n\n${m.review?.text || ''}`)}
                  />
                )}
                {m.error && <div className="alert error">{m.error}</div>}
              </div>
            )}
          </div>
        ))}
        <div ref={endRef} />
      </div>

      <div className="composer">
        <div className="composer-options">
          <label className="toggle">
            <input
              type="checkbox"
              checked={reviewEnabled}
              onChange={(e) => setReviewEnabled(e.target.checked)}
              disabled={!reviewReady}
            />
            Revisão automática
          </label>
          {stagedCount > 0 && (
            <button type="button" className="link" onClick={onOpenChanges}>
              {stagedCount} mudança{stagedCount > 1 ? 's' : ''} pendente{stagedCount > 1 ? 's' : ''}
            </button>
          )}
          {messages.length > 0 && (
            <button type="button" className="link" onClick={clearChat} disabled={busy}>
              Limpar conversa
            </button>
          )}
        </div>

        <div className="composer-row">
          <textarea
            ref={textareaRef}
            value={composer}
            onChange={(e) => setComposer(e.target.value)}
            onKeyDown={onKeyDown}
            placeholder="Descreva o que quer fazer no código…"
            rows={1}
          />
          {busy ? (
            <button type="button" className="danger" onClick={() => controllerRef.current?.abort()}>
              Parar
            </button>
          ) : (
            <button
              type="button"
              className="primary"
              onClick={() => void send(composer)}
              disabled={!composer.trim() || !writerReady}
            >
              Enviar
            </button>
          )}
        </div>

        {!writerReady && <div className="alert warn">A chave do Gemini ainda não foi configurada no servidor.</div>}
      </div>
    </div>
  );
}
