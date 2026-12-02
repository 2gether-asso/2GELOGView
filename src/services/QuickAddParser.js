// Ajout rapide en langage naturel (V3.3, éditeur d'événements) :
//   "ven 21h film Dune 2h30"           -> Soirée Film « Dune », vendredi prochain 21:00, durée 02:30
//   "demain 20h30 jdr La Tour #oneshot" -> JDR « La Tour », demain 20:30, tag #oneshot
//   "12/03 21h série Silo S2 @host:Sky"
// Pur (aucune dépendance au DOM) : partagé avec les tests de l'API.

const WEEKDAYS = {
    lun: 1, lundi: 1, mar: 2, mardi: 2, mer: 3, mercredi: 3, jeu: 4, jeudi: 4,
    ven: 5, vendredi: 5, sam: 6, samedi: 6, dim: 0, dimanche: 0
};

// Mot-clé -> type (CONFIG.THEMES). Le premier mot reconnu l'emporte et n'est pas repris dans le titre.
const TYPE_KEYWORDS = [
    [/^films?$|^cin[ée]$|^cinema$/, 'Soirée Film'],
    [/^s[ée]ries?$/, 'Soirée Série'],
    [/^jeux?$|^gaming$|^jv$/, 'Soirée Jeux'],
    [/^jdr$|^rp$/, 'JDR'],
    [/^minecraft$|^mc$/, 'Soirée Minecraft'],
    [/^sp[ée]ciale?$/, 'Soirée Spéciale'],
    [/^meet(-?up)?$|^irl$/, 'Meet Up'],
    [/^gazette$/, 'Gazette 2026'],
    [/^bravery$/, 'Bravery'],
    [/^hors-?prog$/, 'Hors Prog']
];

const pad = (n) => String(n).padStart(2, '0');
const iso = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const norm = (s) => s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');

/**
 * @param {string} text
 * @param {Date} [now]
 * @returns {{name: string, type: string, date: string|null, time: string|null, duration_raw: string, tags: string}}
 */
export function parseQuickAdd(text, now = new Date()) {
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const tokens = String(text || '').trim().split(/\s+/).filter(Boolean);
    const rest = [];
    const tags = [];
    let date = null;
    let time = null;
    let duration = null;
    let type = '';

    for (let i = 0; i < tokens.length; i++) {
        const raw = tokens[i];
        const t = norm(raw).replace(/[,.;]$/, '');

        if (raw.startsWith('#') || /^@\w+:/.test(raw)) { tags.push(raw); continue; }

        if (!date) {
            if (t === "aujourd'hui" || t === 'auj' || t === 'aujourdhui') { date = today; continue; }
            if (t === 'ce' && norm(tokens[i + 1] || '') === 'soir') { date = today; i++; continue; }
            if (t === 'demain') { date = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1); continue; }
            if (t === 'apres-demain') { date = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 2); continue; }
            if (t in WEEKDAYS) {
                const diff = (WEEKDAYS[t] - today.getDay() + 7) % 7;
                date = new Date(today.getFullYear(), today.getMonth(), today.getDate() + diff);
                continue;
            }
            const dm = /^(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?$/.exec(t);
            if (dm) {
                let year = dm[3] ? Number(dm[3].length === 2 ? `20${dm[3]}` : dm[3]) : today.getFullYear();
                let d = new Date(year, Number(dm[2]) - 1, Number(dm[1]));
                if (!dm[3] && d < today) d = new Date(year + 1, Number(dm[2]) - 1, Number(dm[1]));
                if (!Number.isNaN(d.getTime())) { date = d; continue; }
            }
        }

        const hm = /^(\d{1,2})(?:h|:)(\d{2})?$/.exec(t);
        const mins = /^(\d{1,3})\s?min$/.exec(t);
        if (hm && !time && Number(hm[1]) < 24) {
            time = `${pad(Number(hm[1]))}:${hm[2] || '00'}`;
            continue;
        }
        if ((hm || mins) && time && !duration) {
            const total = mins ? Number(mins[1]) : Number(hm[1]) * 60 + Number(hm[2] || 0);
            duration = `${pad(Math.floor(total / 60))}:${pad(total % 60)}`;
            continue;
        }
        if (t === 'a' && /^\d{1,2}(h|:)/.test(norm(tokens[i + 1] || ''))) continue; // "à 21h"

        if (!type) {
            const match = TYPE_KEYWORDS.find(([re]) => re.test(t));
            if (match) { type = match[1]; continue; }
        }
        rest.push(raw);
    }

    return {
        name: rest.join(' ').trim(),
        type,
        date: date ? iso(date) : null,
        time,
        duration_raw: duration || '',
        tags: tags.join('\n')
    };
}
