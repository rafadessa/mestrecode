# MestreCode

PWA de código: **o Gemini escreve, outro modelo Gemini revisa e o GitHub grava**.

Você descreve o que quer em português, o modelo lê e altera os arquivos do repositório, um segundo modelo aponta problemas no que foi produzido e nada vai para o GitHub sem a sua aprovação.

## Como funciona

1. **Chat** — você pede uma alteração. O modelo usa três ferramentas: listar arquivos, ler arquivo e escrever arquivo.
2. **Mudanças** — o que o modelo escreve fica pendente. Você vê o diff de cada arquivo e decide.
3. **Commit** — ao confirmar, o app grava tudo em um único commit no GitHub.
4. **Revisão** — ao final do turno, outro modelo Gemini revisa o código produzido. O botão "Aplicar as correções" manda a revisão de volta para o modelo que escreve.

A conversa e as mudanças pendentes ficam salvas no navegador, separadas por repositório.

## O que o app precisa para funcionar

| Variável | Para que serve |
|---|---|
| `APP_PASSWORD` | Senha de acesso ao app. Obrigatória. |
| `JWT_SECRET` | Segredo que assina o login. Gere com `openssl rand -hex 32`. |
| `GEMINI_API_KEY` | Chave do Google AI Studio. Sem ela, o app não consegue conversar. |
| `GITHUB_TOKEN` | Token do GitHub com permissão de leitura e escrita nos repositórios usados. |
| `GITHUB_REPO` | Repositório padrão, no formato `dono/nome`. |
| `PORT` | Porta do servidor. Padrão: `3000`. |

Opcionais: `GEMINI_MODEL` (modelo que escreve; padrão `gemini-4-hydrogen`), `GEMINI_REVIEW_MODEL` (modelo que revisa; padrão `gemini-3.8-flash`) e `GEMINI_THINKING_LEVEL` (nível de raciocínio; vazio usa o padrão do modelo). Os dois modelos padrão fazem parte do nível gratuito do Google AI Studio.

O arquivo `.env.example` traz o modelo completo.

### Onde obter cada chave

- **Gemini:** em [aistudio.google.com/apikey](https://aistudio.google.com/apikey). A assinatura "Gemini Pro" não dá acesso à API; o Google AI Studio tem nível gratuito e cobrança avulsa.
- **GitHub:** em Settings → Developer settings → Personal access tokens → Fine-grained tokens. Em "Repository access", escolha apenas os repositórios que o app vai usar; em "Permissions → Repository", dê **Contents: Read and write**.

As chaves ficam só no servidor. O navegador nunca recebe nenhuma delas.

## Rodar localmente

Requer Node.js 22 ou superior.

```bash
npm install
cp .env.example .env   # preencha as variáveis
npm run build          # compila o front-end em dist/
npm start              # sobe o servidor em http://localhost:3000
```

Para desenvolver com recarga automática, rode `npm run dev:server` e `npm run dev:client` em terminais separados; o Vite encaminha `/api` para a porta 3000.

## Deploy no Easypanel

1. Crie um serviço apontando para este repositório, com build por **Dockerfile**.
2. Defina as variáveis da tabela acima. `PORT` deve ser `3000`.
3. Publique. O app fica acessível pelo domínio do serviço; use HTTPS.
4. No celular, abra o endereço e use "Adicionar à tela de início" para instalar como aplicativo.

## Segurança

- O app exige senha. Não use uma senha fraca: quem entrar gasta as suas chaves.
- O token do GitHub deve ser restrito aos repositórios necessários, com o mínimo de permissões.
- O modelo não grava segredos em arquivos: o prompt do sistema proíbe, mas a revisão ajuda a conferir.

## Limites

- Arquivos de até 400 KB. Arquivos binários e pastas como `node_modules` e `dist` não aparecem na listagem.
- O commit cria e altera arquivos; não apaga.
- O histórico da conversa fica no navegador: limpar os dados do site apaga o histórico.
- No nível gratuito do Google AI Studio os limites são por minuto e por dia, e valem para o projeto inteiro. Um turno pode usar várias requisições (uma por etapa de ferramenta, mais a revisão); quando o limite por minuto é atingido, o app espera e tenta de novo sozinho.
- No nível gratuito o Google informa que o conteúdo enviado pode ser usado para melhorar seus produtos. Não use o app com código que não possa sair do seu controle. No nível pago esse uso é desligado.
