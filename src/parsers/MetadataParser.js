import { DateUtils } from '../utils/DateUtils.js';
import { parseNames, parseFtLine, parseRaisedLine, parseBeneficiaryLine } from './SheetConventions.js';

// Retire les diacritiques (accents) d'une chaine : "episode" et "épisode" deviennent identiques.
// Regex sur la plage Unicode des marques diacritiques combinantes (U+0300-U+036F).
function stripAccents(str) {
    return str.normalize("NFD").replace(/[̀-ͯ]/g, "");
}

// Clés `@` qui peuvent apparaître plusieurs fois sur des lignes distinctes pour accumuler
// plusieurs valeurs (ex: plusieurs clips YouTube ou captures d'écran pour un même événement,
// voir @clip/@screen dans GUIDE_METADONNEES.md) - au lieu du comportement par défaut où la
// dernière occurrence écrase silencieusement les précédentes.
const KEY_ALIASES = { platforme: "plateforme", platform: "plateforme" };

const REPEATABLE_META_KEYS = new Set(["clip", "short", "screen"]);

// "@ft:Helldwin, Sky" / "@participants:..." : même effet qu'une ligne "Ft. Helldwin, Sky".
const PARTICIPANT_META_KEYS = new Set(["ft", "participants", "avec"]);

export class MetadataParser {
    /**
     * Analyse une chaîne de caractères pour en extraire les tags, les métadonnées et le texte libre.
     * @param {string} text
     * @returns {Object} { tags: Array, meta: Object, content: string }
     */
    static parse(text) {
        // Set (pas juste un tableau) : dédoublonne les tags répétés — notamment pendant la
        // migration Notes -> Tags (voir EventGenerator.generate()), où une même ligne peut
        // temporairement porter le même #tag dans les deux colonnes fusionnées ici.
        const tagSet = new Set();
        const meta = {};
        const linesContent = [];
        // V3.4 (voir SheetConventions.js) : participants "Ft. ...", montant "… € récoltés",
        // bénéficiaire "au profit de …" - hors de `meta` pour ne rien changer à son contenu.
        const participants = [];
        const addParticipants = (names) => names.forEach(n => {
            if (!participants.some(p => p.toLowerCase() === n.toLowerCase())) participants.push(n);
        });
        let raised = null;
        let beneficiary = null;
        const result = () => ({ tags: [...tagSet], meta, content: linesContent.join("\n").trim(), participants, raised, beneficiary });

        if (!text) return result();

        text.split("\n").forEach(line => {
            const trimmedLine = line.trim();
            if (!trimmedLine) return;

            // 1. Détection des Tags (#tag) - plusieurs tags sur une même ligne ("#GarticPhone
            // #AmongUs", habitude courante en copiant-collant depuis Discord) sont acceptés en
            // plus du format "un par ligne" documenté : on découpe sur CHAQUE "#" plutôt que de
            // ne retirer que le premier, sans quoi tout le reste de la ligne (second "#" inclus)
            // finissait avalé comme un unique tag. Un "#" isolé ne produit aucune entrée vide
            // (filter Boolean) ; une ligne à un seul tag garde exactement son comportement
            // d'avant (aucun "#" supplémentaire à découper).
            if (trimmedLine.startsWith("#")) {
                trimmedLine.split("#").map(t => t.trim().toLowerCase()).filter(Boolean).forEach(t => tagSet.add(t));
                return;
            }

            // 2. Détection des Métadonnées Modernes (@cle:valeur)
            if (trimmedLine.startsWith("@")) {
                const parts = trimmedLine.slice(1).split(":");
                if (parts.length >= 2) {
                    // Les accents sont retirés de la clé ("@Épisode" -> "episode") pour que
                    // @episode et @épisode pointent tous les deux vers la même métadonnée.
                    const rawKey = stripAccents(parts[0].trim().toLowerCase());
                    // Fautes de frappe / variantes vues dans le tableur ("@platforme").
                    const key = KEY_ALIASES[rawKey] || rawKey;
                    const value = parts.slice(1).join(":").trim();
                    if (PARTICIPANT_META_KEYS.has(key)) {
                        addParticipants(parseNames(value));
                    } else if (REPEATABLE_META_KEYS.has(key)) {
                        if (!Array.isArray(meta[key])) meta[key] = [];
                        meta[key].push(value);
                    } else {
                        meta[key] = value;
                    }
                    return;
                }
            }

            // 3. Rétro-compatibilité : Détection de l'ancien format "Loc : ..."
            if (/^loc\s*:/i.test(trimmedLine)) {
                const parts = trimmedLine.split(":");
                meta["loc"] = parts.slice(1).join(":").trim();
                return;
            }
            if (/partenaire/i.test(trimmedLine)) meta["partenaire"] = "true";
            if (/sanctuaire/i.test(trimmedLine)) meta["sanctuaire"] = "true";

            // 4. Épisode daté ("JJ/MM/AAAA : texte", voir DateUtils.extractEpisodes/
            // isEpisodeLine, § 5 du guide) : exclu du texte libre. Ce contenu est déjà
            // exploité/affiché ailleurs (bloc "Episode(s)" de la modale, un par occurrence
            // générée) - le laisser ici dupliquait la liste ENTIÈRE des dates de la ligne
            // (pas juste celle de l'occurrence affichée) dans "Notes complémentaires".
            if (DateUtils.isEpisodeLine(trimmedLine)) return;

            // 5. Conventions du tableur (V3.4) : affichées dans des blocs dédiés de la modale.
            const amount = parseRaisedLine(trimmedLine);
            if (amount !== null) { raised = (raised || 0) + amount; return; }
            const forWho = parseBeneficiaryLine(trimmedLine);
            if (forWho) { beneficiary = beneficiary ? `${beneficiary}, ${forWho}` : forWho; return; }
            const ft = parseFtLine(trimmedLine);
            if (ft) {
                addParticipants(ft.names);
                // "Ft. A, B" seul : la liste est affichée en chips, la ligne est retirée. Avec un
                // texte avant ("ARC Raiders ft. A, B"), la ligne reste dans les notes.
                if (!ft.prefix && !ft.extra) return;
            }

            // Si ce n'est ni un tag, ni une méta, ni un épisode daté, c'est du texte libre
            linesContent.push(line);
        });

        return result();
    }
}
