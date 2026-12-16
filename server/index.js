import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { config, assertConfig } from './config.js';
import { loginHandler, requireAuth } from './auth.js';
import {
  isValidRepo,
  isValidPath,
  githubConfigured,
  listRepos,
  getRepoInfo,
  getTree,
  getFile,
  commitFiles,
} from './github.js';
import { runWriterTurn, writerConfigured } from './writer.js';
import { streamGeminiReview, geminiConfigured, describeGeminiError } from './gemini.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const distDir = path.resolve(here, '../dist');
const indexHtml = path.join(distDir, 'index.html');

assertConfig();

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '20mb' }));
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  next();
});

// ==========================================
// ROTAS PÚBLICAS
// ==========================================
app.get('/api/health', (req, res) => {
  res.json({
    ok: true,
    configured: {
      writer: writerConfigured(),
      gemini: geminiConfigured(),
      github: githubConfigured(),
    },
  });
});

app.post('/api/auth/login', loginHandler);

// ==========================================
// ROTAS AUTENTICADAS
// ==========================================
app.get('/api/auth/me', requireAuth, (req, res) => res.json({ ok: true }));

app.get('/api/config', requireAuth, (req, res) => {
  res.json({
    defaultRepo: config.defaultRepo,
    writerModel: config.geminiModel,
    reviewModel: config.geminiReviewModel,
    writer: writerConfigured(),
    gemini: geminiConfigured(),
    github: githubConfigured(),
  });
});

app.get('/api/repos', requireAuth, async (req, res) => {
  const r = await listRepos();
  if (!r.ok) return res.json({ repos: [], defaultRepo: config.defaultRepo, error: r.error });
  return res.json({ repos: r.data, defaultRepo: config.defaultRepo });
});

function sendGhError(res, r) {
  if (r.status === 404) return res.status(404).json({ error: r.error });
  if (r.status === 503) return res.status(503).json({ error: r.error });
  const msg = r.status === 401 || r.status === 403 ? `Token do GitHub inválido ou sem permissão: ${r.error}` : r.error;
  return res.status(502).json({ error: msg });
}

app.get('/api/repos/:owner/:repo/tree', requireAuth, async (req, res) => {
  const repo = `${req.params.owner}/${req.params.repo}`;
  if (!isValidRepo(repo)) return res.status(400).json({ error: 'Repositório inválido.' });

  const info = await getRepoInfo(repo);
  if (!info.ok) return sendGhError(res, info);
  const ref = typeof req.query.ref === 'string' && req.query.ref ? req.query.ref : info.data.default_branch;

  const tree = await getTree(repo, ref);
  if (!tree.ok) return sendGhError(res, tree);
  return res.json({ repo, ref, truncated: tree.truncated, files: tree.data });
});

app.get('/api/repos/:owner/:repo/file', requireAuth, async (req, res) => {
  const repo = `${req.params.owner}/${req.params.repo}`;
  const filePath = typeof req.query.path === 'string' ? req.query.path : '';
  if (!isValidRepo(repo)) return res.status(400).json({ error: 'Repositório inválido.' });
  if (!isValidPath(filePath)) return res.status(400).json({ error: 'Caminho de arquivo inválido.' });

  const info = await getRepoInfo(repo);
  if (!info.ok) return sendGhError(res, info);
  const ref = typeof req.query.ref === 'string' && req.query.ref ? req.query.ref : info.data.default_branch;

  const file = await getFile(repo, filePath, ref);
  if (!file.ok) return sendGhError(res, file);
  return res.json({ repo, ref, ...file.data });
});

app.post('/api/repos/:owner/:repo/commit', requireAuth, async (req, res) => {
  const repo = `${req.params.owner}/${req.params.repo}`;
  if (!isValidRepo(repo)) return res.status(400).json({ error: 'Repositório inválido.' });

  const { message, files } = req.body || {};
  const r = await commitFiles(repo, message, files);
  if (!r.ok) return sendGhError(res, r);
  return res.json(r.data);
});

