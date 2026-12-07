// Conventions d'écriture libres du Google Sheet historique, reconnues pour être affichées
// proprement (V3.4) au lieu de rester du texte brut dans « Notes complémentaires » :
//
//   Ft. Helldwin, Sky, Mati et Clem         -> participants (chips dans la modale, stats)
//   ARC Raiders ft. Helldwin, Mati et Rokka -> participants (la ligne reste dans les notes)
//   100 685 € récoltés                      -> montant récolté (Meet Up caritatif)
//   au profit de Association Petits Princes -> bénéficiaire
//   Remplacé par du PEAK ft. Helldwin...    -> ce qui a remplacé la séance prévue
//
// Fonctions pures, partagées par le site et l'API.

const FT_RE = /(^|\s)ft\s*[.:]?\s+(.+)$/i;
// Lookahead Unicode plutôt que  :  échoue après un « é » final (« 50 € récolté »).
const RAISED_RE = /^(\d[\d\s.,]*)\s*€\s*(?:de\s+)?(?:r[ée]colt|collect)[ée]e?s?(?!\p{L})/iu;
const BENEFICIARY_RE = /^au\s+profit\s+(?:de\s+l['’]|d['’]|de\s+)?\s*(.+?)\s*\.?$/i;
// Pas de \b après « é » : en JS (sans drapeau u), « é » n'est pas un caractère de mot.
const REPLACED_RE = /(?:^|[^\p{L}])remplac[ée]e?s?(?![\p{L}])\s*(?:par|avec)?\s*(.*)$/iu;

/** "Helldwin, Sky, Mati, et Clem" -> ["Helldwin", "Sky", "Mati", "Clem"] */
export function parseNames(text, info = {}) {
    const out = [];
    info.extra = false;
    const seen = new Set();
    for (const raw of String(text || '').split(/\s*(?:,|;|&|\+|\bet\b)\s*/i)) {
        let chunk = raw.replace(/[()[\]!?.…]+$/g, '').trim();
        if (!chunk) continue;
        const words = chunk.split(/\s+/);
        // "Mati ont bark bork sur Phogs" : le nom, puis du texte libre -> on s'arrête là.
        const stop = words.length > 2;
        chunk = stop ? words[0] : chunk;
        if (/^[\p{L}\d][\p{L}\d _'’-]{0,29}$/u.test(chunk)) {
            const key = chunk.toLowerCase();
            if (!seen.has(key)) { seen.add(key); out.push(chunk); }
        }
        if (stop) { info.extra = true; break; }
    }
    return out;
}

/**
 * Ligne « ... ft. A, B et C » ?
 * @returns {{names: string[], prefix: string, extra: boolean}|null} prefix = texte avant « ft. » ;
 * extra = du texte libre suit la liste (« Ft. A et B ont joué à X »). La ligne ne contient QUE
 * des participants si !prefix && !extra.
 */
export function parseFtLine(line) {
    const m = FT_RE.exec(String(line || '').trim());
    if (!m) return null;
    const info = {};
    const names = parseNames(m[2], info);
    if (names.length === 0) return null;
    const prefix = String(line).trim().slice(0, m.index).trim();
    return { names, prefix, extra: info.extra };
}

/** "100 685 € récoltés" -> 100685 ; null sinon. */
export function parseRaisedLine(line) {
    const m = RAISED_RE.exec(String(line || '').trim());
    if (!m) return null;
    // Espaces (dont insécables, couverts par \s) et séparateurs de milliers ignorés ; une
    // virgule/un point suivi d'1 ou 2 chiffres en fin de nombre = centimes (« 1.250,50 »).
    const digits = m[1].replace(/\s/g, '').replace(/[.,]$/, '');
    const dec = digits.match(/[.,](\d{1,2})$/);
    const int = (dec ? digits.slice(0, -dec[0].length) : digits).replace(/[.,]/g, '');
    const n = Number(dec ? `${int}.${dec[1]}` : int);
    return Number.isFinite(n) && n > 0 ? n : null;
}

/** "au profit de Association Petits Princes" -> "Association Petits Princes" ; null sinon. */
export function parseBeneficiaryLine(line) {
    const m = BENEFICIARY_RE.exec(String(line || '').trim());
    return m && m[1] ? m[1].trim() : null;
}

/**
 * Ce qui a remplacé une séance (« Remplacé par du Kaamelott » -> « Kaamelott »).
 * @returns {string|null} null si aucune ligne « remplacé » ; "" si rien de précisé.
 */
export function parseReplacement(text) {
    for (const line of String(text || '').split('\n')) {
        const m = REPLACED_RE.exec(line.trim());
        if (!m) continue;
        let what = m[1].replace(FT_RE, '').trim();
        if (/^(?:car|faute|parce)\b/i.test(what)) return ''; // un motif, pas un remplaçant
        what = what.replace(/^(?:du|de la|de l['’]|des|un|une|le|la|les|l['’])\s*/i, '').replace(/[.!]+$/, '').trim();
        return what ? what.charAt(0).toUpperCase() + what.slice(1) : '';
    }
    return null;
}

/** "100685" -> "100 685 €" */
export function formatEuros(n) {
    return `${Math.round(Number(n) || 0).toLocaleString('fr-FR').replace(/ | /g, ' ')} €`;
}
