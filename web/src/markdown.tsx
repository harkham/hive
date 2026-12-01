// Un rendu Markdown minimal et sûr pour les réponses du chat. Il produit des éléments React, jamais du HTML brut :
// une réponse peut recopier du contenu venu du web, et rien ne doit pouvoir s'exécuter dans l'interface (qui garde
// tes secrets). Les liens n'acceptent que http, https et mailto.
//
// Pris en charge : paragraphes, titres, listes (à puces, numérotées), citations, blocs de code, tableaux, séparateurs ;
// dans le texte : `code`, **gras**, *italique*, [liens](https://…) et adresses web nues.
import type { ReactNode } from 'react';

const SAFE_URL = /^(https?:|mailto:)/i;

function link(href: string, label: ReactNode, key: string): ReactNode {
  if (!SAFE_URL.test(href)) return <span key={key}>{label}</span>;
  return (
    <a key={key} href={href} target="_blank" rel="noopener noreferrer">
      {label}
    </a>
  );
}

// Dans l'ordre : code, lien [texte](url), adresse nue, gras, italique (* ou _ hors des mots, pour laisser snake_case).
const INLINE =
  /(`[^`\n]+`)|(\[[^\]\n]+\]\([^)\s]+\))|(https?:\/\/[^\s<>()]+[^\s<>().,;:!?'"»])|(\*\*[^*\n]+\*\*)|((?<![\w*])\*[^*\s][^*\n]*\*(?![\w*])|(?<!\w)_[^_\s][^_\n]*_(?!\w))/g;

export function inline(text: string, prefix = 'i'): ReactNode[] {
  const out: ReactNode[] = [];
  let last = 0;
  let n = 0;
  for (const match of text.matchAll(INLINE)) {
    const index = match.index ?? 0;
    if (index > last) out.push(text.slice(last, index));
    const key = `${prefix}-${n++}`;
    const [token, code, mdLink, url, bold, italic] = match;
    if (code) out.push(<code key={key}>{code.slice(1, -1)}</code>);
    else if (mdLink) {
      const [, label = '', href = ''] = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(mdLink) ?? [];
      out.push(link(href, inline(label, key), key));
    } else if (url) out.push(link(url, url, key));
    else if (bold) out.push(<strong key={key}>{inline(bold.slice(2, -2), key)}</strong>);
    else if (italic) out.push(<em key={key}>{inline(italic.slice(1, -1), key)}</em>);
    else out.push(token);
    last = index + token.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

const BULLET = /^\s*[-*+]\s+/;
const NUMBER = /^\s*\d+[.)]\s+/;
const FENCE = /^\s*```/;
const HEADING = /^(#{1,6})\s+(.*)$/;
const RULE = /^\s*([-*_])(\s*\1){2,}\s*$/;
const TABLE_SEPARATOR = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;

const cells = (row: string) =>
  row
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((cell) => cell.trim());

export function Markdown({ text }: { text: string }) {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const blocks: ReactNode[] = [];
  let i = 0;
  const key = () => `b${blocks.length}`;

  while (i < lines.length) {
    const line = lines[i]!;

    if (!line.trim()) {
      i++;
      continue;
    }

    if (FENCE.test(line)) {
      const body: string[] = [];
      i++;
      while (i < lines.length && !FENCE.test(lines[i]!)) body.push(lines[i++]!);
      i++; // la clôture
      blocks.push(
        <pre key={key()} className="md-code">
          <code>{body.join('\n')}</code>
        </pre>,
      );
      continue;
    }

    const heading = HEADING.exec(line);
    if (heading) {
      // Dans une réponse, les titres restent modestes : # et ## deviennent h3, les suivants h4.
      const Tag = heading[1]!.length <= 2 ? 'h3' : 'h4';
      blocks.push(<Tag key={key()}>{inline(heading[2]!, key())}</Tag>);
      i++;
      continue;
    }

    if (RULE.test(line)) {
      blocks.push(<hr key={key()} />);
      i++;
      continue;
    }

    if (line.trim().startsWith('|') && TABLE_SEPARATOR.test(lines[i + 1] ?? '')) {
      const head = cells(line);
      const rows: string[][] = [];
      i += 2;
      while (i < lines.length && lines[i]!.trim().startsWith('|')) rows.push(cells(lines[i++]!));
      const k = key();
      blocks.push(
        <div key={k} className="md-table">
          <table>
            <thead>
              <tr>
                {head.map((cell, c) => (
                  <th key={c}>{inline(cell, `${k}h${c}`)}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row, r) => (
                <tr key={r}>
                  {head.map((_, c) => (
                    <td key={c}>{inline(row[c] ?? '', `${k}r${r}c${c}`)}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>,
      );
      continue;
    }

    if (BULLET.test(line) || NUMBER.test(line)) {
      const ordered = NUMBER.test(line);
      const pattern = ordered ? NUMBER : BULLET;
      const items: string[] = [];
      while (i < lines.length && lines[i]!.trim()) {
        const current = lines[i]!;
        if (pattern.test(current)) items.push(current.replace(pattern, ''));
        else if (/^\s+\S/.test(current) && items.length > 0) items[items.length - 1] += `\n${current.trim()}`; // suite de l'élément
        else break;
        i++;
      }
      const k = key();
      const children = items.map((item, n) => <li key={n}>{inlineLines(item, `${k}-${n}`)}</li>);
      blocks.push(ordered ? <ol key={k}>{children}</ol> : <ul key={k}>{children}</ul>);
      continue;
    }

    if (line.trimStart().startsWith('>')) {
      const quoted: string[] = [];
      while (i < lines.length && lines[i]!.trimStart().startsWith('>')) quoted.push(lines[i++]!.replace(/^\s*>\s?/, ''));
      blocks.push(
        <blockquote key={key()}>
          <Markdown text={quoted.join('\n')} />
        </blockquote>,
      );
      continue;
    }

    // Paragraphe : jusqu'à la prochaine ligne vide ou le prochain bloc.
    const para: string[] = [];
    while (
      i < lines.length &&
      lines[i]!.trim() &&
      !FENCE.test(lines[i]!) &&
      !HEADING.test(lines[i]!) &&
      !BULLET.test(lines[i]!) &&
      !NUMBER.test(lines[i]!) &&
      !lines[i]!.trimStart().startsWith('>')
    ) {
      para.push(lines[i++]!);
    }
    const k = key();
    blocks.push(<p key={k}>{inlineLines(para.join('\n'), k)}</p>);
  }

  return <div className="markdown">{blocks}</div>;
}

/** Du texte sur plusieurs lignes : les retours à la ligne sont gardés. */
function inlineLines(text: string, prefix: string): ReactNode[] {
  return text.split('\n').flatMap((part, n) => (n === 0 ? inline(part, `${prefix}l${n}`) : [<br key={`${prefix}br${n}`} />, ...inline(part, `${prefix}l${n}`)]));
}
