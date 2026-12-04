# Le chat, la voix et le téléphone

[← Le README](../README.md) · [Agents](agents.md) · [Scénarios](scenarios.md) · [Chat](chat.md) · [Carnet](carnet.md) · [Outils](outils.md) · [Développement](developpement.md) · [Exploitation](exploitation.md)

Le chat est l'entrée principale de Hive : tu parles à un agent, au clavier ou à la voix, qui répond lui-même ou
confie le travail aux autres.

<p align="center">
  <img src="telephone.jpg" alt="Sur un téléphone : le chat, une action à valider, la conversation vocale." width="900">
</p>

## La conversation

La page Chat parle à **Hive**, un agent comme les autres, avec le harnais « chat » (`harnais/chat/harnais.ts`) :
son harnais est lisible et modifiable, son rôle se modifie sur sa page.

- **Il répond lui-même** quand il le peut, avec le carnet et le web.
- **Il confie le reste** à tes agents. Chaque agent est un outil pour lui (`agent_depenses`…, fournis par
  `agentTools()` dans `src/tools/agents.ts`), décrit par sa description (`agent.json`) : c'est elle qui lui permet
  de choisir. Un agent créé sur le site apparaît tout de suite, et un agent ne se confie pas de tâche à lui-même.
  Hive peut en solliciter plusieurs, puis faire la synthèse.
- **Tout est tracé** : chaque message est une exécution de Hive, et chaque tâche confiée une exécution de l'agent
  concerné, rattachée à la première et visible dans l'Historique. Pendant qu'il travaille, le chat montre ce qu'il
  fait (« Cherche sur le web… », « Confie une tâche à Dépenses »), puis sa réponse pendant qu'elle s'écrit : le chat
  la lit en flux (`callClaude` dans `src/core/runner.ts`), et la page la relit toutes les 400 ms.
- **Les règles tiennent** : l'agent appelé garde ses outils et ses niveaux d'accès (ses actions sensibles
  arrivent dans « À valider »), et ne voit que ses notes du carnet. Hive ne reçoit que sa réponse finale. Une
  simulation se transmet, et les délégations en chaîne sont limitées à deux niveaux.
- **Les actions « À valider » se décident dans la conversation** : celles de Hive et des agents à qui il a confié
  une tâche s'affichent sous sa réponse, comme dans la page « À valider » (aperçu d'un mail, paramètres exacts,
  Accepter ou Refuser avec un motif). Une fois décidées, une ligne dit ce qu'il en est. Hive ne l'apprend pas : son
  historique ne change pas.
- **La conversation est gardée** au format de l'API (réflexions et résultats d'outils compris) et renvoyée à
  chaque message, avec le cache de prompt : d'un message à l'autre, ce qui a déjà été envoyé coûte peu.
- **À la voix** : le bouton micro dicte ton message (dans Chrome, sur ordinateur comme sur Android). Le texte s'ajoute
  à ce que tu as écrit, et rien ne part sans que tu appuies sur Envoyer. Chrome envoie le son à son service de
  reconnaissance (Google) ; le bouton n'apparaît pas dans les navigateurs qui n'ont pas la dictée (Firefox).
- **En conversation vocale** (bouton à côté du micro) : un calque plein écran s'ouvre par-dessus le chat, avec la
  trame d'alvéoles et l'alvéole de Hive au centre. Tu parles : ses voisines s'allument mot après mot, en miel, et ta
  phrase s'affiche puis part toute seule à la pause (rien n'attend « Envoyer »). Il réfléchit : les alvéoles se
  remplissent l'une après l'autre. Il parle : des ondes partent de la grappe, en pervenche, et sa réponse s'affiche en
  sous-titre pendant qu'elle est lue, puis il t'écoute de nouveau. La réponse est courte, comme à l'oral : une phrase
  si possible, la réponse d'abord (« Tu as dépensé 47 euros en courses depuis lundi. »), sans détail si tu ne le
  demandes pas. C'est la consigne ajoutée à ton message (`VOICE_NOTE` dans `src/api-chat.ts`) ; s'il confie la
  question à un agent, il ne lui demande que ce qu'il faut pour répondre. Pour répondre plus vite, Hive réfléchit en
  effort faible à l'oral (l'écrit garde l'effort réglé pour l'agent). Le chat garde tout l'échange. Un toucher sur
  l'alvéole coupe la lecture. Pour finir, dis « terminé » (ou « stop », « arrête », « c'est tout », « merci, c'est
  tout », « au revoir », avec ou sans « Hive ») : la formule seule n'est pas envoyée à Hive, qui répond « À plus tard »
  et ferme ; une phrase plus longue (« termine ma liste de courses ») lui part normalement. Le mot marche quand il
  t'écoute, pas pendant qu'il parle (le micro est alors coupé). Trois silences de suite, « Terminer », Échap ou l'app en
  arrière-plan arrêtent tout aussi.
