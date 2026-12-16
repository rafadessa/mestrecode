const TOKEN_KEY = 'mc:token';

export function getToken(): string {
  return localStorage.getItem(TOKEN_KEY) || '';
}

export function setToken(token: string): void {
  if (token) localStorage.setItem(TOKEN_KEY, token);
  else localStorage.removeItem(TOKEN_KEY);
}

export class ApiError extends Error {
  status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

function handleUnauthorized(status: number): void {
  if (status !== 401) return;
  setToken('');
  window.dispatchEvent(new Event('mc:unauthorized'));
}

export async function apiFetch<T>(path: string, init: RequestInit = {}): Promise<T> {
  const token = getToken();
  const res = await fetch(path, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(init.headers || {}),
    },
  });

  const text = await res.text();
  let data: unknown = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }

  if (!res.ok) {
    handleUnauthorized(res.status);
    const message = (data as { error?: string } | null)?.error || `Erro HTTP ${res.status}`;
    throw new ApiError(res.status, message);
  }
  return data as T;
}

export async function login(password: string): Promise<void> {
  const r = await apiFetch<{ token: string }>('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ password }),
  });
  setToken(r.token);
}

export interface ChatRequest {
  repo: string;
  message: string;
  history: { role: string; content: string }[];
  review: boolean;
}

export interface StreamHandlers {
  onEvent: (event: string, data: Record<string, unknown>) => void;
  signal?: AbortSignal;
}

// Envia a mensagem e lê a resposta em tempo real (Server-Sent Events).
export async function streamChat(req: ChatRequest, handlers: StreamHandlers): Promise<void> {
  const token = getToken();
  const res = await fetch('/api/chat', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(req),
    signal: handlers.signal,
  });

  if (!res.ok || !res.body) {
    const text = await res.text();
    let message = `Erro HTTP ${res.status}`;
    try {
      message = (JSON.parse(text) as { error?: string }).error || message;
    } catch {
      // mantém a mensagem padrão
    }
    handleUnauthorized(res.status);
    throw new ApiError(res.status, message);
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    let sep: number;
    while ((sep = buffer.indexOf('\n\n')) >= 0) {
      const raw = buffer.slice(0, sep);
      buffer = buffer.slice(sep + 2);

      let event = 'message';
      const dataLines: string[] = [];
      for (const line of raw.split('\n')) {
        if (line.startsWith('event:')) event = line.slice(6).trim();
        else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim());
      }
      if (dataLines.length === 0) continue; // comentário de ping

      let data: Record<string, unknown>;
      try {
        data = JSON.parse(dataLines.join('\n')) as Record<string, unknown>;
      } catch {
        continue;
      }
      handlers.onEvent(event, data);
    }
  }
}
