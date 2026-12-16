import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';
import { config } from './config.js';

const WINDOW_MS = 15 * 60 * 1000;
const MAX_ATTEMPTS = 10;
const TOKEN_TTL = '30d';

// Tentativas de login por IP: { count, resetAt }
const attempts = new Map();

function safeEqual(a, b) {
  const ha = crypto.createHash('sha256').update(a).digest();
  const hb = crypto.createHash('sha256').update(b).digest();
  return crypto.timingSafeEqual(ha, hb);
}

function pruneAttempts(now) {
  for (const [ip, entry] of attempts) {
    if (entry.resetAt <= now) attempts.delete(ip);
  }
}

export function loginHandler(req, res) {
  const ip = req.ip || req.socket?.remoteAddress || 'unknown';
  const now = Date.now();
  if (attempts.size > 500) pruneAttempts(now);

  const entry = attempts.get(ip);
  if (entry && entry.resetAt > now && entry.count >= MAX_ATTEMPTS) {
    return res.status(429).json({ error: 'Muitas tentativas. Aguarde alguns minutos e tente de novo.' });
  }

  const password = String(req.body?.password || '');
  if (!password || !safeEqual(password, config.appPassword)) {
    const next = entry && entry.resetAt > now ? entry : { count: 0, resetAt: now + WINDOW_MS };
    next.count += 1;
    attempts.set(ip, next);
    return res.status(401).json({ error: 'Senha incorreta.' });
  }

  attempts.delete(ip);
  const token = jwt.sign({ sub: 'mestrecode' }, config.jwtSecret, { expiresIn: TOKEN_TTL });
  return res.json({ token });
}

export function requireAuth(req, res, next) {
  const header = String(req.headers.authorization || '');
  const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
  if (!token) return res.status(401).json({ error: 'Não autenticado.' });
  try {
    req.user = jwt.verify(token, config.jwtSecret);
    return next();
  } catch {
    return res.status(401).json({ error: 'Sessão expirada. Entre novamente.' });
  }
}
