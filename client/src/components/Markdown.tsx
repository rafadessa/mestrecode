import { useMemo, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import hljs from 'highlight.js/lib/common';

function CodeBlock({ language, code }: { language: string; code: string }) {
  const [copied, setCopied] = useState(false);

  const html = useMemo(() => {
    const lang = language && hljs.getLanguage(language) ? language : '';
    // O highlight.js escapa o conteúdo: o HTML gerado é seguro para inserir.
    return lang ? hljs.highlight(code, { language: lang }).value : hljs.highlightAuto(code).value;
  }, [code, language]);

  async function copy() {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // Sem permissão de área de transferência: o usuário copia manualmente.
    }
  }

  return (
    <div className="code-block">
      <div className="code-head">
        <span>{language || 'código'}</span>
        <button type="button" onClick={() => void copy()}>
          {copied ? 'Copiado!' : 'Copiar'}
        </button>
      </div>
      <pre>
        <code dangerouslySetInnerHTML={{ __html: html }} />
      </pre>
    </div>
  );
}

export function Markdown({ text }: { text: string }) {
  return (
    <div className="markdown">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          code({ className, children }) {
            const match = /language-([\w+-]+)/.exec(className || '');
            const raw = String(children).replace(/\n$/, '');
            const isBlock = Boolean(match) || raw.includes('\n');
            if (!isBlock) return <code className="inline-code">{children}</code>;
            return <CodeBlock language={match?.[1] || ''} code={raw} />;
          },
          a({ href, children }) {
            return (
              <a href={href} target="_blank" rel="noreferrer noopener">
                {children}
              </a>
            );
          },
        }}
      >
        {text}
      </ReactMarkdown>
    </div>
  );
}
