-- V3.3 : outils de la prog (éditeur avancé, validation, corbeille, posts Discord, assets...).

-- Événements : brouillon / publication programmée, corbeille, responsable, checklist.
ALTER TABLE event_rows
    ADD COLUMN status       text NOT NULL DEFAULT 'published' CHECK (status IN ('published', 'draft')),
    ADD COLUMN publish_at   timestamptz,
    ADD COLUMN deleted_at   timestamptz,
    ADD COLUMN deleted_by   text,
    ADD COLUMN owner_id     text,
    ADD COLUMN checklist    jsonb NOT NULL DEFAULT '[]'::jsonb;
CREATE INDEX event_rows_deleted_idx ON event_rows (deleted_at);

-- Permissions fines d'un rédacteur : {"types": ["Soirée Film", ...] | absent, "ownOnly": bool}.
ALTER TABLE users ADD COLUMN permissions jsonb NOT NULL DEFAULT '{}'::jsonb;

-- Validation des modifications des rédacteurs par un admin (si activée dans les réglages).
CREATE TABLE pending_changes (
    id           serial PRIMARY KEY,
    row_id       integer,
    action       text NOT NULL CHECK (action IN ('create', 'update', 'delete')),
    payload      jsonb,
    announce     boolean NOT NULL DEFAULT true,
    status       text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
    created_by   text NOT NULL,
    created_at   timestamptz NOT NULL DEFAULT now(),
    reviewed_by  text,
    reviewed_at  timestamptz,
    note         text
);
CREATE INDEX pending_changes_status_idx ON pending_changes (status, id);

-- Images envoyées depuis le site : fonds du Prog Builder, logos partenaires, visuels d'événements.
CREATE TABLE assets (
    id          serial PRIMARY KEY,
    kind        text NOT NULL CHECK (kind IN ('background', 'logo', 'image')),
    name        text NOT NULL,
    mime        text NOT NULL,
    data        bytea NOT NULL,
    created_by  text,
    created_at  timestamptz NOT NULL DEFAULT now()
);

-- Posts du programme sur Discord (historique, programmation, mise à jour automatique).
CREATE TABLE prog_posts (
    id           serial PRIMARY KEY,
    target       text NOT NULL,
    status       text NOT NULL CHECK (status IN ('scheduled', 'posted', 'failed', 'deleted')),
    spec         jsonb NOT NULL,
    content      text NOT NULL DEFAULT '',
    message_id   text,
    image        bytea,
    image_hash   text,
    auto_update  boolean NOT NULL DEFAULT false,
    range_end    date,
    scheduled_at timestamptz,
    posted_at    timestamptz,
    updated_at   timestamptz,
    error        text,
    created_by   text,
    created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX prog_posts_status_idx ON prog_posts (status, scheduled_at);

-- Synchronisation avec les "Événements" natifs du serveur Discord (clé = ligne + date d'origine).
CREATE TABLE discord_scheduled_events (
    key           text PRIMARY KEY,
    event_id      text NOT NULL,
    payload_hash  text NOT NULL,
    starts_at     timestamptz NOT NULL,
    updated_at    timestamptz NOT NULL DEFAULT now()
);
