// Crée un harnais sur mesure à partir du modèle harnais/modele :
//   npm run nouveau-harnais -- depenses "Dépenses"
// Le harnais généré (harnais/<id>/harnais.ts) est une copie complète de la boucle du modèle : modifie-la librement,
// les changements futurs du modèle ne l'écraseront pas. Choisis-le ensuite pour un agent, en le créant sur le site.
// (Les agents eux-mêmes se créent dans l'interface : bouton « Nouvel agent ».)
import fs from 'node:fs';
import path from 'node:path';
import { config } from '../src/config.ts';

const [id, name] = process.argv.slice(2);

if (!id || !name) {
  console.log('Usage : npm run nouveau-harnais -- <id> "<Nom>"');
  process.exit(1);
}
if (!/^[a-z0-9][a-z0-9-]*$/.test(id)) {
  console.error('L’id doit contenir uniquement des minuscules, des chiffres et des tirets (ex. « depenses », « tri-mails »).');
  process.exit(1);
}

const source = path.join(config.harnessDir, 'modele', 'harnais.ts');
const target = path.join(config.harnessDir, id);
if (fs.existsSync(target)) {
  console.error(`harnais/${id} existe déjà.`);
  process.exit(1);
}

// Dans le code, les valeurs sont entre apostrophes : on échappe celles du nom (« l'agent »…).
const quoted = name.replaceAll('\\', '\\\\').replaceAll("'", "\\'");
const code = fs
  .readFileSync(source, 'utf8')
  .replace(' * Harnais « modèle » : la boucle standard d\'un agent.', ` * Harnais « ${name} ».`)
  .replace("  name: 'Modèle',", `  name: '${quoted}',`)
  .replace(/ {2}description: '[^\n]*',/, "  description: 'À décrire : ce que cette boucle fait de différent du modèle.',");
fs.mkdirSync(target);
fs.writeFileSync(path.join(target, 'harnais.ts'), code);

console.log(`Harnais créé : harnais/${id}/harnais.ts

Prochaines étapes : modifie sa boucle (run) et ses outils, relance le serveur (automatique avec npm run dev),
puis crée un agent sur le site en choisissant le harnais « ${name} ».`);
