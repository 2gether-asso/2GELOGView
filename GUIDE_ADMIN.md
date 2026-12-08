# Guide organisateurs : compte Discord, éditeur de la prog, Espace Admin

Depuis la **V3.2**, toutes les données du planning (événements, sondages, anniversaires, cache TMDB) sont sur **notre API**. Google Sheets, Grist et n8n ne servent plus.
On ne modifie donc plus le tableur : tout se fait **sur le site**, connecté avec Discord.

La **V3.3** ajoute un tableau de bord, un éditeur beaucoup plus complet (vue semaine, actions groupées, brouillons, corbeille, historique…) et un Prog Builder capable de mettre à jour un programme déjà posté.

L'installation et la maintenance du serveur sont décrites dans [server/README.md](server/README.md).

## 1. Se connecter

Cliquer sur l'icône Discord en haut à droite, puis **Se connecter avec Discord**.

| Rôle | Ce qu'il permet |
|------|-----------------|
| **Membre** (tout compte connecté) | Voter aux sondages (un vote par compte, modifiable).<br>Saisir ou retirer son anniversaire (menu compte → 🎂).<br>Recevoir un **ping Discord** pour les événements suivis (bouton « M'envoyer un rappel » d'un événement), même site fermé. |
| **Rédacteur de la prog** | Tout ce que fait un membre.<br>**Espace Admin** : tableau de bord, éditeur d'événements, Prog Builder, statistiques & anomalies. |
| **Admin** | Tout ce que fait un rédacteur.<br>Sondages, anniversaires de tous, **rôles et permissions**, réglages de la rédaction, validation des modifications, purge de la corbeille, imports, journal. |

- Les admins « de départ » sont listés dans la configuration du serveur (`ADMIN_DISCORD_IDS`).
- Les autres rôles se donnent depuis le site, dans **Espace Admin → Membres & rôles**.
- Un membre qui veut devenir rédacteur voit son identifiant Discord dans le menu compte : il le transmet à un admin.

## 2. Tableau de bord (Espace Admin → Tableau de bord)

C'est l'onglet qui s'ouvre en premier. On y trouve :

- **Cette semaine** : les sessions jour par jour, y compris celles annulées ou reportées.
- **À valider** : les modifications proposées par les rédacteurs quand la validation est activée. Un admin peut **Valider** ou **Refuser**, avec un motif.
- **Checklists à finir** : les sessions des 7 prochains jours dont la checklist n'est pas complète, et celles sans responsable.
- **Charge des animateurs** : nombre de sessions par animateur (`@host:`) sur 4 semaines. En orange à partir de 6.
- **Brouillons & publications programmées**, **Discord** (derniers posts, envois programmés, échecs, synchro des événements), **Anomalies du planning**, **Activité récente**.

## 3. Éditeur d'événements (Espace Admin → Événements)

### Depuis le calendrier (sans ouvrir l'Espace Admin)

Connecté en rédaction, le site affiche :
- un bouton **＋** en bas à droite : nouvel événement ;
- un clic sur un **créneau vide** du calendrier : nouvel événement prérempli à cette date (et cette heure en vue Semaine/Jour) ;
- un bouton **✎** au survol de chaque événement (ou **clic droit**) : modifier, démarrer/terminer la séance, annuler ou reporter **cette date**, rétablir, dupliquer, corbeille ;
- la même barre **Rédaction** en haut de la fiche d'un événement.

Ces actions suivent les mêmes règles que l'éditeur (validation par un admin si activée, annonce Discord des changements).

### Depuis Discord

`/live demarrer` · `/live terminer` · `/event annuler` · `/event reporter` · `/prog apercu` · `/prog publier` (rédaction), `/planning` et `/fiche` (tout le monde). Le nom de la séance se complète pendant la frappe.

### Trouver et organiser

