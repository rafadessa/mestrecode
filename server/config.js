import 'dotenv/config';
import crypto from 'node:crypto';

const env = process.env;

// Variáveis opcionais: o app sobe sem elas, mas as funções correspondentes
// ficam indisponíveis e a API responde com um erro explicativo.
export const config = {
  port: Number(env.PORT || 3000),
  appPassword: String(env.APP_PASSWORD || ''),
  jwtSecret: String(env.JWT_SECRET || ''),
  geminiApiKey: String(env.GEMINI_API_KEY || '').trim(),
  // Modelo que escreve o código e modelo que revisa. Os dois padrões fazem
  // parte do nível gratuito do Google AI Studio.
  geminiModel: String(env.GEMINI_MODEL || 'gemini-4-hydrogen').trim(),
  geminiReviewModel: String(env.GEMINI_REVIEW_MODEL || 'gemini-3.8-flash').trim(),
  geminiThinkingLevel: String(env.GEMINI_THINKING_LEVEL || '').trim(),
  githubToken: String(env.GITHUB_TOKEN || '').trim(),
  defaultRepo: String(env.GITHUB_REPO || 'rafadessa/mestrecode').trim(),
  githubApiBase: 'https://api.github.com',
};

export function assertConfig() {
  if (!config.appPassword) {
    throw new Error('APP_PASSWORD não definida. Defina a senha de acesso ao app no ambiente (.env ou EasyPanel).');
  }
  if (!config.jwtSecret) {
    // Sem segredo fixo, as sessões caem a cada reinício do servidor.
    config.jwtSecret = crypto.randomBytes(32).toString('hex');
    console.warn('⚠️ JWT_SECRET não definida: usando um segredo temporário. As sessões vão expirar a cada reinício.');
  }
}
