# Le carnet

[← Le README](../README.md) · [Agents](agents.md) · [Scénarios](scenarios.md) · [Chat](chat.md) · [Carnet](carnet.md) · [Outils](outils.md) · [Développement](developpement.md) · [Exploitation](exploitation.md)

La mémoire que tu écris pour tes agents, et celle qu'ils complètent.

<p align="center">
  <img src="carnet.jpg" alt="Le carnet : les notes épinglées, lues en entier, et les autres, lues par leur titre." width="900">
</p>


Ta mémoire libre : préférences, règles, informations pratiques. Chaque note est lue soit par tous les agents (y
compris ceux créés plus tard), soit seulement par ceux que tu coches : ta banque concerne l'agent dépenses, pas
l'agent mails. Un agent ne reçoit jamais une note qui ne lui est pas destinée, ni dans son prompt, ni en cherchant :
c'est aussi une protection, car un agent qui lit du contenu extérieur (un mail piégé) ne peut pas divulguer ce qu'il
n'a jamais vu. Le filtre « Lues par… » de la page Carnet montre exactement ce que lit un agent.

Les outils `carnet_*` permettent aux agents de chercher, de lire et d'ajouter ce qu'ils apprennent, pour eux seuls ou
pour tous (choisir d'autres agents reste ta décision). Les notes écrites par un agent sont marquées comme telles.

**Tes retours** : sous le résultat d'une exécution terminée, « Ton retour » (« Bien » ou « À corriger », et ce que
l'agent doit retenir : « trop long, trois lignes au plus »). Le premier crée la note « Retours pour <agent> »,
épinglée et lue par cet agent seul ; les suivants y ajoutent une ligne datée, avec le numéro de l'exécution. L'agent
la relit donc en entier à chaque exécution (les harnais modèle et chat mettent le carnet dans leur prompt ; Claude Code
ne l'y met pas, et ses exécutions n'ont pas « Ton retour »). **Un refus dans « À valider »** peut aussi dire pourquoi
(« Refuser », puis un motif facultatif) : pour n'importe quel agent, le motif s'ajoute à la même note, avec l'outil
refusé (`Refusé (mail_envoyer) : pas de CDD`), et figure dans le journal de l'exécution ; la ligne ne reprend pas le
résumé de l'action, écrit par l'agent. Sans motif, rien ne change. Tu lis cette note, la réécris ou la condenses
dans le carnet comme les autres : son numéro est gardé dans l'état de l'agent (`retours_note`), si bien qu'une note
renommée reçoit encore les retours suivants ; supprimée, le retour suivant en recrée une. C'est une note comme les autres : un agent qui a les outils du carnet peut aussi la modifier,
et elle compte dans les 20 000 caractères d'épinglées (`ajouterRetour`, `src/core/notes.ts`).

Le harnais modèle met le carnet dans le prompt système, sans le laisser grossir avec lui :

- **les notes épinglées** y sont en entier : tes règles s'appliquent à chaque exécution sans que l'agent ait à
  penser à les chercher. Une note que tu écris est épinglée par défaut ; une note écrite par un agent ne l'est pas ;
- **les autres** n'y figurent que par leur titre (les 100 plus récentes) : l'agent lit avec `carnet_lire` celles qui
  concernent sa tâche ;
- au-delà de 20 000 caractères d'épinglées (environ 5 000 tokens), les plus anciennes passent dans la liste des titres.
  La page Carnet affiche ce que pèsent les épinglées.

Ce prompt est envoyé à chaque tour de la boucle : le harnais le met en cache (`cache_control`), si bien qu'à partir du
deuxième tour il est relu depuis le cache pour une fraction du prix. Le journal de chaque tour montre combien de
tokens viennent du cache. Un harnais qui préfère faire chercher plutôt que tout donner n'a qu'à retirer
`ctx.notes.forPrompt()` de sa boucle.
