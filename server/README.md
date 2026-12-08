# API 2GELOG : runbook

API Node 20 (Fastify) + PostgreSQL, déployée avec Docker Compose sur le serveur de l'asso.
Le site reste sur GitHub Pages (`planning.2gether-asso.fr`) et appelle l'API (`planning-api.2gether-asso.fr`).

| Service  | Rôle |
|----------|------|
| `db`     | PostgreSQL 16 (volume `db-data`) |
| `api`    | L'API (port interne 8080) + tâches planifiées (rappels chaque minute, programme du lundi) |
| `caddy`  | HTTPS automatique (Let's Encrypt) devant l'API, ports 80/443 |
| `backup` | Dump quotidien de la base dans `server/backups/` (7 j / 4 sem. / 6 mois) |

Les secrets (secret OAuth Discord, webhooks, clé TMDB, mots de passe) ne vivent **que** dans
`server/.env` sur le serveur, jamais dans le dépôt (public).

---

## 1. Première installation

> Pour la mise en production initiale et la bascule du site (ordre des étapes, recette, retour arrière), suivre [DEPLOIEMENT.md](../DEPLOIEMENT.md).

### Prérequis

1. **DNS** : un enregistrement `A` (et `AAAA` si IPv6) `planning-api.2gether-asso.fr` vers l'IP publique du serveur.
2. **Box / pare-feu** : ports **80** et **443** redirigés vers le serveur. Le port 80 sert au certificat Let's Encrypt.
3. **Docker** + plugin Compose installés sur le serveur.
4. **Discord Developer Portal**, application `1576635570954834090` :
   - OAuth2 → Redirects : ajouter `https://planning-api.2gether-asso.fr/auth/callback`.
   - OAuth2 → Client Secret : le copier (il va dans `.env`).
   - Les anciennes redirections vers le site (flux implicite V3.1) peuvent être retirées.
5. **Webhooks Discord** (Paramètres du salon → Intégrations → Webhooks) :
   - un pour le salon du programme ;
   - un pour le salon des pings de rappel. Ça peut être le même salon.

### Configuration

```bash
git clone https://github.com/2gether-asso/2GELOGView.git
cd 2GELOGView/server
cp .env.example .env
nano .env
```

À remplir obligatoirement :

- `POSTGRES_PASSWORD` : chaîne aléatoire, par exemple `openssl rand -hex 24`.
- `COOKIE_SECRET` : chaîne aléatoire, par exemple `openssl rand -hex 32`.
- `DISCORD_CLIENT_SECRET`.
- `DISCORD_PROG_WEBHOOK_URL` et `DISCORD_REMINDER_WEBHOOK_URL`.
- `TMDB_API_KEY` **ou** `TMDB_READ_TOKEN`.

Le reste a des valeurs par défaut adaptées.

### Démarrage

```bash
docker compose up -d --build
docker compose logs -f api
curl https://planning-api.2gether-asso.fr/healthz
```

`docker compose logs -f api` doit afficher `Server listening`. Le `curl` doit renvoyer `{"ok":true,...}`.

### Reprise des données (une seule fois)

1. Sur le site, se connecter avec Discord avec un compte listé dans `ADMIN_DISCORD_IDS`. Il devient admin automatiquement.
2. Ouvrir Espace Admin → **Membres & rôles** :
   - **Importer le planning depuis le Google Sheet** : remplace tout le planning de la base par le contenu actuel du Sheet.
   - **Importer les anniversaires depuis le Google Sheet**.
3. Vérifier le planning sur le site. Il est maintenant servi par l'API.
4. À partir de là, **on n'édite plus le Google Sheet** : tout se fait dans Espace Admin → Événements.
   Le Sheet peut être archivé (lecture seule).

> Option de transition : `SHEET_SYNC_MINUTES=15` réimporte le Sheet toutes les 15 min.
> ⚠️ Dans ce mode, les modifications faites sur le site sont **écrasées** à chaque synchro, et l'éditeur affiche un avertissement.
> À n'utiliser que quelques jours au plus, puis remettre `0` et relancer avec `docker compose up -d`.

### Rôles

| Rôle | Qui | Accès |
|------|-----|-------|
| Membre | Tout compte Discord connecté | Voter aux sondages, saisir son anniversaire, pings Discord de rappel |
| Rédacteur de la prog | Choisi par un admin | Tableau de bord, éditeur d'événements, Prog Builder, statistiques |
| Admin | `ADMIN_DISCORD_IDS` + promus | Tout, plus sondages, anniversaires, rôles, permissions, réglages, validations, purge de la corbeille, imports, journal |

Permissions fines (V3.3, par rédacteur, dans Membres & rôles) : types d'événements autorisés et/ou « uniquement ses événements » (dont il/elle est responsable). Option « Validation des modifications » : les changements des rédacteurs attendent l'accord d'un admin (Tableau de bord).

### Bot Discord (optionnel, V3.3)

Pour que chaque session des `DISCORD_EVENTS_DAYS` prochains jours apparaisse dans l'onglet « Événements » du serveur Discord :

1. Developer Portal → l'application existante → **Bot** → *Reset Token* → `DISCORD_BOT_TOKEN`.
2. OAuth2 → URL Generator : scope `bot`, permission **Manage Events** ; ouvrir l'URL et ajouter le bot au serveur.
3. `DISCORD_GUILD_ID` = ID du serveur ; redémarrer l'API.
4. Espace Admin → Membres & rôles → cocher « Créer et tenir à jour les événements Discord » (puis « Synchroniser maintenant »).

La synchro tourne toutes les 10 minutes (25 opérations max par passage, pour rester sous les limites de Discord) : création, mise à jour (titre, horaire, description) et suppression quand une session est annulée ou retirée. Seuls les événements créés par l'API sont touchés.

Chaque événement porte une description (type, animateur, épisodes, fiche TMDB : synopsis, note, genres, durée) et une image de couverture (`@image`, sinon l'image TMDB, sinon la bannière du type). Sans « Durée réelle », la fin est calée sur la durée TMDB (film, ou somme des épisodes).

### Commandes slash (optionnel)

Le bot répond à `/planning`, `/fiche`, `/live demarrer|terminer`, `/event annuler|reporter` et `/prog apercu|publier`, sans connexion permanente à Discord (Discord appelle l'API en HTTP) :

1. Developer Portal → **General Information** : copier la *Public Key* dans `DISCORD_PUBLIC_KEY`, et renseigner *Interactions Endpoint URL* = `PUBLIC_URL/discord/interactions` (Discord vérifie l'URL à l'enregistrement : l'API doit déjà tourner avec la clé).
2. Ré-inviter le bot avec les scopes `bot` **et** `applications.commands`.
3. Redémarrer l'API : les commandes sont déclarées sur le serveur à chaque démarrage (ou `POST /api/v1/admin/discord-commands/register`).

Les droits sont ceux du site : `/live`, `/event` et `/prog` exigent le rôle rédaction (la personne doit s'être connectée une fois au site). Pour masquer ces commandes aux membres dans Discord : Paramètres du serveur → Intégrations → le bot → restreindre `/live`, `/event` et `/prog` au rôle staff.

Les rôles se donnent dans Espace Admin → Membres & rôles. Pour quelqu'un qui ne s'est jamais connecté, on saisit son ID Discord (Discord → Paramètres → Avancés → Mode développeur, puis clic droit sur le profil → Copier l'identifiant).

---

## 2. Exploitation courante

### Mise à jour

```bash
cd 2GELOGView && git pull
cd server && docker compose up -d --build
```

Les migrations de base (`server/migrations/*.sql`) s'appliquent automatiquement au démarrage.

### Sauvegardes

- **Automatiques** : chaque jour dans `server/backups/` (daily / weekly / monthly).
  **Copiez ce dossier hors du serveur** (NAS, disque externe, stockage distant) : une sauvegarde sur la même machine ne protège pas d'une panne disque.
- **Manuelle** :
  ```bash
  docker compose exec db pg_dump -U 2gelog 2gelog | gzip > backup-$(date +%F).sql.gz
  ```

### Restauration

```bash
docker compose stop api
docker compose exec -T db psql -U 2gelog -d postgres -c 'DROP DATABASE IF EXISTS "2gelog" WITH (FORCE);' -c 'CREATE DATABASE "2gelog" OWNER "2gelog";'
gunzip -c backups/daily/2gelog-AAAAMMJJ.sql.gz | docker compose exec -T db psql -U 2gelog -d 2gelog
docker compose start api
```

### Diagnostic

| Symptôme | Piste |
|----------|-------|
| Site : « Serveur injoignable » | `docker compose ps`, `docker compose logs caddy api`, DNS, ports 80/443 |
| Connexion Discord → « configuration » | `DISCORD_CLIENT_SECRET` vide, ou redirection absente du Developer Portal |
| Connexion OK mais pas connecté sur le site | Navigateur bloquant les cookies tiers. Site et API doivent rester sur le même domaine parent `2gether-asso.fr` |
| Pas de post du lundi | `DISCORD_PROG_WEBHOOK_URL`, `PROG_WEEKLY_ENABLED`, logs `api` vers 9h. L'état est visible dans le Prog Builder |
| Pas de ping de rappel | `DISCORD_REMINDER_WEBHOOK_URL`. Le membre doit être connecté **et** suivre l'événement. Les pings partent dans la fenêtre du délai choisi (au plus 15 min de retard) |
| Erreur CORS dans la console | Ajouter l'origine dans `ALLOWED_ORIGINS` |

Le journal des modifications (qui a changé quoi) est dans Espace Admin → Membres & rôles.

---

## 3. Développement local

```bash
cd server
npm install
npm test
```

`npm test` utilise PGlite (Postgres en mémoire) : aucun Docker ni service externe n'est nécessaire.

Pour lancer l'API en local contre un Postgres :

```bash
DATABASE_URL=postgres://... COOKIE_SECRET=dev COOKIE_SECURE=false \
  SITE_URL=http://localhost:5500 ALLOWED_ORIGINS=http://localhost:5500 PUBLIC_URL=http://localhost:8080 \
  npm run dev
```

Ensuite, dans `src/config.js`, mettre temporairement `API_URL: "http://localhost:8080"`.

Mode sans API : `API_URL: ""` dans `src/config.js`. Le site retombe sur les anciennes sources (Google Sheet en lecture seule). Les fonctions liées au compte (vote, anniversaire, éditeur, pings) sont alors indisponibles.

### Routes principales

| Accès | Routes |
|-------|--------|
| Public | `GET /api/v1/rows`, `/export.csv`, `/events`, `/birthdays`, `/polls/current`, `/me` ; `POST /api/v1/tmdb` |
| Membre | `GET/PUT/DELETE /api/v1/me/birthday`, `GET/PUT /api/v1/me/reminders`, `POST /api/v1/polls/:id/vote` |
| Public (V3.3) | `GET /api/v1/assets?kind=`, `/assets/:id` (images envoyées), `/img?u=` (proxy images TMDB), `/qr?text=` |
| Rédacteur | `/api/v1/editor/rows[/:id]` (+ `/history`, `/restore-version`, `/checklist`), `/editor/rows/bulk`, `/editor/rows/copy-week`, `/editor/trash[/:id/restore]`, `/editor/templates`, `/editor/suggestions`, `/editor/people`, `/editor/tmdb/search`, `/editor/assets`, `/editor/settings`, `/editor/activity`, `/editor/reviews`, `/editor/stream` (SSE), `/editor/presence`, `/editor/status` |
| Rédacteur (Prog) | `/editor/prog/presets[/:name]`, `/editor/prog/presets-config`, `POST /editor/prog/render`, `/editor/prog/posts[/:id]` (+ `/image`, `/refresh`, `/repost`) |
| Admin | `/api/v1/admin/birthdays`, `/admin/polls`, `/admin/users[/:id/permissions]`, `/admin/settings`, `/admin/reviews/:id/approve\|reject`, `/admin/discord-events/sync`, `DELETE /editor/trash/:id`, `/admin/import/*`, `/admin/audit` |
| Auth | `GET /auth/discord?return=`, `GET /auth/callback`, `POST /auth/logout` |
