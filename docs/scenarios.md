# Les scénarios

[← Le README](../README.md) · [Agents](agents.md) · [Scénarios](scenarios.md) · [Chat](chat.md) · [Carnet](carnet.md) · [Outils](outils.md) · [Développement](developpement.md) · [Exploitation](exploitation.md)

Un scénario enchaîne plusieurs agents (et tes réponses) dans un programme complet, composé sur un schéma.

<p align="center">
  <img src="scenario.jpg" alt="L'exécution d'un scénario : chaque étape colorée par son état, avec les sorties choisies." width="900">
</p>

## Composer un scénario

Menu **Scénarios**. Un scénario a un but (la consigne principale), des étapes, et ce qui suit chacune
(`src/core/scenario-graph.ts`, `src/core/scenarios.ts`) :

- **une étape** est un agent avec sa consigne (vide : sa tâche habituelle), ou une **question pour toi**
  (« Demander » : tu la reçois en notification et tu y réponds dans « À valider » ou sur la page de l'exécution,
  où tu vois le résultat de l'étape d'avant ; ta réponse choisit la suite, et l'étape suivante la reçoit comme une
  consigne de ta part) ;
- **ensuite** : une étape réussie, échouée ou dans tous les cas mène à une ou plusieurs étapes, ou à la fin.
  Plusieurs suites partent **en même temps** ; une étape qui en suit plusieurs les attend toutes (une branche non
  prise ne la bloque pas). Le même agent dans deux branches en même temps : la seconde attend qu'il ait fini ;
- **des sorties nommées** (« Des offres », « Rien de nouveau ») : l'agent choisit la sienne avec un outil qu'il ne
  reçoit qu'à ce moment-là ; sans choix, la suite par défaut, sinon c'est un échec ;
- **un retour** (un lien vers une étape déjà passée) fait une boucle, avec un nombre de tours maximum : l'étape
  relancée reçoit le résultat de celle qui la renvoie. Tours épuisés, l'agent le sait ; s'il renvoie encore, le
  scénario s'arrête en échec (rien n'est fait à sa place, comme envoyer une lettre jugée mauvaise) ;
- **pour chaque** : l'étape tourne une fois par élément de la liste que lui donne l'étape d'avant (outil de liste,
  20 éléments au plus), puis les réponses sont rassemblées pour la suite.

On le compose dans une liste (qui marche partout) ou sur son schéma (React Flow) : on tire les liens, on les règle
d'un clic, on déplace les étapes ; la page d'une exécution montre le même schéma, coloré par l'état de chaque étape,
et ce qui s'est passé.

## L'exécution

Chaque étape reçoit le but, sa consigne et les résultats des étapes qui mènent à elle, présentés comme des données ;
c'est une exécution normale de son agent (elle peut te poser une question ; ses actions « avec ton accord » arrivent
dans « À valider » ; le scénario les attend seulement si l'étape a l'option « attendre mes décisions »). On le
lance à la main, en simulation ou selon un horaire.

Un échec sans suite prévue arrête le scénario (pas un arrêt : il ne suit jamais la suite « si échec »), qui dit
pourquoi et te prévient s'il a été lancé par l'horaire. Un scénario terminé t'envoie son résultat final (sujet « Fin
des scénarios » : « Scénario « Candidatures du jour » : terminé », suivi du début de ce qu'a rendu la dernière
étape).

**Garde-fous** : un plafond en dollars par exécution, vérifié avant chaque requête à Claude de chaque étape et des
tâches qu'elles confient (aussi en simulation), et 30 exécutions d'étapes au plus. Un scénario ne tourne pas deux
fois à la fois, et il est figé au lancement.

## Reprendre une exécution

**Une exécution en échec, arrêtée ou coupée se reprend** (« Reprendre à l'étape en échec », sur sa page), dans la
même exécution : les étapes réussies gardent leur résultat (ni relancées ni repayées), comme un échec rattrapé par sa
suite « si échec » ; l'étape en échec et tout ce qui en dépend repartent de zéro, refaites en entier. Avant le clic,
la page dit ce qui repart et ce qui est gardé ; les actions encore en attente d'une étape qui repart sont refusées
(elle les refera, pas de mail envoyé deux fois). Les étapes gardent leur tâche du lancement ; le plafond est relu
dans le scénario (relevé, il vaut aussitôt) et compte toute l'exécution, essais compris.
