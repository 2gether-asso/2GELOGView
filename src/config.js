export const CONFIG = {
    // Numéro de version affiché (titre de l'onglet, badge d'en-tête) et utilisé comme `label` de
    // la dernière entrée de PATCH_NOTES_HISTORY (main.js) - point de vérité UNIQUE (V2.8) : avant,
    // ces 3 endroits étaient chacun mis à jour à la main lors d'un bump de version, avec le risque
    // (déjà constaté) d'en oublier un et de se retrouver avec un titre/badge en retard sur ce que
    // le code fait réellement depuis un moment. Les entrées PLUS ANCIENNES de l'historique restent
    // des chaînes figées (ce sont des versions passées, elles ne doivent plus bouger).
    APP_VERSION: "V3.4",

    CSV_URL: "https://docs.google.com/spreadsheets/d/e/2PACX-1vSVu8Z5ZxyDpRVG3eFFLuWH_iWKZyKuLWKvW617wBfAMT6no6UVah6HSqlhM8LDKjheEc4EBfSXgooM/pub?gid=0&single=true&output=csv",

    // Autres onglets du même tableur (V3.4), importables dans l'API depuis le Mode Admin :
    // historique hebdo des « S.Ciné Choix AAAA » et « Boîte à idées » (voir community.js).
    CINE_CHOICE_GIDS: { 2024: 882131118, 2025: 852435843, 2026: 1452647891, 2027: 615108779 },
    IDEAS_GID: 832595433,
    sheetTabUrl(gid) {
        return this.CSV_URL.replace(/gid=\d+/, `gid=${gid}`);
    },

    // Tableur séparé (V2.3) listant les anniversaires des membres communiqués volontairement
    // (colonne "Affiché sur le log" = filtre opt-in, voir BirthdayService.js) - distinct du
    // planning principal ci-dessus, sans lien avec les événements CSV.
    BIRTHDAY_CSV_URL: "https://docs.google.com/spreadsheets/d/e/2PACX-1vRiRmLQ7M3VN___uUAfYRQUDl3k6OXPgzNv66ZuQt2uOBZyY3RFGOSL4uBfNedc4LOyeVKKn4CkCRHu/pub?gid=0&single=true&output=csv",

    // Sondages communautaires (V2.4) : seule brique dynamique du site, portée par une instance
    // n8n externe (2 workflows -> Google Sheet "2GEPOLL") plutôt que par un vrai backend, pour
    // rester sur du GitHub Pages 100% statique côté app (voir PollService.js). Une panne/absence
    // de ce service ne doit jamais bloquer le reste de l'app - simplement pas de sondage affiché.
    // ⚠️ Mode sans API uniquement (API_URL vide) : remplacé par /api/v1/polls de l'API.
    POLL_CURRENT_URL: "https://n8n.matiboux.com/webhook/poll/current",
    POLL_VOTE_URL: "https://n8n.matiboux.com/webhook/vote",

    // Fiches TMDB (V2.7) pour les événements Film/Série : même logique que le sondage
    // ci-dessus - un webhook n8n fait proxy vers l'API TMDB plutôt que d'appeler TMDB
    // directement depuis le navigateur, pour ne JAMAIS exposer la clé API TMDB dans le
    // code source public de ce repo (voir GUIDE_METADONNEES.md § 12 et TMDBService.js).
    // Absence/panne de ce service : dégradation silencieuse, jamais bloquant (pas de lien
    // "Voir sur TMDB", pas d'affiche de repli - juste la bannière générique du type).
    // ⚠️ Mode sans API uniquement (API_URL vide) : remplacé par /api/v1/tmdb de l'API.
    TMDB_LOOKUP_URL: "https://n8n.matiboux.com/webhook/tmdb-lookup",

    // URL publique du site déployé (domaine personnalisé, voir CNAME à la racine du dépôt) :
    // servi à la racine (pas de sous-chemin /2GELOGView/) contrairement à l'URL github.io brute.
    // Utilisée par les scripts CI (generate-embeds.js, generate-ics.js, API server/,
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

    // API 2GELOG (V3.2, voir server/ et DEPLOIEMENT.md) : source de vérité du planning,
    // connexion Discord (rôles membre / rédacteur de la prog / admin), sondages, anniversaires,
    // proxy TMDB, rappels Discord et post du programme. Les secrets (webhooks Discord, clé TMDB,
    // secret OAuth) vivent UNIQUEMENT dans le .env du serveur, jamais dans ce dépôt.
    // "" = ancien mode sans API (Google Sheet + n8n), gardé uniquement comme repli de transition.
    API_URL: "https://planning-api.2gether-asso.fr",
    // Export CSV du planning (mêmes colonnes que l'ancien Google Sheet) : lu par les scripts CI
    // (aperçus Discord, flux .ics) et le widget. Retombe sur le Sheet en mode sans API.
    get PLANNING_CSV_URL() {
        return this.API_URL ? `${this.API_URL}/api/v1/export.csv` : this.CSV_URL;
    },

    // Prog Builder - voir ProgRenderer.js (rendu partagé navigateur + API) et ProgBuilderView.js.
    // DEFAULTS n'est qu'un point de départ : le préréglage réellement utilisé (Builder ET post
    // automatique du lundi) est enregistré sur l'API via "Enregistrer comme défaut".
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
