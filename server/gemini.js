import { ApiError, GoogleGenAI } from '@google/genai';
import { config } from './config.js';

const MAX_REVIEW_CHARS = 300000;

let ai = null;

export function getAI() {
  if (!ai) ai = new GoogleGenAI({ apiKey: config.geminiApiKey });
  return ai;
}

export function geminiConfigured() {
  return Boolean(config.geminiApiKey);
}

export function describeGeminiError(err) {
  if (err instanceof ApiError) {
    const message = String(err.message || '');
    if (/API key not valid|API_KEY_INVALID/i.test(message)) {
      return 'Chave do Gemini inválida. Confira GEMINI_API_KEY no servidor.';
    }
    if (err.status === 401 || err.status === 403) {
      return `A chave do Gemini não tem permissão para este modelo: ${message.slice(0, 300)}`;
    }
    if (err.status === 404) {
      return `Modelo do Gemini não encontrado. Confira GEMINI_MODEL e GEMINI_REVIEW_MODEL: ${message.slice(0, 300)}`;
    }
    if (err.status === 429) {
      return 'Limite de requisições do Gemini atingido. Aguarde alguns instantes e tente de novo.';
    }
    return `Erro do Gemini (${err.status}): ${message.slice(0, 400)}`;
  }
  return err?.message || 'Erro interno ao falar com o Gemini.';
}

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new Error('Requisição cancelada.'));
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error('Requisição cancelada.'));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

// No plano gratuito os limites por minuto são baixos e um turno pode precisar de
// várias requisições. Quando o Gemini responde 429 por minuto, espera o tempo
// que ele mesmo informa e tenta de novo. Limite diário não tem espera que resolva.
export async function callWithRetry(request, { emit, signal } = {}) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await request();
    } catch (err) {
      if (!(err instanceof ApiError) || err.status !== 429 || attempt >= 2) throw err;
      const message = String(err.message || '');
      if (/PerDay|per day|daily/i.test(message)) throw err;
      const match = /"retryDelay"\s*:\s*"(\d+(?:\.\d+)?)s"/.exec(message);
      const seconds = Math.min(Math.max(match ? Number(match[1]) : 15, 2), 60);
      emit?.('status', { phase: 'rate_limit', wait_ms: seconds * 1000 });
      console.warn(`[GEMINI] Limite por minuto atingido; nova tentativa em ${seconds}s.`);
      await sleep(seconds * 1000, signal);
    }
  }
}

const REVIEW_SYSTEM = `Você revisa o código que outro assistente acabou de produzir para um repositório do GitHub.

Procure: erros de lógica, bugs, vulnerabilidades de segurança, vazamento de segredos, problemas de performance e casos de borda não tratados.

Regras:
- Responda em português do Brasil, de forma direta e curta.
- Se o código estiver correto, comece com "Sem problemas encontrados." e cite no máximo duas sugestões opcionais.
- Para cada problema real, informe: arquivo, trecho ou função, o que está errado e como corrigir. Use blocos de código curtos quando ajudar.
- Não reescreva o arquivo inteiro e não repita o código sem necessidade.`;

// Revisa o que o modelo que escreve produziu no turno e envia a resposta em partes.
export async function streamGeminiReview({ userMessage, writerText, stagedFiles, emit, signal }) {
  const parts = [
    `Pedido do usuário:\n${userMessage}`,
    `Resposta final do assistente que escreveu o código:\n${writerText || '(sem texto)'}`,
  ];
  for (const f of stagedFiles) {
    parts.push(`Arquivo ${f.action === 'create' ? 'novo' : 'alterado'}: ${f.path}\n\n${f.content}`);
  }
  const contents = parts.join('\n\n---\n\n').slice(0, MAX_REVIEW_CHARS);

  const stream = await callWithRetry(
    () =>
      getAI().models.generateContentStream({
        model: config.geminiReviewModel,
        contents,
        config: {
          systemInstruction: REVIEW_SYSTEM,
          abortSignal: signal,
        },
      }),
    { emit, signal },
  );

  for await (const chunk of stream) {
    for (const part of chunk.candidates?.[0]?.content?.parts || []) {
      if (part.thought) continue;
      if (typeof part.text === 'string' && part.text) emit('review', { delta: part.text });
    }
  }
}