// Conversa com o Gemini (escreve) e, em seguida, com outro modelo Gemini (revisa).
// A resposta chega em tempo real por Server-Sent Events.
app.post('/api/chat', requireAuth, async (req, res) => {
  const { repo, message, history, review } = req.body || {};
  if (!isValidRepo(repo)) return res.status(400).json({ error: 'Repositório inválido.' });
  const userMessage = typeof message === 'string' ? message.trim() : '';
  if (!userMessage || userMessage.length > 100000) {
    return res.status(400).json({ error: 'Mensagem vazia ou longa demais.' });
  }
  if (!writerConfigured()) {
    return res.status(503).json({ error: 'GEMINI_API_KEY não configurada no servidor.' });
  }

  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.flushHeaders?.();

  const controller = new AbortController();
  let closed = false;
  res.on('close', () => {
    if (!res.writableFinished) {
      closed = true;
      controller.abort();
    }
  });

  const emit = (event, data = {}) => {
    if (!closed && !res.writableEnded) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  };
  // Mantém a conexão viva atrás de proxies.
  const heartbeat = setInterval(() => {
    if (!closed && !res.writableEnded) res.write(': ping\n\n');
  }, 15000);

  try {
    emit('status', { phase: 'writer' });
    const result = await runWriterTurn({
      repo,
      history,
      userMessage,
      emit,
      signal: controller.signal,
    });
    emit('writer_done', {
      stop_reason: result.stopReason,
      usage: result.usage,
      staged: result.staged.length,
    });
    if (result.stopReason === 'max_iterations' && !closed) {
      emit('error', {
        message: `O modelo não concluiu o turno após ${25} etapas. As mudanças já preparadas continuam pendentes; peça o restante em uma nova mensagem.`,
      });
    }

    const wantsReview = review !== false;
    const hasCode = result.staged.length > 0 || /```/.test(result.finalText);
    if (wantsReview && !closed) {
      if (!geminiConfigured()) {
        emit('review_error', { message: 'GEMINI_API_KEY não configurada no servidor.' });
      } else if (!hasCode) {
        emit('review_skipped', { reason: 'Nenhum código foi produzido neste turno.' });
      } else {
        emit('review_start', {});
        try {
          await streamGeminiReview({
            userMessage,
            writerText: result.finalText,
            stagedFiles: result.staged,
            emit,
            signal: controller.signal,
          });
          emit('review_done', {});
        } catch (err) {
          console.error('[GEMINI]', err);
          emit('review_error', { message: describeGeminiError(err) });
        }
      }
    }
    emit('done', {});
  } catch (err) {
    console.error('[CHAT]', err);
    if (!closed) emit('error', { message: describeGeminiError(err) });
  } finally {
    clearInterval(heartbeat);
    if (!res.writableEnded) res.end();
  }
});

// ==========================================
// FRONT-END (PWA)
// ==========================================
if (fs.existsSync(distDir)) {
  app.use(
    express.static(distDir, {
      index: false,
      setHeaders(res, filePath) {
        // O service worker e a página inicial nunca ficam em cache: assim um novo deploy aparece.
        if (filePath.endsWith('sw.js') || filePath.endsWith('index.html')) {
          res.setHeader('Cache-Control', 'no-cache');
        }
      },
    }),
  );

  app.use((req, res, next) => {
    if (req.method !== 'GET' || req.path.startsWith('/api/')) return next();
    return res.sendFile(indexHtml);
  });
} else {
  app.use((req, res, next) => {
    if (req.path.startsWith('/api/')) return next();
    return res.status(503).send('Front-end ainda não compilado. Rode "npm run build".');
  });
}

// Erros não tratados (por exemplo, JSON malformado).
app.use((err, req, res, next) => {
  console.error('[ERRO]', err);
  if (res.headersSent) return next(err);
  return res.status(err.status || 500).json({ error: err.message || 'Erro interno.' });
});

app.listen(config.port, () => {
  console.log(`🚀 MestreCode rodando na porta ${config.port}`);
  console.log(`   Escrita: ${writerConfigured() ? config.geminiModel : 'não configurado'}`);
  console.log(`   Revisão: ${geminiConfigured() ? config.geminiReviewModel : 'não configurado'}`);
  console.log(`   GitHub: ${githubConfigured() ? config.defaultRepo : 'não configurado'}`);
});
