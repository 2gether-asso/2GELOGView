-- Schéma initial de l'API 2GELOG.

-- Comptes Discord connus (créés à la première connexion, ou à l'avance par un admin qui
-- attribue un rôle). Rôles : member < editor ("rédacteur de la prog") < admin.
CREATE TABLE users (
    discord_id             text PRIMARY KEY,
    username               text NOT NULL,
    global_name            text,
    avatar                 text,
    role                   text NOT NULL DEFAULT 'member' CHECK (role IN ('member', 'editor', 'admin')),
    reminder_lead_minutes  integer NOT NULL DEFAULT 15 CHECK (reminder_lead_minutes BETWEEN 0 AND 1440),
    created_at             timestamptz NOT NULL DEFAULT now(),
    last_login_at          timestamptz
);

-- Sessions de connexion : on ne stocke que l'empreinte SHA-256 du jeton du cookie.
CREATE TABLE web_sessions (
    token_hash  text PRIMARY KEY,
    discord_id  text NOT NULL REFERENCES users (discord_id) ON DELETE CASCADE,
    expires_at  timestamptz NOT NULL,
    created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX web_sessions_expires_idx ON web_sessions (expires_at);

-- Planning : une ligne = une ligne de l'ancien Google Sheet, mêmes champs et mêmes formats
-- (interprétés à l'identique par src/services/EventGenerator.js, partagé avec le site).
-- `extra` conserve les éventuelles colonnes supplémentaires du tableur importé.
CREATE TABLE event_rows (
    id            serial PRIMARY KEY,
    name          text NOT NULL,
    type          text NOT NULL DEFAULT '',
    start_raw     text NOT NULL DEFAULT '',
    end_raw       text NOT NULL DEFAULT '',
    duration_raw  text NOT NULL DEFAULT '',
    tags          text NOT NULL DEFAULT '',
    notes         text NOT NULL DEFAULT '',
    extra         jsonb NOT NULL DEFAULT '{}'::jsonb,
    position      integer NOT NULL DEFAULT 0,
    created_at    timestamptz NOT NULL DEFAULT now(),
    updated_at    timestamptz NOT NULL DEFAULT now(),
    updated_by    text
);
CREATE INDEX event_rows_position_idx ON event_rows (position, id);

-- Anniversaires : saisis par un admin (discord_id facultatif) ou par le membre lui-même.
CREATE TABLE birthdays (
    id          serial PRIMARY KEY,
    name        text NOT NULL,
    day         integer NOT NULL CHECK (day BETWEEN 1 AND 31),
    month       integer NOT NULL CHECK (month BETWEEN 1 AND 12),
    visible     boolean NOT NULL DEFAULT true,
    discord_id  text UNIQUE REFERENCES users (discord_id) ON DELETE SET NULL,
    updated_at  timestamptz NOT NULL DEFAULT now()
);

-- Sondages : un vote par compte Discord et par sondage (modifiable).
CREATE TABLE polls (
    id          serial PRIMARY KEY,
    question    text NOT NULL,
    status      text NOT NULL DEFAULT 'open' CHECK (status IN ('draft', 'open', 'closed')),
    created_at  timestamptz NOT NULL DEFAULT now(),
    created_by  text
);
CREATE TABLE poll_options (
    id        serial PRIMARY KEY,
    poll_id   integer NOT NULL REFERENCES polls (id) ON DELETE CASCADE,
    label     text NOT NULL,
    position  integer NOT NULL DEFAULT 0,
    UNIQUE (poll_id, label)
);
CREATE TABLE poll_votes (
    poll_id     integer NOT NULL REFERENCES polls (id) ON DELETE CASCADE,
    discord_id  text NOT NULL REFERENCES users (discord_id) ON DELETE CASCADE,
    option_id   integer NOT NULL REFERENCES poll_options (id) ON DELETE CASCADE,
    voted_at    timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (poll_id, discord_id)
);

-- Cache TMDB partagé (remplace Grist).
CREATE TABLE tmdb_cache (
    key         text PRIMARY KEY,
    found       boolean NOT NULL,
    payload     jsonb NOT NULL,
    fetched_at  timestamptz NOT NULL DEFAULT now()
);

-- Rappels : abonnements par TITRE (comme ReminderService côté site) + journal des pings
-- déjà envoyés, pour ne jamais pinger deux fois la même personne pour la même occurrence.
CREATE TABLE reminder_subscriptions (
    discord_id  text NOT NULL REFERENCES users (discord_id) ON DELETE CASCADE,
    title       text NOT NULL,
    created_at  timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (discord_id, title)
);
CREATE TABLE reminder_deliveries (
    discord_id  text NOT NULL,
    event_id    text NOT NULL,
    sent_at     timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (discord_id, event_id)
);

-- Réglages divers (préréglage du Prog Builder, dernier post hebdo...).
CREATE TABLE settings (
    key         text PRIMARY KEY,
    value       jsonb NOT NULL,
    updated_at  timestamptz NOT NULL DEFAULT now()
);

-- Journal des actions d'écriture (qui a fait quoi).
CREATE TABLE audit_log (
    id          bigserial PRIMARY KEY,
    discord_id  text,
    action      text NOT NULL,
    target      text,
    payload     jsonb,
    at          timestamptz NOT NULL DEFAULT now()
);
