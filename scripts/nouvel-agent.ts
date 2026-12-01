// Crée un nouvel agent à partir du modèle agents/_modele :
//   npm run nouvel-agent -- depenses "Dépenses" "Catégorise les transactions du budget"
// Le harnais généré (agents/<id>/agent.ts) est une copie complète du modèle : modifie-le librement,
// les changements futurs du modèle ne l'écraseront pas.
import fs from 'node:fs';
import path from 'node:path';
import { config } from '../src/config.ts';

const [id, name, description = 'À décrire.'] = process.argv.slice(2);

if (!id || !name) {
  console.log('Usage : npm run nouvel-agent -- <id> "<Nom>" ["<description>"]');
  process.exit(1);
}
if (!/^[a-z0-9][a-z0-9-]*$/.test(id)) {
  console.error('L’id doit contenir uniquement des minuscules, des chiffres et des tirets (ex. « depenses », « tri-mails »).');
  process.exit(1);
}

const source = path.join(config.agentsDir, '_modele');
const target = path.join(config.agentsDir, id);
if (fs.existsSync(target)) {
  console.error(`agents/${id} existe déjà.`);
  process.exit(1);
}

fs.mkdirSync(target);
for (const file of fs.readdirSync(source)) {
  // Dans le code (.ts), les valeurs sont entre apostrophes : on échappe celles du texte (« qu'on » …).
  const value = (text: string) => (file.endsWith('.ts') ? text.replaceAll('\\', '\\\\').replaceAll("'", "\\'") : text);
  const content = fs
    .readFileSync(path.join(source, file), 'utf8')
    .replaceAll('NOM_AGENT', value(name))
    .replaceAll('ID_AGENT', id)
    .replaceAll('DESCRIPTION_AGENT', value(description))
    .replaceAll('TÂCHE_PAR_DÉFAUT', value('Fais ton travail habituel.'));
  fs.writeFileSync(path.join(target, file), content);
}

console.log(`Agent créé : agents/${id}/
  agent.ts         le harnais (la boucle qui parle à Claude) et la liste des outils
  instructions.md  le rôle de l'agent

Prochaines étapes : écris instructions.md, choisis les outils dans agent.ts, puis
  npm run agent -- ${id} --simulation "une tâche de test"`);