| Élément | Usage |
|---------|-------|
| **Liste / Semaine** | La vue **Semaine** affiche 7 colonnes. On **glisse une session sur un autre jour** pour la déplacer ; pour une série, seule cette date est déplacée. **Copier vers la semaine suivante** duplique les événements ponctuels de la semaine, en brouillon. |
| **Filtres** | À venir, Passés, Brouillons, Mes événements (dont je suis responsable ou que j'ai modifiés), Checklist incomplète, Tous. |
| **Sélection multiple** | Cocher plusieurs événements fait apparaître la barre d'actions : Annuler, Rétablir, Décaler de N jours, Changer le type, Ajouter un tag, Publier, Passer en brouillon, Corbeille. |
| **Ajout rapide** | Taper par exemple « ven 21h film Dune 2h30 » ou « demain 20h30 jdr La Tour #oneshot @host:Sky », puis **Ajouter**. Le formulaire s'ouvre pré-rempli : vérifier, puis **Créer**. |
| **Depuis un modèle** | Les modèles (« Enregistrer comme modèle » dans le formulaire) gardent le type, l'heure, la durée, les tags et les notes. |
| **Corbeille** | Les événements supprimés y restent **30 jours** et peuvent être restaurés. Seul un admin peut les supprimer définitivement. |

Des badges indiquent sur chaque ligne : brouillon / publication prévue, avancement de la checklist, responsable, et **qui est en train de modifier** l'événement (temps réel). La liste se recharge seule quand un autre rédacteur enregistre.

### Le formulaire

| Champ / bouton | Effet |
|----------------|-------|
| **Titre, type, début, fin, durée, tags, notes** | Mêmes conventions que l'ancien tableur. L'aperçu à droite montre les dates générées et les anomalies. |
| **Responsable** | La personne qui porte la session. Elle reçoit un **ping personnel** avant le début (au moins 30 min avant), avec l'état de la checklist. |
| **Visibilité : Brouillon** | L'événement est invisible sur le site. On peut fixer une date de **publication automatique**. |
| **Fiche film / série** | Recherche TMDB : choisir le bon résultat ajoute `@tmdb:` (et remplit le titre et le type s'ils sont vides). Le bouton image envoie un visuel et ajoute `@image:`. |
| **Ajouter une métadonnée** | Animé par, plateforme, lieu, tag, avec suggestions des valeurs déjà utilisées. |
| **Checklist** | Étapes à cocher (enregistrées tout de suite). **Liste type** reprend la checklist par défaut définie par les admins. |
| **Historique** | Toutes les versions de l'événement (qui, quand). **Restaurer** revient à une version ; la version actuelle reste dans l'historique. |
| **Enregistrer** | Refusé si quelqu'un d'autre a modifié l'événement entre-temps : recharger avant de réessayer. |
| **Annuler l'événement** | Marque toutes les dates « annulé » (motif facultatif). |
| **Rétablir** | Retire le marquage annulé / reporté. |
| **Reporter…** | Choisir la date concernée, la nouvelle date, l'heure et un motif. La date d'origine reste affichée « Reporté au … » (comptée dans les reports) et la session apparaît à la nouvelle date. Fonctionne aussi pour **une seule date d'une série**. |
| **Annuler / Déplacer / Rétablir** (dans l'aperçu d'une série) | Agit sur **une seule date** de la série. Penser à **Enregistrer**. Les épisodes suivants sont renumérotés automatiquement. |
| **Annoncer les changements sur Discord** | Coché par défaut. Si une date est annulée, reportée ou rétablie, un message est posté dans le salon d'annonces et **mentionne les membres qui suivent l'événement**. |
| **Corbeille** | Met l'événement à la corbeille. Pour un événement déjà annoncé, préférer **Annuler**. |

Si la **validation des modifications** est activée, l'enregistrement d'un rédacteur part en demande : il est appliqué quand un admin le valide (Tableau de bord). Les actions groupées et la copie de semaine sont alors réservées aux admins.

### Séance en direct : « La séance commence » / « Terminer »

Quand une séance de l'événement est prévue à 12 h près, un encadré rouge apparaît en haut à droite du formulaire.

| Bouton | Effet |
|--------|-------|
| **▶ La séance commence** | La séance passe **En cours** sur le site (même si elle démarre en avance) et dans l'onglet Événements de Discord. Si « Annoncer » est coché, un message **« 🔴 C'est parti ! »** est posté (salon `DISCORD_LIVE_WEBHOOK_URL`, sinon salon d'annonces) avec le message facultatif, le lien `@salon` et la mention des membres qui suivent l'événement. Option : mentionner aussi le rôle des membres. |
| **⏹ Terminer la séance** | Inscrit la **vraie durée** dans « Durée réelle » (ajoutée au cumul pour une série) et clôt l'événement Discord. Plus besoin de chronométrer à la main. |
| **Annuler le démarrage** | En cas de clic par erreur : rien n'est enregistré. |

Techniquement, l'heure de début réelle est notée dans les Tags (`@live:09/12/2026 22:07`) le temps de la séance. Une séance oubliée n'est plus « en cours » au bout de 12 h.

## 4. Prog Builder (Espace Admin → Prog Builder)

Il compose l'image du programme à partir du planning, avec un aperçu en direct.

### Composer

| Réglage | Usage |
|---------|-------|
| **Préréglage** | Ensemble de réglages nommé (« Par défaut », « Halloween »…). **Enregistrer** met à jour le préréglage choisi, **+** en crée un. Dans le menu repliable : définir le préréglage par défaut et en associer un à chaque **saison** ; pendant la saison, il est utilisé pour le post automatique et à l'ouverture du Builder. |
| **Période** | Semaine, week-end, 2 semaines, mois, ou dates libres. Les flèches passent à la période précédente ou suivante. |
| **Format / densité** | Portrait (Discord), carré, story 9:16, bannière 16:9. La densité automatique adapte la taille des cartes au nombre de sessions. |
| **Fond, couleur, titre, accroche, note** | **+ Importer** ajoute un fond pour toute l'équipe. |
| **Options** | Jours vides, visuels, sessions annulées avec un tampon ANNULÉ / REPORTÉ, affiches TMDB, QR code vers le planning, liens de chaque session dans le message, mise à jour automatique. |
| **Logos partenaires** | Importés une fois, cochés à la demande, affichés en bas de l'image. |
| **Sessions** | Décocher pour exclure. **★** met une session **à la une** (carte agrandie). **✏️** change le titre ou le sous-titre **sur l'image seulement**. |
| **Message Discord** | Modèle avec variables : `{role}`, `{titre}`, `{semaine}`, `{periode}`, `{debut}`, `{fin}`, `{nb_sessions}`, `{lien}`, `{liste}`. |

Les **avertissements** (chevauchements, sessions sans heure, titres trop longs, image vide…) s'affichent avant l'envoi : ils ne bloquent rien. L'aperçu peut être affiché en **Image**, **Discord PC** ou **Discord mobile**. **Aperçu serveur** montre l'image exacte que le serveur va poster.

### Envoyer

- **Salon** : salon du programme, **Staff (test)** pour vérifier avant de publier, ou les salons supplémentaires configurés sur le serveur.
- **Programmer** : choisir une date et une heure pour un envoi différé.
- **PNG** / **Copier** : récupérer l'image sans la poster.

### Posts envoyés

Chaque post garde ses réglages. Pour chacun :

- **Mettre à jour** : redessine l'image avec le planning actuel et **modifie le message Discord existant** (pas de nouveau message).
- **Remplacer par l'aperçu** : remplace par les réglages actuels du Builder.
- **auto** : le message est mis à jour tout seul quelques minutes après chaque modification du planning, tant que la période n'est pas terminée.
- **Charger** : reprend ses réglages dans le Builder. **Reposter** : nouveau message. **Supprimer** : retire le message du Discord. Pour un envoi programmé, **Annuler**.

Le **post automatique du lundi** (9h) utilise le préréglage par défaut, ou celui de la saison. Il est posté une seule fois par semaine et se met à jour automatiquement ensuite.

## 5. Sondages (admins)

**Espace Admin → Sondages** : créer un sondage (question + options), l'ouvrir, le clore, le supprimer.

- **Un seul sondage ouvert à la fois** : en ouvrir un clôt le précédent.
- Les résultats sont visibles par tous ; il faut être connecté pour voter.

## 6. Anniversaires (admins)

**Espace Admin → Anniversaires** : ajouter, modifier, masquer ou supprimer.

- Un anniversaire peut être lié à un ID Discord : le membre pourra alors le modifier lui-même.
- Les membres connectés gèrent le leur depuis le menu compte.

## 6 bis. Ciné & idées (bouton « Ciné & idées » du site)

Trois blocs, visibles par tous :

- **📌 À planifier** : les lignes du planning sans aucune date (voir GUIDE_METADONNEES.md §7). Rien à gérer ici : saisir une date dans l'éditeur suffit à la faire passer au calendrier.
- **🍿 Ciné-choix** : l'historique des votes du mercredi (anciens onglets « S.Ciné Choix 2024 → 2027 »), année par année. Une semaine est un **vote** (plusieurs films ; le film retenu, déduit de la semaine suivante, est coché), un **film diffusé** ou une **note** (Pas de Diffusion, Trêve…). Les **rédacteurs** ajoutent/corrigent une semaine depuis le formulaire en bas du bloc (un film par ligne ; type automatique) ; les **admins** peuvent supprimer une semaine.
- **💡 Boîte à idées** : films, jeux et séries proposés. Un membre **connecté** propose une idée (elle reste « En attente de validation », visible de lui seul, jusqu'à ce qu'un admin la passe « Ouverte aux votes ») et vote (♥, un vote par idée, re-cliquer retire le vote). Les idées d'un rédacteur/admin sont publiées directement. Les **admins** changent le statut (Ouverte / Réalisée / Écartée — une idée écartée ne peut pas être reproposée) ou suppriment.

Import depuis le Google Sheet (**Membres & rôles → Imports**) :
- **Importer les Ciné-choix** : relit les 4 onglets ; une semaine du tableur remplace celle de même date dans la base (ré-importer ne crée pas de doublon).
- **Importer la Boîte à idées** : n'ajoute que les idées absentes ; statuts, votes et idées écartées sont conservés.

## 7. Rappels & pings Discord

- Sans compte, les rappels restent des **notifications navigateur**, qui ne fonctionnent que site ouvert.
- **Connecté**, la liste des événements suivis est synchronisée avec le serveur. Au moment du rappel (délai choisi dans le panneau Rappels : 5, 15, 30 ou 60 min), le serveur poste un message qui **mentionne** le membre dans le salon des rappels.
- Ce message mentionne en une fois tous les membres qui suivent l'événement.
- Les membres qui suivent un événement sont aussi mentionnés dans l'**annonce** quand une de ses dates est annulée, reportée ou rétablie.

## 8. Membres & rôles (admins)

- **Réglages de la rédaction** :
  - **Validation des modifications** (voir §3).
  - **Checklist type** : proposée à chaque nouvel événement.
  - **Événements Discord** : si le bot est configuré sur le serveur, chaque session des prochains jours est créée dans l'onglet « Événements » du serveur Discord et tenue à jour (synchro toutes les 10 min, ou **Synchroniser maintenant**).
    - **Tester la configuration du bot** vérifie pas à pas le jeton, la présence du bot sur le serveur et ses permissions, et dit quoi corriger (avec le lien d'invitation si besoin). La dernière erreur de synchro est affichée sous le bouton.
    - Le bot a besoin des permissions **Créer des événements** et **Gérer les événements**. Un événement supprimé à la main dans Discord est recréé au passage suivant.
- **Rôles** : liste des comptes connus, avec un menu déroulant par rôle. On ne peut pas se rétrograder soi-même.
- **Permissions** (sous chaque rédacteur) : limiter aux types d'événements cochés, et/ou aux seuls événements dont il ou elle est responsable. Un rédacteur limité devient automatiquement responsable de ce qu'il crée.
- **Donner un rôle par ID Discord** : fonctionne même pour quelqu'un qui ne s'est jamais connecté.
- **Imports depuis le Google Sheet** : à utiliser une seule fois, lors de la bascule. ⚠️ L'import du planning **remplace tout** le planning de la base.
- **Journal** : les 100 dernières modifications (qui, quoi, quand).
