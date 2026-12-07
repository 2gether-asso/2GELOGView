-- Les lignes importées du Google Sheet gardaient le format d'export "09/12/2026 22:00:00" et
-- "2:00:00" : l'éditeur du site ne savait pas les lire (dates affichées vides, effacées à
-- l'enregistrement ; durée refusée). On les ramène au format "JJ/MM/AAAA HH:MM" / "HH:MM".
-- Les secondes du tableur valent toujours 0. updated_at n'est pas touché (pas de faux conflit).
UPDATE event_rows
SET start_raw = regexp_replace(start_raw, '^(\d{2}/\d{2}/\d{4} \d{1,2}:\d{2}):\d{2}(\.\d+)?$', '\1')
WHERE start_raw ~ '^\d{2}/\d{2}/\d{4} \d{1,2}:\d{2}:\d{2}(\.\d+)?$';

UPDATE event_rows
SET end_raw = regexp_replace(end_raw, '^(\d{2}/\d{2}/\d{4} \d{1,2}:\d{2}):\d{2}(\.\d+)?$', '\1')
WHERE end_raw ~ '^\d{2}/\d{2}/\d{4} \d{1,2}:\d{2}:\d{2}(\.\d+)?$';

UPDATE event_rows
SET duration_raw = lpad(split_part(duration_raw, ':', 1), 2, '0') || ':' || split_part(duration_raw, ':', 2)
WHERE duration_raw ~ '^\d{1,3}:\d{2}:\d{2}(\.\d+)?$';

-- Colonnes sans nom du tableur (légende des couleurs) recopiées par erreur dans `extra`.
UPDATE event_rows
SET extra = (SELECT COALESCE(jsonb_object_agg(k, v), '{}'::jsonb) FROM jsonb_each(extra) AS e(k, v) WHERE k !~* '^(_\d+|Column \d+)$')
WHERE EXISTS (SELECT 1 FROM jsonb_object_keys(extra) AS k WHERE k ~* '^(_\d+|Column \d+)$');
