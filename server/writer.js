import { config } from './config.js';
import { getAI, callWithRetry } from './gemini.js';
import { getRepoInfo, getTree, getFile, isValidPath, MAX_FILE_BYTES } from './github.js';

const MAX_ITERATIONS = 25;
const MAX_TREE_ITEMS = 1500;
const MAX_HISTORY_MESSAGES = 40;
const MAX_HISTORY_CHARS = 200000;

// Motivos de encerramento em que o modelo não pode continuar o turno.
const BLOCKED_REASONS = new Set(['SAFETY', 'RECITATION', 'BLOCKLIST', 'PROHIBITED_CONTENT', 'SPII', 'IMAGE_SAFETY']);

export function writerConfigured() {
  return Boolean(config.geminiApiKey);
}

// Ferramentas do modelo que escreve. A API do Gemini entrega os argumentos de
// cada chamada de uma só vez (não há streaming parcial), então a entrada é
// validada aqui antes de executar.
const TOOLS = [
  {
    name: 'list_files',
    description:
      'Lista os arquivos de código do repositório no GitHub. Chame esta ferramenta antes de ler ou alterar qualquer arquivo, para conhecer a estrutura do projeto.',
    parameters: {
      type: 'OBJECT',
      properties: {
        path_prefix: {
          type: 'STRING',
          description: 'Prefixo opcional para filtrar o resultado, por exemplo "server/" ou "client/src/".',
        },
      },
    },
  },
  {
    name: 'read_file',
    description:
      'Lê o conteúdo completo de um arquivo do repositório. Chame antes de modificar um arquivo existente, para escrever o conteúdo novo sem perder nada do que já existe.',
    parameters: {
      type: 'OBJECT',
      properties: {
        path: {
          type: 'STRING',
          description: 'Caminho do arquivo relativo à raiz do repositório, por exemplo "server/index.js".',
        },
      },
      required: ['path'],
    },
  },
  {
    name: 'write_file',
    description:
      'Prepara a gravação de um arquivo no repositório. O conteúdo fica pendente até o usuário aprovar e confirmar o commit no GitHub. Chame uma vez por arquivo, sempre com o conteúdo completo do arquivo (nunca trechos ou reticências).',
    parameters: {
      type: 'OBJECT',
      properties: {
        path: {
          type: 'STRING',
          description: 'Caminho do arquivo relativo à raiz do repositório, por exemplo "server/index.js".',
        },
        content: {
          type: 'STRING',
          description: 'Conteúdo completo do arquivo, do primeiro ao último caractere.',
        },
      },
      required: ['path', 'content'],
    },
  },
];

const SYSTEM_PROMPT = `Você é o MestreCode, um assistente de programação que trabalha direto em um repositório do GitHub.

Como você trabalha:
- Responda sempre em português do Brasil. Código, nomes de arquivos e mensagens de commit seguem o padrão do repositório.
- Você tem três ferramentas: list_files, read_file e write_file. Use list_files para conhecer a estrutura antes de ler ou alterar arquivos. Use read_file antes de modificar um arquivo existente.
- Para alterar ou criar arquivos, use write_file com o conteúdo COMPLETO do arquivo. Nunca grave trechos incompletos nem use reticências para omitir código.
- O que você grava com write_file fica pendente até o usuário aprovar e confirmar o commit. Nunca diga que o commit já foi feito.
- Não grave segredos (chaves de API, tokens, senhas) em nenhum arquivo. Se o usuário pedir, explique o risco e use variáveis de ambiente.
- Ao terminar, resuma de forma objetiva o que foi alterado e o que ficou pendente.
- Se o pedido for ambíguo ou arriscado, explique a dúvida antes de alterar arquivos.
- Não invente arquivos, bibliotecas ou comandos: confira com list_files e read_file.`;

// Valida a entrada que o modelo produziu. Retorna null quando não serve.
function parseToolInput(name, input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  if (name === 'list_files') {
    const prefix = input.path_prefix ?? '';
    return typeof prefix === 'string' ? { path_prefix: prefix } : null;
  }
  if (name === 'read_file') {
    return typeof input.path === 'string' ? { path: input.path } : null;
  }
  if (name === 'write_file') {
    return typeof input.path === 'string' && typeof input.content === 'string'
      ? { path: input.path, content: input.content }
      : null;
  }
  return null;
}

