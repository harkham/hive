// La réponse de Hive telle qu'on la lit à voix haute : sans Markdown, sans adresses ni liste de sources, découpée en
// phrases courtes (Chrome coupe les longues lectures). Sans rien du navigateur : testé avec node (test/voice.test.ts).

/** Du Markdown au texte à dire. */
export function toSpeech(markdown: string): string {
  let text = markdown
    // La liste « Sources : » que le harnais du chat ajoute à la fin : à lire dans le chat, pas à voix haute.
    .replace(/\n\s*Sources\s*:\s*\n[\s\S]*$/, '')
    .replace(/```[\s\S]*?```/g, ' Il y a un bloc de code, à lire dans le chat. ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/https?:\/\/\S+/g, '')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/(\*\*|__)(.+?)\1/g, '$2')
    .replace(/(^|[\s(])[*_]([^*_\n]+)[*_](?=[\s).,;:!?]|$)/g, '$1$2');
  const lines = text
    .split('\n')
    .map((line) =>
      line
        .replace(/^\s*#{1,6}\s+/, '')
        .replace(/^\s*>\s?/, '')
        .replace(/^\s*([-*+]|\d+[.)])\s+/, '')
        .replace(/\|/g, ', ')
        .replace(/^[\s,:-]+$/, '')
        .trim(),
    )
    .filter(Boolean)
    // Une ligne (titre, élément de liste) devient une phrase.
    .map((line) => (/[.!?…:;]$/.test(line) ? line : `${line}.`));
  text = lines.join(' ');
  // Une adresse retirée laisse parfois un espace devant le point ou la virgule (« sur . »).
  return text.replace(/\s+([.,])/g, '$1').replace(/\s{2,}/g, ' ').trim();
}

/** Découpe en morceaux de phrases d'au plus `max` caractères, coupés à la ponctuation, sinon aux espaces. */
export function sentences(text: string, max = 200): string[] {
  const parts: string[] = [];
  for (const sentence of text.split(/(?<=[.!?…])\s+/)) {
    let rest = sentence.trim();
    while (rest.length > max) {
      const window = rest.slice(0, max);
      const cut = Math.max(window.lastIndexOf(', '), window.lastIndexOf('; '), window.lastIndexOf(' : '));
      const at = cut > max / 3 ? cut + 1 : window.lastIndexOf(' ') > 0 ? window.lastIndexOf(' ') : max;
      parts.push(rest.slice(0, at).trim());
      rest = rest.slice(at).trim();
    }
    if (!rest) continue;
    // Les phrases courtes se suivent dans le même morceau : moins de pauses entre deux lectures.
    const last = parts.at(-1);
    if (last && last.length + rest.length + 1 <= max && /[.!?…]$/.test(last)) parts[parts.length - 1] = `${last} ${rest}`;
    else parts.push(rest);
  }
  return parts;
}

/**
 * Les formules qui terminent la conversation vocale, quand la phrase dite n'est que cela (« Terminé. », « Merci, c'est
 * tout », « Au revoir Hive ») : une phrase plus longue (« termine ma liste de courses ») part à Hive. Comparées sans
 * accents, ponctuation ni majuscules, car la dictée écrit parfois « terminer » pour « terminé ».
 */
const STOP_PHRASES = new Set(['termine', 'terminer', 'c est termine', 'stop', 'arrete', 'arreter', 'c est tout', 'merci c est tout', 'au revoir']);

export function isStopPhrase(text: string): boolean {
  const plain = text
    .toLowerCase()
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    // « Hive » avant ou après la formule : « Stop, Hive », « Hive, c'est terminé ».
    .replace(/^hive /, '')
    .replace(/ hive$/, '');
  return STOP_PHRASES.has(plain);
}
