CREATE SCHEMA IF NOT EXISTS truvue;

CREATE TABLE IF NOT EXISTS truvue.cases (
    id text PRIMARY KEY,
    name text NOT NULL,
    reference text NOT NULL DEFAULT '',
    case_date text NOT NULL DEFAULT '',
    metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
    archive_key text NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT now()
);
