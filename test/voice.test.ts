// Le texte lu à voix haute en conversation vocale (web/src/voice-text.ts) : sans Markdown, adresses ni sources.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sentences, toSpeech } from '../web/src/voice-text.ts';

test('le Markdown devient des phrases à dire ; adresses, code et liste des sources ne sont pas lus', () => {
  const reply = [
    '## Météo à Grenoble',
    '',
    'Il fera **8 °C** cet après-midi, avec un ciel *dégagé*. Détails sur [Météo-France](https://meteofrance.com/grenoble).',
    '',
    '- Matin : 3 °C',
    '- Soir : 5 °C',
    '',
    '```js',
    'console.log("pas lu")',
    '```',
    'Voir aussi https://exemple.fr/page pour plus.',
    '',
    'Sources :',
    '- [Météo-France](https://meteofrance.com/grenoble)',
  ].join('\n');
  assert.equal(
    toSpeech(reply),
    'Météo à Grenoble. Il fera 8 °C cet après-midi, avec un ciel dégagé. Détails sur Météo-France. Matin : 3 °C. Soir : 5 °C. Il y a un bloc de code, à lire dans le chat. Voir aussi pour plus.',
  );
});

test('découpage en morceaux courts, coupés à la ponctuation puis aux espaces', () => {
  assert.deepEqual(sentences('Bonjour. Ça va ? Oui.'), ['Bonjour. Ça va ? Oui.']);
  const long = `${'mot '.repeat(30)}, ${'autre '.repeat(30)}.`;
  const parts = sentences(long, 100);
  assert.ok(parts.every((p) => p.length <= 100), JSON.stringify(parts));
  assert.equal(parts.join(' ').replace(/\s+/g, ' '), long.replace(/\s+/g, ' ').trim());
  assert.deepEqual(sentences(''), []);
});