- **La personnalité de Hive** (Réglages, « Personnalité de Hive ») : deux textes libres, à l'écrit et à l'oral. Des
  styles tout faits (Direct, Chaleureux, Pince-sans-rire, Majordome) remplissent le texte en un clic, et tu peux le
  retoucher. Vide, c'est le ton de son rôle. La personnalité écrite s'ajoute à son rôle dans le prompt système (en
  vocal, Hive suit plutôt la consigne jointe au message), et la personnalité orale s'ajoute à cette consigne, où
  elle a le dernier mot. Elles sont gardées sur le serveur (dans l'état
  de l'agent Hive, `personnalite`) et valent pour tous les appareils.
- **La voix qui lit** : les voix françaises **Chirp 3 HD** de Google (Aoede par défaut), si une clé est enregistrée
  dans Réglages → Voix. Hive relaie chaque phrase à Google (`src/api-voice.ts`) et le navigateur joue le son, la
  phrase suivante se préparant pendant la lecture. Dans la console Google Cloud, active l'API Cloud Text-to-Speech
  (facturation activée ; le premier million de caractères par mois est gratuit, de quoi lire des milliers de réponses
  d'une phrase), crée une clé d'API limitée à cette API, et colle-la dans Réglages : Hive la vérifie en demandant à
  Google ses voix françaises, puis la chiffre dans le coffre. Le texte lu part chez Google.
  - Sans clé (en local, par exemple), ou si Google ne répond pas, la voix française de l'appareil prend le relais
    (synthèse du navigateur). La voix et la vitesse se choisissent dans Réglages, pour chaque appareil
    (`web/src/voice.tsx`) ; par défaut, la première voix de Google.
- **Des fichiers joints** : glisse-les sur la page ou choisis-les avec le trombone (images JPEG, PNG, GIF, WebP,
  PDF, fichiers texte : txt, md, csv, json… ; 10 fichiers et 20 Mo au plus par message). Ils sont envoyés une fois à
  l'API Files d'Anthropic, et le message les cite par leur `file_id` (`ctx.attachments` dans le harnais) : la
  conversation ne garde que cette référence, les messages suivants peuvent encore s'y rapporter. Un fichier envoyé
  ne peut pas être retéléchargé ; il est supprimé chez Anthropic avec la conversation. Hive les lit lui-même : une
  tâche confiée à un autre agent ne reçoit que le texte de la tâche, pas les fichiers.
- **Discuter d'un rapport** : sur la page d'une exécution terminée (le rapport des dépenses reçu en notification…),
  « Discuter » ouvre une conversation avec Hive, qui a le rapport sous les yeux (joint au message comme un document,
  `ctx.conversation.about` dans le harnais) et peut redemander des précisions à l'agent qui l'a écrit.

Les réponses sont affichées en Markdown par un petit moteur maison qui ne produit jamais de HTML brut : une réponse
peut recopier du contenu venu du web, et rien ne doit pouvoir s'exécuter dans l'interface.

## Sur ton téléphone

Hive est une app installable (PWA) : sur Android, Chrome propose « Installer » (ou menu ⋮, « Ajouter à l'écran
d'accueil »), et Hive s'ouvre alors comme une app, directement sur le chat. Dans **Réglages**, « Activer sur cet
appareil » abonne le téléphone aux notifications, sujet par sujet :

- **Actions à valider** : une seule notification, mise à jour (« 3 actions attendent ta décision ») ; un toucher
  ouvre « À valider ».
- **Réponses de Hive**, seulement quand tu n'es pas dans la conversation (la page Chat signale qu'elle est à
  l'écran ; une réponse arrivée sous tes yeux n'est pas notifiée).
- **Erreurs des agents lancés tout seuls** (planification, nouveauté), puisque personne n'était là pour les voir.
- **Messages des agents** : l'outil `notifier` (paquet Notifications, à activer pour un agent) lui permet de te
  prévenir lui-même.
- **Fin des scénarios** : un scénario terminé, avec le début de son résultat final ; un toucher ouvre son exécution.
  Un appareil abonné avant l'arrivée de ce sujet doit le cocher dans Réglages.

La page **Notifications** garde les 200 dernières envoyées, même quand aucun appareil n'est abonné au sujet ou que
le téléphone ne les affiche pas. Le menu compte celles que tu n'as pas encore vues ; sur le téléphone, c'est la
cloche de la barre fine du haut (sur le Chat, dans la barre de la conversation). Chacune dit ce que Hive sait de son envoi : « Envoyée » (le service de push l'a acceptée ; Hive ne voit pas si
le téléphone l'a affichée), un échec, ou « Aucun appareil abonné ». La notification de test d'un appareil n'y est pas.

<details>
<summary><b>Comment ça marche</b></summary>

Web Push, le standard des navigateurs. Le téléphone s'abonne auprès du service de push de son navigateur (Google
pour Chrome) ; Hive y envoie chaque notification chiffrée de bout en bout avec les clés de l'abonnement, signée par
sa paire de clés VAPID (créée au premier usage, rangée dans le coffre). Google la transmet sans pouvoir la lire.
Seule la sortie HTTPS du serveur sert ; le service worker (`web/public/sw.js`) affiche la notification et ouvre la
bonne page. Les déclencheurs sont dans `src/core/notifications.ts` : ils écoutent le journal des exécutions plutôt
que d'être semés dans le code.

</details>
