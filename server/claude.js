import Anthropic from '@anthropic-ai/sdk';
import { config } from './config.js';
import { getRepoInfo, getTree, getFile, isValidPath, MAX_FILE_BYTES } from './github.js';

const MAX_ITERATIONS = 25;
const MAX_TREE_ITEMS = 1500;
const MAX_HISTORY_MESSAGES = 40;
const MAX_HISTORY_CHARS = 200000;

let client = null;

function getClient() {
  if (!client) client = new Anthropic({ apiKey: config.anthropicApiKey });
  return client;
}

export function claudeConfigured() {
  return Boolean(config.anthropicApiKey);
}

export function describeClaudeError(err) {
  if (err instanceof Anthropic.AuthenticationError) {
    return 'Chave da Anthropic inválida. Confira ANTHROPIC_API_KEY no servidor.';
  }
  if (err instanceof Anthropic.PermissionDeniedError) {
    return 'A chave da Anthropic não tem permissão para este modelo.';
  }
  if (err instanceof Anthropic.RateLimitError) {
    return 'Limite de requisições da Anthropic atingido. Aguarde alguns instantes e tente de novo.';
  }
  if (err instanceof Anthropic.BadRequestError) {
    return `Pedido recusado pela Anthropic: ${err.message}`;
  }
  if (err instanceof Anthropic.APIConnectionError) {
    return 'Não foi possível conectar à Anthropic. Verifique a rede do servidor e tente de novo.';
  }
  if (err instanceof Anthropic.APIError) {
    return `Erro da Anthropic (${err.status}): ${err.message}`;
  }
  return err?.message || 'Erro interno ao falar com o Claude.';
}

