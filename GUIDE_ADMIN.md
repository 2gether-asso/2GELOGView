# Espace Admin : connexion Discord & Prog Builder

Depuis la V3.1, l'accès aux outils organisateur ne passe plus par `?admin` + mot de passe, mais
par une **connexion Discord**. Le **Prog Builder** (onglet de l'Espace Admin) génère l'image du
programme de la semaine et l'envoie sur Discord. Un post automatique part aussi chaque lundi matin.

## 1. Application Discord (connexion)

1. <https://discord.com/developers/applications> → **New Application** (ex : « 2GELOG »).
2. **OAuth2** → copier le **Client ID** dans `CONFIG.DISCORD_AUTH.CLIENT_ID` (`src/config.js`).
3. **OAuth2 → Redirects** → ajouter exactement `https://planning.2gether-asso.fr/`
   (et `http://localhost:XXXX/` pour tester en local).
4. Aucun *client secret* n'est utilisé : le site utilise le flux « implicit grant », scope `identify`.

## 2. Liste des admins

Mode développeur Discord → clic droit sur un profil → **Copier l'identifiant**, puis ajouter l'ID
dans `CONFIG.DISCORD_AUTH.ADMIN_IDS`. Un compte connecté mais non listé voit son propre ID dans le
menu : il peut le transmettre pour être ajouté.

> ⚠️ Côté site, cette liste ne fait que **masquer** l'interface (site statique, données publiques).
> La vraie vérification se fait dans le proxy n8n (§ 3), qui doit avoir **sa propre copie** de la liste.

## 3. Proxy n8n « Envoyer sur Discord » (`PROG_WEBHOOK_PROXY_URL`)

L'URL du webhook Discord ne doit jamais apparaître dans ce dépôt public. Le bouton du Prog Builder
envoie donc l'image à un webhook n8n (`/webhook/prog-post` par défaut), qui la transmet à Discord.

**Requête reçue** : `POST multipart/form-data`, avec les champs suivants :

| champ          | contenu                                  |
|----------------|------------------------------------------|
| `file`         | l'image PNG (`programme-semaine-NN.png`) |
| `content`      | le texte du message Discord              |
| `access_token` | le jeton OAuth Discord de l'organisateur |

**Le workflow n8n doit :**

1. Node *Webhook* : méthode POST, *Binary Data* activé, *Allowed Origins (CORS)* =
   `https://planning.2gether-asso.fr`.
2. *HTTP Request* `GET https://discord.com/api/v10/users/@me`, en-tête
   `Authorization: Bearer {{ $json.body.access_token }}`.
3. *IF* : réponse OK **et** `id` présent dans la liste des admins (copie côté n8n). Sinon, répondre
   **403**.
4. *HTTP Request* `POST <URL du webhook Discord>` en multipart : `payload_json` =
   `{"content": "...", "allowed_mentions": {"parse": ["roles"]}}` et `files[0]` = le binaire reçu.
5. *Respond to Webhook* : 200 `{ "ok": true }`.

Tant que ce workflow n'existe pas, le bouton renvoie une erreur. **Télécharger PNG** et **Copier
l'image** restent toujours disponibles. Mettre `PROG_WEBHOOK_PROXY_URL: ""` masque le bouton.

## 4. Post automatique du lundi (GitHub Actions)

Le workflow `.github/workflows/weekly-prog.yml` tourne chaque lundi à 07:00 UTC. On peut aussi le
lancer à la main depuis l'onglet Actions (choix : semaine en cours ou suivante).

- Secret `DISCORD_WEBHOOK_URL` (requis) et `DISCORD_MEMBER_ROLE_ID` (optionnel), dans
  *Settings → Secrets and variables → Actions*.
- Le style vient de `CONFIG.PROG_BUILDER.DEFAULTS`. Pour le changer : régler le Builder, cliquer
  **Copier comme défaut**, puis coller le bloc dans `src/config.js`.
- Test local sans poster :
  `DRY_RUN_OUTPUT=prog.png node scripts/post-discord-digest.js`.

## 5. Assets

- Fonds : bannières de `assets/img/default/` (liste `PROG_BACKGROUNDS` dans
  `src/services/ProgRenderer.js`). Pour ajouter un fond : déposer l'image, puis ajouter une entrée.
- Icônes de type : `assets/img/badges/` (via `CONFIG.THEMES[type].img`).
- Bannières dans les cartes : uniquement les images **locales** (`./assets/...`). Les affiches
  distantes (TMDB, CDN Discord) bloqueraient l'export du canvas.
- Police : `assets/fonts/PlusJakartaSans-*.ttf` (licence OFL), utilisée pour le rendu en CI.
