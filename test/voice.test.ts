// Le texte lu à voix haute en conversation vocale (web/src/voice-text.ts) : sans Markdown, adresses ni sources.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isStopPhrase, sentences, toSpeech } from '../web/src/voice-text.ts';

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

test('une formule seule termine la conversation vocale ; une phrase plus longue part à Hive', () => {
  for (const said of ['Terminé.', 'terminer', 'C’est terminé !', 'Stop', 'Arrête', 'Merci, c’est tout.', 'c\'est tout', 'Au revoir Hive', 'Hive, stop']) {
    assert.equal(isStopPhrase(said), true, said);
  }
  for (const said of ['termine ma liste de courses', 'Arrête le rappel de demain', 'stop ou encore', 'au revoir et merci pour tout', '']) {
    assert.equal(isStopPhrase(said), false, said);
  }
});