function buildContents(repo, history, userMessage) {
  const contents = [];
  for (const m of Array.isArray(history) ? history.slice(-MAX_HISTORY_MESSAGES) : []) {
    const text = typeof m?.content === 'string' ? m.content.slice(0, MAX_HISTORY_CHARS) : '';
    if (!text || (m.role !== 'user' && m.role !== 'assistant')) continue;
    contents.push({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text }] });
  }
  // A conversa precisa começar pelo usuário.
  while (contents.length && contents[0].role !== 'user') contents.shift();
  contents.push({ role: 'user', parts: [{ text: `[Repositório: ${repo}]\n\n${userMessage}` }] });
  return contents;
}

function functionResponse(call, payload) {
  const response = { name: call.name, response: payload };
  if (call.id) response.id = call.id;
  return { functionResponse: response };
}

async function executeTool(ctx, name, input, toolId) {
  const { repo, branch, emit } = ctx;

  if (name === 'list_files') {
    if (!ctx.tree) {
      const r = await getTree(repo, branch);
      if (!r.ok) {
        emit('tool_result', { id: toolId, name, ok: false, summary: r.error });
        return { isError: true, content: `Erro ao listar arquivos: ${r.error}` };
      }
      ctx.tree = r.data;
    }
    const prefix = input.path_prefix || '';
    const all = ctx.tree.filter((f) => f.path.startsWith(prefix));
    const shown = all.slice(0, MAX_TREE_ITEMS);
    const list = shown.map((f) => `${f.path} (${f.size} bytes)`).join('\n');
    emit('tool_result', { id: toolId, name, ok: true, summary: `${all.length} arquivo(s)` });
    return {
      content:
        `Arquivos do repositório ${repo}${prefix ? ` com o prefixo "${prefix}"` : ''}:\n${list || '(nenhum)'}` +
        (all.length > shown.length
          ? `\n\nMostrando os primeiros ${shown.length} de ${all.length}. Use path_prefix para filtrar.`
          : ''),
    };
  }

  if (name === 'read_file') {
    if (!isValidPath(input.path)) {
      emit('tool_result', { id: toolId, name, ok: false, summary: 'caminho inválido' });
      return { isError: true, content: 'Caminho inválido. Use um caminho relativo à raiz do repositório, sem "..".' };
    }
    if (ctx.files.has(input.path)) {
      emit('tool_result', { id: toolId, name, ok: true, summary: input.path });
      return { content: `Conteúdo de ${input.path}:\n\n${ctx.files.get(input.path)}` };
    }
    const r = await getFile(repo, input.path, branch);
    if (!r.ok) {
      emit('tool_result', { id: toolId, name, ok: false, summary: `${input.path}: ${r.error}` });
      return { isError: true, content: `Não foi possível ler ${input.path}: ${r.error}` };
    }
    ctx.files.set(input.path, r.data.content);
    emit('tool_result', { id: toolId, name, ok: true, summary: input.path });
    return { content: `Conteúdo de ${input.path}:\n\n${r.data.content}` };
  }

  if (name === 'write_file') {
    if (!isValidPath(input.path)) {
      emit('tool_result', { id: toolId, name, ok: false, summary: 'caminho inválido' });
      return { isError: true, content: 'Caminho inválido. Use um caminho relativo à raiz do repositório, sem "..".' };
    }
    if (Buffer.byteLength(input.content, 'utf8') > MAX_FILE_BYTES) {
      emit('tool_result', { id: toolId, name, ok: false, summary: `${input.path}: arquivo grande demais` });
      return {
        isError: true,
        content: `O conteúdo de ${input.path} excede o limite de ${MAX_FILE_BYTES} bytes. Divida a alteração em arquivos menores.`,
      };
    }

    // Descobre se o arquivo já existe, para saber se é criação ou atualização.
    let previous = ctx.files.get(input.path) ?? null;
    if (previous === null && !ctx.checked.has(input.path)) {
      const r = await getFile(repo, input.path, branch);
      previous = r.ok ? r.data.content : null;
      if (r.ok) ctx.files.set(input.path, previous);
    }
    ctx.checked.add(input.path);

    const action = previous === null ? 'create' : 'update';
    ctx.staged.set(input.path, { path: input.path, content: input.content, previous, action });
    ctx.files.set(input.path, input.content);
    emit('staged', { path: input.path, content: input.content, previous, action });
    emit('tool_result', { id: toolId, name, ok: true, summary: input.path, action });
    return {
      content:
        `Alteração preparada para ${input.path} (${action === 'create' ? 'novo arquivo' : 'atualização'}). ` +
        'O usuário ainda precisa aprovar e confirmar o commit no GitHub. Siga com os próximos passos e, ao final, resuma o que foi alterado.',
    };
  }

  return { isError: true, content: `Ferramenta desconhecida: ${name}` };
}

