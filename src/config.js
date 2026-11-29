export const CONFIG = {
    // Numéro de version affiché (titre de l'onglet, badge d'en-tête) et utilisé comme `label` de
    // la dernière entrée de PATCH_NOTES_HISTORY (main.js) - point de vérité UNIQUE (V2.8) : avant,
    // ces 3 endroits étaient chacun mis à jour à la main lors d'un bump de version, avec le risque
    // (déjà constaté) d'en oublier un et de se retrouver avec un titre/badge en retard sur ce que
    // le code fait réellement depuis un moment. Les entrées PLUS ANCIENNES de l'historique restent
    // des chaînes figées (ce sont des versions passées, elles ne doivent plus bouger).
    APP_VERSION: "V3.1",

    CSV_URL: "https://docs.google.com/spreadsheets/d/e/2PACX-1vSVu8Z5ZxyDpRVG3eFFLuWH_iWKZyKuLWKvW617wBfAMT6no6UVah6HSqlhM8LDKjheEc4EBfSXgooM/pub?gid=0&single=true&output=csv",

    // Tableur séparé (V2.3) listant les anniversaires des membres communiqués volontairement
    // (colonne "Affiché sur le log" = filtre opt-in, voir BirthdayService.js) - distinct du
    // planning principal ci-dessus, sans lien avec les événements CSV.
    BIRTHDAY_CSV_URL: "https://docs.google.com/spreadsheets/d/e/2PACX-1vRiRmLQ7M3VN___uUAfYRQUDl3k6OXPgzNv66ZuQt2uOBZyY3RFGOSL4uBfNedc4LOyeVKKn4CkCRHu/pub?gid=0&single=true&output=csv",

    // Sondages communautaires (V2.4) : seule brique dynamique du site, portée par une instance
    // n8n externe (2 workflows -> Google Sheet "2GEPOLL") plutôt que par un vrai backend, pour
    // rester sur du GitHub Pages 100% statique côté app (voir PollService.js). Une panne/absence
    // de ce service ne doit jamais bloquer le reste de l'app - simplement pas de sondage affiché.
    POLL_CURRENT_URL: "https://n8n.matiboux.com/webhook/poll/current",
    POLL_VOTE_URL: "https://n8n.matiboux.com/webhook/vote",

    // Fiches TMDB (V2.7) pour les événements Film/Série : même logique que le sondage
    // ci-dessus - un webhook n8n fait proxy vers l'API TMDB plutôt que d'appeler TMDB
    // directement depuis le navigateur, pour ne JAMAIS exposer la clé API TMDB dans le
    // code source public de ce repo (voir GUIDE_METADONNEES.md § 12 et TMDBService.js).
    // Absence/panne de ce service : dégradation silencieuse, jamais bloquant (pas de lien
    // "Voir sur TMDB", pas d'affiche de repli - juste la bannière générique du type).
    TMDB_LOOKUP_URL: "https://n8n.matiboux.com/webhook/tmdb-lookup",

    // URL publique du site déployé (domaine personnalisé, voir CNAME à la racine du dépôt) :
    // servi à la racine (pas de sous-chemin /2GELOGView/) contrairement à l'URL github.io brute.
    // Utilisée par les scripts CI (generate-embeds.js, generate-ics.js, post-discord-digest.js,
    // hors navigateur) pour construire des URLs absolues (og:image, liens d'aperçu/abonnement).
    SITE_URL: "https://planning.2gether-asso.fr/",

    // Lieu affiché quand aucun @location/@loc n'est renseigné dans les Notes (voir
    // EventGenerator). Centralisé ici pour n'avoir qu'un seul endroit à changer.
    DEFAULT_LOCATION: "Discord 2GETHER",

    // Organisateur affiché quand aucun @host/@orga n'est renseigné : la grande majorité
    // des sessions sans mention explicite sont animées par Helldwin.
    DEFAULT_HOST: "Helldwin",

    // Un événement "En Cours" dont la fin n'est qu'une estimation (endIsEstimate, voir
    // EventGenerator) ou totalement inconnue ne doit être présenté comme "en direct
    // maintenant" (bandeau, pastille animée) que peu de temps après son début : sans
    // cette limite, une série dont la durée réelle n'est toujours pas renseignée dans le
    // tableur (ex: un seul épisode regardé, jamais refermé) resterait "en direct" des
    // semaines durant. Un événement à fin confirmée (réelle ou explicite) reste lui
    // toujours fiable, quel que soit son âge : cette limite ne s'applique qu'à l'incertain.
    LIVE_GRACE_HOURS: 6,

    // Connexion organisateur via Discord (V3.1, remplace l'ancien mot de passe ?admin) - voir
    // DiscordAuth.js et GUIDE_ADMIN.md pour la mise en place. OAuth2 "implicit grant" (scope
    // `identify` uniquement) : aucun secret côté site, le navigateur récupère juste un jeton qui
    // permet de lire l'identité du compte Discord, comparée à ADMIN_IDS ci-dessous.
    // ⚠️ Site 100% statique : cette vérification côté navigateur ne fait que MASQUER l'interface
    // admin (dont les données sont de toute façon publiques). La seule action réellement
    // privilégiée - poster sur Discord depuis le Prog Builder - est re-vérifiée côté serveur par
    // le proxy n8n (PROG_WEBHOOK_PROXY_URL), qui contrôle lui-même le jeton auprès de Discord.
    DISCORD_AUTH: {
        // ID client de l'application Discord (Discord Developer Portal → votre application →
        // OAuth2 → Client ID). Laisser "" désactive la connexion (bouton affiché mais inactif).
        CLIENT_ID: "1576635570954834090",
        // URL de retour après connexion : doit figurer EXACTEMENT dans la liste "Redirects" de
        // l'application Discord. null = page courante (origin + chemin), ex: SITE_URL en prod.
        REDIRECT_URI: "https://planning.2gether-asso.fr/",
        // IDs des comptes Discord autorisés (mode développeur Discord → clic droit sur le profil
        // → Copier l'identifiant). Un compte non listé peut se connecter mais n'a aucun accès :
        // son ID lui est affiché dans le menu pour qu'il puisse le transmettre.
        ADMIN_IDS: [
            "184008667690041345", "785223211730075709", "243371189257371649"
        ]
    },

    // Proxy n8n qui poste l'image du Prog Builder sur le webhook Discord (même principe que
    // TMDB_LOOKUP_URL : l'URL du webhook Discord ne doit JAMAIS apparaître dans ce dépôt public).
    // Contrat attendu (voir GUIDE_ADMIN.md) : POST multipart (`file` PNG + `content`), en-tête
    // `Authorization: Bearer <jeton Discord>` que n8n vérifie via GET discord.com/api/users/@me.
    // "" = bouton "Envoyer sur Discord" masqué (téléchargement/copie de l'image toujours dispo).
    PROG_WEBHOOK_PROXY_URL: "https://n8n.matiboux.com/webhook/prog-post",

    // Prog Builder (V3.1) - voir ProgRenderer.js (rendu partagé navigateur + CI) et
    // ProgBuilderView.js. DEFAULTS sert à la fois de réglages initiaux du Builder ET de modèle
    // pour le post automatique hebdomadaire (scripts/post-discord-digest.js, lundi matin) :
    // le bouton "Copier comme réglages par défaut" du Builder produit un bloc à coller ici.
    PROG_BUILDER: {
        // ID du rôle mentionné en tête du message Discord (optionnel, "" = pas de mention).
        MEMBER_ROLE_ID: "",
        DEFAULTS: {
            background: "gradient",
            accent: "#6366f1",
            headline: "",
            note: "",
            showEmptyDays: true,
            showBanners: true
        }
    },

    // `image` et `url` sont les valeurs par défaut utilisées pour un événement de ce
    // type quand ses Notes ne précisent pas leur propre @image / @url (ou @lien/@link
    // pour l'url) — voir GUIDE_METADONNEES.md. Un événement qui renseigne sa propre
    // métadonnée prime toujours sur la valeur par défaut ci-dessous. Laissez à "" pour
    // ne rien afficher par défaut sur ce type ; complétez avec vos propres URLs
    // (affiche/bannière de type, lien vers votre chaîne, catégorie Twitch, etc.).
    // `img` pointe dans assets/img/badges/ (icône de type sur les tuiles/modale) ;
    // `image` par défaut pointe dans assets/img/default/ (bannière locale, plus fiable
    // qu'un lien CDN Discord qui finit toujours par expirer).
    THEMES: {
        "Soirée Jeux":      { img: "soiree-jeux.png", col: "#4fc4e8", cat: "jeux", image: "./assets/img/default/Gaming Banner.png", url: "" },
        "Bravery":          { img: "bravery.png", col: "#e8c44f", cat: "jeux", image: "./assets/img/default/Bravery Banner.png", url: "" },
        "Soirée Film":      { img: "soiree-film.png", col: "#e84f4f", cat: "visionnage", image: "./assets/img/default/Movie Banner.png", url: "" },
        "Soirée Série":     { img: "soiree-serie.png", col: "#e84f4f", cat: "visionnage", image: "./assets/img/default/Movie Banner.png", url: "" },
        "Soirée Spéciale":  { img: "soiree-speciale.png", col: "#704fe8", cat: "special", image: "./assets/img/default/Spécial Banner.png", url: "" },
        "Hors Prog":        { img: "hors-prog.png", col: "#914fe8", cat: "hors prog", image: "./assets/img/default/Mystery Banner.png", url: "" },
        "Gazette 2025":     { img: "gazette-2025.png", col: "#bd8f5e", cat: "gazette", image: "", url: "" },
        "Gazette 2026":     { img: "gazette-2026.png", col: "#5ebd8f", cat: "gazette", image: "./assets/img/default/Gazette Banner2026.png", url: "" },
        "Event St Valentin":{ img: "st-valentin.png", col: "#bd5ea4", cat: "special", image: "./assets/img/default/Valentine Banner.png", url: "" },
        "Meet Up":          { img: "meet-up.png", col: "#3b82f6", cat: "irl", image: "", url: "" },
        "Partenaire":       { img: "meet-up.png", col: "#ef4444", cat: "externe", image: "", url: "" },
        "Sanctuaire":       { img: "meet-up.png", col: "#a855f7", cat: "irl", image: "", url: "" },
        "Event Halloween":  { img: "halloween.png", col: "#e6b33e", cat: "special", image: "", url: "" },
        "Event Nowel":      { img: "nowel.png", col: "#79bd57", cat: "special", image: "", url: "" },
        "JDR":              { img: "jdr.png", col: "#e342de", cat: "jdr", image: "", url: "" },
        "Soirée Minecraft": { img: "minecraft.png", col: "#42e342", cat: "jeux", image: "", url: "" },
        "Annulé / Reporté": { img: "hors-prog.png", col: "#ef4444", cat: "annulé", image: "", url: "" },
        "default":          { img: "hors-prog.png", col: "#914fe8", cat: "hors prog", image: "", url: "" }
    }
};
