import { useMemo } from 'react';
import { diffLines } from 'diff';

const CONTEXT = 3;

interface LineProps {
  text: string;
  cls: string;
  marker: string;
}

function Line({ text, cls, marker }: LineProps) {
  return (
    <div className={`diff-line ${cls}`}>
      <span className="diff-marker">{marker}</span>
      <span className="diff-text">{text || ' '}</span>
    </div>
  );
}

export function DiffView({ previous, content }: { previous: string | null; content: string }) {
  const parts = useMemo(() => diffLines(previous ?? '', content), [previous, content]);

  return (
    <div className="diff">
      {parts.map((part, index) => {
        const lines = part.value.split('\n');
        if (lines[lines.length - 1] === '') lines.pop();

        const cls = part.added ? 'added' : part.removed ? 'removed' : 'same';
        const marker = part.added ? '+' : part.removed ? '-' : ' ';

        // Trechos longos sem alteração: mostra só o começo e o fim.
        if (!part.added && !part.removed && lines.length > CONTEXT * 2 + 2) {
          const hidden = lines.length - CONTEXT * 2;
          return (
            <div key={index}>
              {lines.slice(0, CONTEXT).map((line, i) => (
                <Line key={`h${i}`} text={line} cls={cls} marker={marker} />
              ))}
              <div className="diff-gap">… {hidden} linhas sem alteração …</div>
              {lines.slice(-CONTEXT).map((line, i) => (
                <Line key={`t${i}`} text={line} cls={cls} marker={marker} />
              ))}
            </div>
          );
        }

        return (
          <div key={index}>
            {lines.map((line, i) => (
              <Line key={i} text={line} cls={cls} marker={marker} />
            ))}
          </div>
        );
      })}
    </div>
  );
}
