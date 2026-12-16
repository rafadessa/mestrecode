import { GoogleGenAI } from '@google/genai';
import { config } from './config.js';

const MAX_REVIEW_CHARS = 300000;

let ai = null;

function getAI() {
  if (!ai) ai = new GoogleGenAI({ apiKey: config.geminiApiKey });
  return ai;
}

export function geminiConfigured() {
  return Boolean(config.geminiApiKey);
}

const REVIEW_SYSTEM = `Você revisa o código que outro assistente acabou de produzir para um repositório do GitHub.

Procure: erros de lógica, bugs, vulnerabilidades de segurança, vazamento de segredos, problemas de performance e casos de borda não tratados.

Regras:
- Responda em português do Brasil, de forma direta e curta.
- Se o código estiver correto, comece com "Sem problemas encontrados." e cite no máximo duas sugestões opcionais.
- Para cada problema real, informe: arquivo, trecho ou função, o que está errado e como corrigir. Use blocos de código curtos quando ajudar.
- Não reescreva o arquivo inteiro e não repita o código sem necessidade.`;

// Revisa o que o Claude produziu no turno e envia a resposta em partes.
export async function streamGeminiReview({ userMessage, claudeText, stagedFiles, emit }) {
  const parts = [
    `Pedido do usuário:\n${userMessage}`,
    `Resposta final do assistente que escreveu o código:\n${claudeText || '(sem texto)'}`,
  ];
  for (const f of stagedFiles) {
    parts.push(`Arquivo ${f.action === 'create' ? 'novo' : 'alterado'}: ${f.path}\n\n${f.content}`);
  }
  const contents = parts.join('\n\n---\n\n').slice(0, MAX_REVIEW_CHARS);

  const stream = await getAI().models.generateContentStream({
    model: config.geminiModel,
    contents,
    config: {
      systemInstruction: REVIEW_SYSTEM,
      temperature: 0.2,
    },
  });

  for await (const chunk of stream) {
    const text = typeof chunk.text === 'string' ? chunk.text : '';
    if (text) emit('review', { delta: text });
  }
}
