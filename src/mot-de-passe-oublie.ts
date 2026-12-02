// Mot de passe oublié : efface le mot de passe de Hive et ferme toutes les sessions. À lancer là où sont ses données,
// par exemple sur Kubernetes : kubectl -n <espace> exec deploy/hive -- node src/mot-de-passe-oublie.ts
// Ensuite, ouvre Hive : il demande un nouveau mot de passe, avec le code de première connexion écrit dans ses journaux.
import { forgetPassword } from './core/auth.ts';
import { db } from './core/db.ts';

forgetPassword();
db().close();
console.log('Mot de passe effacé, sessions fermées. Ouvre Hive : le code de première connexion sera écrit dans les journaux du serveur.');
