import 'dotenv/config';
import crypto from 'node:crypto';

const env = process.env;

// Variáveis opcionais: o app sobe sem elas, mas as funções correspondentes
// ficam indisponíveis e a API responde com um erro explicativo.
export const config = {
  port: Number(env.PORT || 3000),
  appPassword: String(env.APP_PASSWORD || ''),
  jwtSecret: String(env.JWT_SECRET || ''),
  anthropicApiKey: String(env.ANTHROPIC_API_KEY || '').trim(),
  claudeModel: String(env.CLAUDE_MODEL || 'claude-opus-5-5').trim(),
  claudeEffort: String(env.CLAUDE_EFFORT || 'high').trim(),
  claudeFallbacks: String(env.CLAUDE_FALLBACKS || 'on').toLowerCase() !== 'off',
  geminiApiKey: String(env.GEMINI_API_KEY || '').trim(),
  geminiModel: String(env.GEMINI_MODEL || 'gemini-3.1-pro-preview').trim(),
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
