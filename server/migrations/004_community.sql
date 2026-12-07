-- V3.4 : onglets « S.Ciné Choix AAAA » et « Boîte à idées » du Google Sheet.

-- Ciné-choix : une ligne par mercredi. kind = 'vote' (plusieurs films proposés), 'film' (film
-- retenu/diffusé, les autres cases à « / ») ou 'note' (texte libre : Pas de Diffusion, TRÊVE...).
CREATE TABLE cine_weeks (
    week_date   date PRIMARY KEY,
    kind        text NOT NULL CHECK (kind IN ('vote', 'film', 'note')),
    items       jsonb NOT NULL DEFAULT '[]'::jsonb,
    updated_by  text,
    updated_at  timestamptz NOT NULL DEFAULT now()
);

-- Boîte à idées : propositions de films / jeux / séries, votes des membres.
CREATE TABLE ideas (
    id           serial PRIMARY KEY,
    category     text NOT NULL CHECK (category IN ('film', 'jeu', 'serie')),
    title        text NOT NULL,
    details      text NOT NULL DEFAULT '',
    duration     text NOT NULL DEFAULT '',
    status       text NOT NULL DEFAULT 'open' CHECK (status IN ('pending', 'open', 'done', 'rejected')),
    proposed_by  text,
    created_at   timestamptz NOT NULL DEFAULT now(),
    updated_at   timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX ideas_category_title_idx ON ideas (category, lower(title));

CREATE TABLE idea_votes (
    idea_id     integer NOT NULL REFERENCES ideas (id) ON DELETE CASCADE,
    discord_id  text NOT NULL,
    voted_at    timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (idea_id, discord_id)
);
