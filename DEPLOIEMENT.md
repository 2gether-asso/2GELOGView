# Plan de déploiement de l'API 2GELOG (V3.3)

Ce document décrit la mise en production de l'API sur le serveur de l'asso, puis la bascule du site.
Le détail technique (variables, sauvegardes, restauration, diagnostic) est dans [server/README.md](server/README.md).

## Ce qu'on déploie

- Le site reste sur **GitHub Pages** (`planning.2gether-asso.fr`). Il est publié automatiquement à chaque push sur `main`.
- L'**API** tourne en Docker Compose sur notre serveur, sous `planning-api.2gether-asso.fr`. Le fichier est [server/docker-compose.yml](server/docker-compose.yml) et contient 4 services :

| Service | Image | Rôle | Données persistantes |
|---------|-------|------|----------------------|
| `db` | `postgres:16-alpine` | Base de données | volume `db-data` |
| `api` | construite depuis [server/Dockerfile](server/Dockerfile) (Node 20) | API + tâches planifiées (rappels, post du lundi, synchro Discord) | aucune, tout est en base, y compris les images envoyées |
| `caddy` | `caddy:2-alpine` | HTTPS Let's Encrypt automatique, ports 80/443 | volumes `caddy-data`, `caddy-config` |
| `backup` | `prodrigestivill/postgres-backup-local:16` | Dump quotidien (7 j / 4 sem. / 6 mois) | dossier `server/backups/` |

⚠️ **Le build se fait depuis la racine du dépôt**, pas depuis `server/`, car l'API réutilise des fichiers du site (`src/`, `assets/`).
Le `docker-compose.yml` le gère déjà (`context: ..`) : il suffit de lancer les commandes depuis `server/`.

**Ressources** : modestes. Compter environ 300 Mo de RAM pour l'API et autant pour Postgres. La base fera quelques dizaines de Mo.

## Répartition des tâches

| Qui | Quoi |
|-----|------|
| **Serveur** (responsable Docker) | DNS, ports, Docker, `.env`, démarrage, sauvegardes hors serveur, supervision |
| **Projet** (admin Discord / site) | Developer Portal Discord, webhooks, clé TMDB, transmission des secrets, push du site, import des données, recette fonctionnelle |

Les secrets (secret OAuth, webhooks, token du bot, clé TMDB) se transmettent **par un canal privé**, jamais dans le dépôt : il est public.
Ils ne vont que dans `server/.env` sur le serveur.

---

## Étape 0 : prérequis (à faire avant le jour J)