// Ferramentas do Claude. Com eager_input_streaming o conteúdo chega em partes
// enquanto é gerado; por isso a entrada é validada aqui antes de executar.
const TOOLS = [
  {
    name: 'list_files',
    description:
      'Lista os arquivos de código do repositório no GitHub. Chame esta ferramenta antes de ler ou alterar qualquer arquivo, para conhecer a estrutura do projeto.',
    eager_input_streaming: true,
    input_schema: {
      type: 'object',
      properties: {
        path_prefix: {
          type: 'string',
          description: 'Prefixo opcional para filtrar o resultado, por exemplo "server/" ou "client/src/".',
        },
      },
      required: [],
      additionalProperties: false,
    },
  },
  {
    name: 'read_file',
    description:
      'Lê o conteúdo completo de um arquivo do repositório. Chame antes de modificar um arquivo existente, para escrever o conteúdo novo sem perder nada do que já existe.',
    eager_input_streaming: true,
    input_schema: {
      type: 'object',
      properties: {
        path: {
          type: 'string',
          description: 'Caminho do arquivo relativo à raiz do repositório, por exemplo "server/index.js".',
        },
      },
      required: ['path'],
      additionalProperties: false,
    },
  },
  {
    name: 'write_file',
    description:
      'Prepara a gravação de um arquivo no repositório. O conteúdo fica pendente até o usuário aprovar e confirmar o commit no GitHub. Chame uma vez por arquivo, sempre com o conteúdo completo do arquivo (nunca trechos ou reticências).',
    eager_input_streaming: true,
    input_schema: {
      type: 'object',
      properties: {
        path: {
          type: 'string',
          description: 'Caminho do arquivo relativo à raiz do repositório, por exemplo "server/index.js".',
        },
        content: {
          type: 'string',
          description: 'Conteúdo completo do arquivo, do primeiro ao último caractere.',
        },
      },
      required: ['path', 'content'],
      additionalProperties: false,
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

function buildMessages(repo, history, userMessage) {
  const messages = [];
  for (const m of Array.isArray(history) ? history.slice(-MAX_HISTORY_MESSAGES) : []) {
    const content = typeof m?.content === 'string' ? m.content.slice(0, MAX_HISTORY_CHARS) : '';
    if (!content || (m.role !== 'user' && m.role !== 'assistant')) continue;
    messages.push({ role: m.role, content });
  }
  // A API exige que a primeira mensagem seja do usuário.
  while (messages.length && messages[0].role !== 'user') messages.shift();
  messages.push({ role: 'user', content: `[Repositório: ${repo}]\n\n${userMessage}` });
  return messages;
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

// Executa um turno completo do Claude: pode chamar ferramentas várias vezes e
// só termina quando o modelo responde sem pedir nenhuma.
export async function runClaudeTurn({ repo, history, userMessage, emit, signal }) {
  const anthropic = getClient();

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

  const messages = buildMessages(repo, history, userMessage);
  const usage = { input_tokens: 0, output_tokens: 0 };
  let stopReason = 'end_turn';
  let finalText = '';
  let jsonRetries = 0;

  for (let iteration = 0; iteration < MAX_ITERATIONS; iteration++) {
    const params = {
      model: config.claudeModel,
      max_tokens: 64000,
      system: SYSTEM_PROMPT,
      tools: TOOLS,
      thinking: { type: 'adaptive' },
      output_config: { effort: config.claudeEffort },
      cache_control: { type: 'ephemeral' },
      messages,
    };

    const stream = config.claudeFallbacks
      ? anthropic.beta.messages.stream(
          { ...params, betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' },
          { signal },
        )
      : anthropic.messages.stream(params, { signal });

    let currentToolId = null;
    let message;
    try {
      for await (const event of stream) {
        if (event.type === 'content_block_start') {
          if (event.content_block.type === 'tool_use') {
            currentToolId = event.content_block.id;
            emit('tool_start', { id: currentToolId, name: event.content_block.name });
          }
        } else if (event.type === 'content_block_delta') {
          if (event.delta.type === 'text_delta') {
            emit('text', { delta: event.delta.text });
          } else if (event.delta.type === 'input_json_delta' && currentToolId) {
            emit('tool_input', { id: currentToolId, delta: event.delta.partial_json });
          }
        } else if (event.type === 'content_block_stop') {
          currentToolId = null;
        }
      }
      message = await stream.finalMessage();
      jsonRetries = 0;
    } catch (err) {
      // Entrada de ferramenta que não pôde ser lida ou conexão que caiu no meio:
      // repete o turno um número limitado de vezes. Erros da API são repassados.
      if (err instanceof Anthropic.APIError || jsonRetries++ >= 2) throw err;
      console.error('[CLAUDE] Entrada de ferramenta inválida ou conexão interrompida; repetindo o turno.');
      continue;
    }

    usage.input_tokens += message.usage?.input_tokens || 0;
    usage.output_tokens += message.usage?.output_tokens || 0;
    stopReason = message.stop_reason || 'end_turn';

    if (message.stop_reason === 'refusal') {
      const category = message.stop_details?.category || 'não informada';
      emit('refusal', { category });
      break;
    }

    if (message.stop_reason === 'pause_turn') {
      messages.push({ role: 'assistant', content: message.content });
      continue;
    }

    const toolUses = message.content.filter((b) => b.type === 'tool_use');
    if (toolUses.length === 0) {
      finalText = message.content
        .filter((b) => b.type === 'text')
        .map((b) => b.text)
        .join('');
      break;
    }

    // Uma entrada cortada pelo limite de tokens costuma parecer válida: não execute.
    if (message.stop_reason === 'max_tokens') {
      throw new Error('A alteração ficou grande demais para uma única resposta. Peça a mudança em partes menores.');
    }

    messages.push({ role: 'assistant', content: message.content });

    const results = [];
    for (const tool of toolUses) {
      const parsed = parseToolInput(tool.name, tool.input);
      if (!parsed) {
        results.push({
          type: 'tool_result',
          tool_use_id: tool.id,
          is_error: true,
          content: JSON.stringify({ INVALID_JSON: JSON.stringify(tool.input) }),
        });
        continue;
      }
      let out;
      try {
        out = await executeTool(ctx, tool.name, parsed, tool.id);
      } catch (err) {
        out = { isError: true, content: `Erro ao executar ${tool.name}: ${err.message}` };
      }
      results.push({
        type: 'tool_result',
        tool_use_id: tool.id,
        ...(out.isError ? { is_error: true } : {}),
        content: out.content,
      });
    }
    messages.push({ role: 'user', content: results });
  }

  return {
    stopReason,
    finalText,
    usage,
    staged: Array.from(ctx.staged.values()),
  };
}