// Executa um turno completo do modelo que escreve: pode chamar ferramentas várias
// vezes e só termina quando responde sem pedir nenhuma.
export async function runWriterTurn({ repo, history, userMessage, emit, signal }) {
  const info = await getRepoInfo(repo);
  if (!info.ok) throw new Error(`Não foi possível acessar o repositório ${repo}: ${info.error}`);

  const ctx = {
    repo,
    branch: info.data.default_branch,
    tree: null,
    files: new Map(),
    checked: new Set(),
    staged: new Map(),
    emit,
  };

  const contents = buildContents(repo, history, userMessage);
  const usage = { input_tokens: 0, output_tokens: 0 };
  let stopReason = 'end_turn';
  let finalText = '';
  let finished = false;

  for (let iteration = 0; iteration < MAX_ITERATIONS && !finished; iteration++) {
    const stream = await callWithRetry(
      () =>
        getAI().models.generateContentStream({
          model: config.geminiModel,
          contents,
          config: {
            systemInstruction: SYSTEM_PROMPT,
            tools: [{ functionDeclarations: TOOLS }],
            abortSignal: signal,
            ...(config.geminiThinkingLevel ? { thinkingConfig: { thinkingLevel: config.geminiThinkingLevel } } : {}),
          },
        }),
      { emit, signal },
    );

    // As partes voltam ao modelo exatamente como vieram (inclusive assinaturas de
    // raciocínio), então são guardadas sem modificar.
    const turn = { parts: [], text: '', calls: [], finishReason: null, blocked: null };
    let lastUsage = null;
    for await (const chunk of stream) {
      if (chunk.promptFeedback?.blockReason) turn.blocked = chunk.promptFeedback.blockReason;
      if (chunk.usageMetadata) lastUsage = chunk.usageMetadata;
      const candidate = chunk.candidates?.[0];
      if (!candidate) continue;
      if (candidate.finishReason) turn.finishReason = candidate.finishReason;
      for (const part of candidate.content?.parts || []) {
        turn.parts.push(part);
        if (part.thought) continue;
        if (typeof part.text === 'string' && part.text) {
          turn.text += part.text;
          emit('text', { delta: part.text });
        }
        if (part.functionCall) turn.calls.push(part.functionCall);
      }
    }

    usage.input_tokens += lastUsage?.promptTokenCount || 0;
    usage.output_tokens += (lastUsage?.candidatesTokenCount || 0) + (lastUsage?.thoughtsTokenCount || 0);

    if (turn.blocked || BLOCKED_REASONS.has(turn.finishReason)) {
      stopReason = 'refusal';
      emit('refusal', { category: turn.blocked || turn.finishReason });
      break;
    }

    if (turn.calls.length === 0) {
      finalText = turn.text;
      stopReason = turn.finishReason === 'MAX_TOKENS' ? 'max_tokens' : 'end_turn';
      finished = true;
      break;
    }

    // Uma entrada cortada pelo limite de tokens costuma parecer válida: não execute.
    if (turn.finishReason === 'MAX_TOKENS') {
      throw new Error('A alteração ficou grande demais para uma única resposta. Peça a mudança em partes menores.');
    }

    contents.push({ role: 'model', parts: turn.parts });

    const responses = [];
    for (const [index, call] of turn.calls.entries()) {
      const toolId = call.id || `call_${iteration}_${index}`;
      const name = call.name || '';
      emit('tool_start', { id: toolId, name });

      const parsed = parseToolInput(name, call.args);
      if (!parsed) {
        emit('tool_result', { id: toolId, name, ok: false, summary: 'argumentos inválidos' });
        responses.push(
          functionResponse(call, {
            error: `Argumentos inválidos para ${name || 'a ferramenta'}. Chame de novo com os campos corretos.`,
          }),
        );
        continue;
      }

      let out;
      try {
        out = await executeTool(ctx, name, parsed, toolId);
      } catch (err) {
        out = { isError: true, content: `Erro ao executar ${name}: ${err.message}` };
      }
      responses.push(functionResponse(call, out.isError ? { error: out.content } : { output: out.content }));
    }
    contents.push({ role: 'user', parts: responses });
  }

  if (!finished && stopReason !== 'refusal') stopReason = 'max_iterations';

  return {
    stopReason,
    finalText,
    usage,
    staged: Array.from(ctx.staged.values()),
  };
}
