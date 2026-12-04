// Déchiffre une sauvegarde de Hive téléchargée depuis Google Drive, et écrit l'archive (.tar.gz) à côté.
// Il faut la clé du coffre qui l'a faite (HIVE_VAULT_KEY, ou le contenu de data/vault.key sans Kubernetes) :
//   HIVE_VAULT_KEY=… node scripts/dechiffrer-sauvegarde.ts hive-sauvegarde-2026-12-02_03h00.enc
//   HIVE_VAULT_KEY=$(cat data/vault.key) node scripts/dechiffrer-sauvegarde.ts hive-sauvegarde-2026-12-02_03h00.enc
// Puis : tar -xzf hive-sauvegarde-2026-12-02_03h00.tar.gz (hive.db, agents/, fichiers/). Voir docs/exploitation.md, « La sauvegarde ».
import fs from 'node:fs';
import { decryptBackup } from '../src/core/backup.ts';

const file = process.argv[2];
if (!file || !process.env.HIVE_VAULT_KEY) {
  console.error('Usage : HIVE_VAULT_KEY=… node scripts/dechiffrer-sauvegarde.ts <fichier .enc>  (la clé du coffre, ou HIVE_VAULT_KEY=$(cat data/vault.key))');
  process.exit(1);
}
const out = file.replace(/\.enc$/, '') + '.tar.gz';
fs.writeFileSync(out, decryptBackup(fs.readFileSync(file)));
console.log(`Archive déchiffrée : ${out}`);
