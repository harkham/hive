# Hive

Une plateforme d'agents Claude auto-hébergée : un serveur Fastify (Node 24, TypeScript exécuté directement, SQLite
intégré à Node) et une interface React (Vite) dans `web/`. Le README présente les fonctions et l'installation,
`docs/fonctionnement.md` détaille chaque fonction (règles, limites, fichiers), et la section « Organisation du code »
du README dit où est quoi : lis-les avant de toucher à une partie que tu ne connais pas.

## Commandes

- `npm ci` : installer les dépendances (une fois par clone).
- `npm test` : tous les tests (`node:test`, dans `test/`), avec un faux Claude : rien n'est facturé.
- `npm run typecheck` : les types du serveur et de l'interface.
- `npm run apercu` : voir l'interface (ci-dessous).
- `npm run captures` : refaire les captures du README (`docs/*.jpg`) sur un Hive jetable, avec des données inventées
  (`scripts/captures-donnees.ts`), un faux Claude et Chrome sans écran. Relis les images avant de les commiter.

## Voir le rendu

`npm run apercu` démarre Hive sur des données jetables (un dossier temporaire, effacé à l'arrêt) et l'interface de
développement de Vite, rechargée à chaque modification : http://localhost:5173, mot de passe `apercu-de-hive`. Il
tourne jusqu'à ce qu'on l'arrête : lance-le en tâche de fond, et arrête-le quand tu as fini de regarder. Il prend les
ports 3000 et 5173, et échoue s'ils sont déjà pris.

- Rien de l'environnement ne lui est transmis (ni clé d'API ni token) : les agents ne peuvent pas travailler, et
  l'interface s'ouvre sur un Hive neuf, avec les agents livrés et sans historique.
- Le téléphone : une fenêtre de 390 × 844. La mise en page change sous 860 px de large.
- Les thèmes : le thème suit le système, ou la clé `hive-theme` du localStorage (`light` ou `dark`). Regarde les
  deux quand tu touches aux couleurs.

## Conventions

- Tout en français : les commentaires, les textes de l'interface, les noms des tests, les messages de commit. Les
  identifiants mélangent français et anglais : suis ceux du fichier.
- Les commentaires disent ce que le code ne montre pas (le pourquoi, la limite, le piège).
- TypeScript sans compilation : imports relatifs en `.ts`, `import type` pour les types, ni enum ni namespace.
- Un changement de schéma de la base est une nouvelle migration, ajoutée à la fin de la liste dans `src/core/db.ts`.
  Ne modifie jamais une migration existante : elle a déjà tourné sur de vraies bases.
- Pas de nouvelle dépendance sans nécessité : beaucoup est écrit sur Node seul (la lecture des .docx avec zlib,
  par exemple).
- L'interface : une seule feuille de style (`web/src/styles.css`), les composants partagés dans `web/src/lib.tsx`.
  Chaque page doit marcher aussi sur un téléphone.
- Un changement de comportement va avec un test dans `test/`. Le README et `docs/fonctionnement.md` suivent les
  fonctions : mets-les à jour quand tu en changes une.

## Le dépôt est public

Jamais de vraies données dans le code, les tests ou les captures : ni secret, ni nom, ni adresse, ni contenu
personnel. Les tests utilisent des données inventées. `data/` (la base, les clés du coffre) est ignoré par git.