**Serveur**
- [ ] Docker Engine ≥ 24 et le plugin `docker compose` installés.
- [ ] DNS : enregistrement `A` `planning-api.2gether-asso.fr` → IP publique du serveur. Ajouter un `AAAA` si le serveur a de l'IPv6. Vérifier avec `dig +short planning-api.2gether-asso.fr`.
- [ ] Ports **80 et 443** ouverts et redirigés vers le serveur (box / pare-feu). Le port 80 est indispensable pour obtenir le certificat.
- [ ] Vérifier que rien n'écoute déjà sur 80/443 (`ss -tlnp | grep -E ':80|:443'`). Si un reverse proxy existe déjà, voir [l'annexe A](#annexe-a--reverse-proxy-existant).
- [ ] Prévoir où copier les sauvegardes **hors du serveur** (NAS, disque externe, stockage distant).

**Projet**
- [ ] Developer Portal Discord, application `1576635570954834090` :
  - [ ] OAuth2 → Redirects : ajouter `https://planning-api.2gether-asso.fr/auth/callback`.
  - [ ] OAuth2 → copier le Client Secret.
- [ ] Créer les webhooks : salon du programme et salon des rappels (obligatoires). Facultatifs : salon staff (tests), salon d'annonces, salons supplémentaires.
- [ ] Clé TMDB (v3) ou jeton de lecture (v4).
- [ ] Optionnel, pour les événements Discord automatiques :
  - [ ] Bot → Reset Token.
  - [ ] Inviter le bot avec les permissions *Create Events* et *Manage Events* (« Créer des événements » et « Gérer les événements »).
  - [ ] Après démarrage : Espace Admin → Membres & rôles → **Tester la configuration du bot** doit être tout vert.
  - [ ] Noter l'ID du serveur Discord.
- [ ] Transmettre ces valeurs au responsable serveur par un canal privé.

## Étape 1 : installer l'API (sans toucher au site)

À ce stade, le site en ligne continue de fonctionner comme avant (Google Sheet). Rien n'est visible pour les membres.

```bash
git clone https://github.com/2gether-asso/2GELOGView.git
cd 2GELOGView/server
cp .env.example .env
chmod 600 .env
nano .env
```

Dans `.env` :

| Variable | Valeur |
|----------|--------|
| `POSTGRES_PASSWORD` | `openssl rand -hex 24` |
| `COOKIE_SECRET` | `openssl rand -hex 32` |
| `DISCORD_CLIENT_SECRET` | fourni par Projet |
| `DISCORD_PROG_WEBHOOK_URL`, `DISCORD_REMINDER_WEBHOOK_URL` | fournis par Projet |
| `TMDB_API_KEY` **ou** `TMDB_READ_TOKEN` | fourni par Projet |
| `DISCORD_STAFF_WEBHOOK_URL`, `DISCORD_ANNOUNCE_WEBHOOK_URL`, `DISCORD_EXTRA_PROG_WEBHOOKS`, `DISCORD_BOT_TOKEN`, `DISCORD_GUILD_ID` | optionnels, fournis par Projet |
| **`PROG_WEEKLY_ENABLED`** | **`false` pour l'instant** (évite un double post du lundi pendant la bascule) |
| **`SHEET_SYNC_MINUTES`** | **`5` pour l'instant** (remplit la base depuis le Google Sheet, voir étape 2) |

Les autres valeurs (domaines, `ALLOWED_ORIGINS`, `ADMIN_DISCORD_IDS`…) sont déjà correctes dans `.env.example`.

⚠️ **Ne pas changer `POSTGRES_PASSWORD` après le premier démarrage.** Postgres le fixe à la création du volume `db-data`.

Lancer :

```bash
docker compose pull        # télécharge l'image publiée sur GHCR (ghcr.io/2gether-asso/2gelog-api)
docker compose up -d
docker compose ps
docker compose logs -f api
```

Le premier démarrage prend quelques minutes (build + certificat).

- Les 4 services doivent être `running`, et `db` / `api` `healthy`.
- Les logs `api` doivent montrer les migrations puis `Server listening`.

Vérifications :

```bash
curl -s https://planning-api.2gether-asso.fr/healthz
curl -sI https://planning-api.2gether-asso.fr/healthz | head -1
docker compose logs caddy | grep -i certificate
```

- Le premier `curl` doit renvoyer `{"ok":true,...}`.
- Le deuxième doit renvoyer `HTTP/2 200` avec un certificat valide.
- Les logs `caddy` montrent le certificat obtenu.

## Étape 2 : pré-remplir la base

Avec `SHEET_SYNC_MINUTES=5`, l'API recopie le Google Sheet dans la base toutes les 5 minutes. Au bout de 5 minutes au plus :

```bash
curl -s https://planning-api.2gether-asso.fr/api/v1/rows | head -c 500
```

Ça doit afficher des événements, pas `[]`.

## Étape 3 : bascule du site (Projet, avec Serveur en appui)

Choisir un moment calme : pas de session en cours, et pas un lundi matin.

1. **Projet** : commit et push de la V3.3 sur `main`. GitHub Pages republie le site en environ 2 minutes (onglet *Actions*).
   - À partir de là, le site lit l'API.
   - Les connexions Discord passent par `planning-api.2gether-asso.fr/auth/callback`.
2. **Projet** : se connecter sur le site avec un compte listé dans `ADMIN_DISCORD_IDS`. Il devient admin automatiquement.
3. **Projet** : Espace Admin → Membres & rôles → **Importer les anniversaires depuis le Google Sheet**.
   - Le planning est déjà là, grâce à l'étape 2.
   - Ne relancer « Importer le planning » que si quelque chose manque : cet import **remplace tout le planning**.
4. **Serveur** : couper la synchro du Sheet et réactiver le post du lundi.
   - Sans ça, toute modification faite sur le site serait écrasée toutes les 5 minutes.

   ```bash
   sed -i 's/^SHEET_SYNC_MINUTES=.*/SHEET_SYNC_MINUTES=0/; s/^PROG_WEEKLY_ENABLED=.*/PROG_WEEKLY_ENABLED=true/' .env
   docker compose up -d
   ```

5. **Projet** : désactiver les anciens automatismes, sinon il y aura des doublons :
   - les workflows n8n `/poll/*`, `/tmdb-lookup` et `/prog-post` ;
   - la base Grist (cache TMDB).

   Passer le Google Sheet en lecture seule et prévenir les rédacteurs qu'on n'y touche plus.

## Étape 4 : recette (environ 15 minutes, Projet)

- [ ] Le planning s'affiche ; la modale d'un événement s'ouvre, avec son affiche TMDB.
- [ ] Connexion / déconnexion Discord. Si on reste « non connecté » après le retour de Discord, voir le diagnostic dans le README (cookies).
- [ ] Espace Admin → Membres & rôles : donner le rôle « Rédacteur » à un compte test.
- [ ] Éditeur :
  - créer un brouillon, l'enregistrer, le publier ;
  - annuler une date d'une série avec l'annonce cochée → le message arrive dans le salon d'annonces ;
  - mettre l'événement à la corbeille, puis le restaurer.
- [ ] Prog Builder : envoyer vers **Staff (test)** → le message arrive. Puis **Mettre à jour** → le même message est modifié, pas de nouveau message.
- [ ] Importer une image de fond (teste l'envoi de fichiers via Caddy).
- [ ] Ouvrir l'éditeur dans deux navigateurs avec deux comptes → le badge « en cours de modification » apparaît (teste le temps réel via Caddy).
- [ ] Suivre un événement proche avec le rappel à 5 min → ping reçu dans le salon des rappels.
- [ ] Voter à un sondage ; saisir son anniversaire depuis le menu compte.
- [ ] Si le bot est configuré : Membres & rôles → activer les événements Discord → **Synchroniser maintenant** → les événements apparaissent dans Discord.
- [ ] Le lendemain : un fichier existe dans `server/backups/daily/`.

## Étape 5 : exploitation (Serveur)

- **Sauvegardes hors serveur** : copier `server/backups/` ailleurs chaque jour (cron + `rsync`/`rclone`). Les images envoyées sont dans la base, donc dans ces dumps.
  - Tester une restauration une fois (procédure dans le README), idéalement sur une autre machine.
- **Mises à jour** :

  ```bash
  cd 2GELOGView/server && git pull && docker compose pull && docker compose up -d
  ```

  Les migrations s'appliquent seules au démarrage. Mettre à jour le serveur **avant ou en même temps** que le push du site quand une version touche les deux.
- **Supervision** : surveiller `https://planning-api.2gether-asso.fr/healthz`, par exemple avec Uptime Kuma ou une alerte toutes les 5 minutes.
  - Le conteneur `api` a aussi un healthcheck Docker.
- **Logs** : `docker compose logs --since 1h api`. Les logs Docker n'ont pas de rotation par défaut : prévoir `max-size` dans `/etc/docker/daemon.json`, par exemple `"log-opts": {"max-size": "10m", "max-file": "3"}`.
- **Fuseau** : tout est en `Europe/Paris` (rappels, post du lundi 9h). Ne pas changer `TZ`.

## Retour arrière

| Situation | Action |
|-----------|--------|
| L'API ne démarre pas (étapes 1-2) | Aucun impact sur le site. Corriger, puis `docker compose up -d --build`. Repartir de zéro : `docker compose down -v` (⚠️ efface la base). |
| Problème grave après la bascule (étape 3) | **Projet** : dans `src/config.js`, mettre `API_URL: ""` et pousser. Le site revient en lecture seule sur le Google Sheet. ⚠️ Les modifications faites entre-temps sur le site ne sont pas dans le Sheet : les reporter à la main. Les comptes, votes, rappels et le Prog Builder sont indisponibles dans ce mode. |
| Base abîmée | Restaurer le dernier dump (procédure dans le README). |

---

## Annexe A : reverse proxy existant

Si le serveur a déjà un nginx / Traefik / Caddy sur 80/443, ne pas lancer le service `caddy` du projet.
Créer `server/docker-compose.override.yml` (non commité) :

```yaml
services:
  caddy:
    profiles: ["disabled"]
  api:
    ports:
      - "127.0.0.1:8080:8080"
```

Le proxy existant doit envoyer `planning-api.2gether-asso.fr` vers `127.0.0.1:8080`, avec :

- en-têtes `Host`, `X-Forwarded-For` et `X-Forwarded-Proto` (l'API fait confiance au proxy) ;
- taille de requête d'au moins **10 Mo** (images jusqu'à 8 Mo ; nginx : `client_max_body_size 10m;`) ;
- **pas de mise en tampon** ni de timeout court sur `/api/v1/editor/stream` : c'est le flux temps réel (SSE). Pour nginx :

```nginx
location /api/v1/editor/stream {
    proxy_pass http://127.0.0.1:8080;
    proxy_http_version 1.1;
    proxy_set_header Connection "";
    proxy_buffering off;
    proxy_read_timeout 1h;
}
```

## Annexe B : aide-mémoire

```bash
docker compose ps                         # état des services
docker compose logs -f api                # logs en direct
docker compose restart api                # redémarrer l'API (après un changement de .env : docker compose up -d)
docker compose exec db psql -U 2gelog     # console SQL
docker compose exec db pg_dump -U 2gelog 2gelog | gzip > backup-$(date +%F).sql.gz   # sauvegarde manuelle
```
