-- 002_tag_bindings.sql
-- 第 3 步貼紙與球桿綁定表（Append-Only，禁止 UPDATE / DELETE / TRUNCATE）
-- 依據：shared/club_catalog.json、shared/web_api_contract.json v1.1、AGENTS.md 紅線 1
-- 不得修改 001_raw_events.sql 或 raw_events 資料表。

BEGIN;

CREATE TABLE IF NOT EXISTS tag_bindings (
    id BIGSERIAL PRIMARY KEY,
    tag_uid TEXT NOT NULL,
    action TEXT NOT NULL,
    tag_kind TEXT NULL,
    club_code TEXT NULL,
    display_name TEXT NULL,
    club_category TEXT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT tag_bindings_uid_format CHECK (tag_uid ~ '^(?:[0-9A-F]{2})+$'),
    CONSTRAINT tag_bindings_action_valid CHECK (action IN ('bind', 'deactivate', 'unbind')),
    CONSTRAINT tag_bindings_unbind_nulls CHECK (
        action <> 'unbind' OR (
            tag_kind IS NULL
            AND club_code IS NULL
            AND display_name IS NULL
            AND club_category IS NULL
        )
    ),
    CONSTRAINT tag_bindings_bound_fields CHECK (
        action = 'unbind' OR (
            tag_kind IN ('club', 'penalty')
            AND display_name IS NOT NULL
            AND length(btrim(display_name)) BETWEEN 1 AND 20
            AND (
                (tag_kind = 'penalty' AND club_code IS NULL AND club_category IS NULL)
                OR (
                    tag_kind = 'club'
                    AND club_category IN ('wood', 'hybrid', 'iron', 'wedge', 'putter')
                )
            )
        )
    )
);

CREATE INDEX IF NOT EXISTS idx_tag_bindings_uid_id
    ON tag_bindings (tag_uid, id DESC);

CREATE OR REPLACE FUNCTION prevent_tag_bindings_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    RAISE EXCEPTION 'tag_bindings is append-only: % is forbidden', TG_OP
        USING ERRCODE = '42501';
END;
$$;

DROP TRIGGER IF EXISTS trg_tag_bindings_no_update ON tag_bindings;
CREATE TRIGGER trg_tag_bindings_no_update
    BEFORE UPDATE ON tag_bindings
    FOR EACH ROW
    EXECUTE FUNCTION prevent_tag_bindings_mutation();

DROP TRIGGER IF EXISTS trg_tag_bindings_no_delete ON tag_bindings;
CREATE TRIGGER trg_tag_bindings_no_delete
    BEFORE DELETE ON tag_bindings
    FOR EACH ROW
    EXECUTE FUNCTION prevent_tag_bindings_mutation();

DROP TRIGGER IF EXISTS trg_tag_bindings_no_truncate ON tag_bindings;
CREATE TRIGGER trg_tag_bindings_no_truncate
    BEFORE TRUNCATE ON tag_bindings
    FOR EACH STATEMENT
    EXECUTE FUNCTION prevent_tag_bindings_mutation();

REVOKE ALL ON TABLE tag_bindings FROM PUBLIC;
REVOKE ALL ON SEQUENCE tag_bindings_id_seq FROM PUBLIC;

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'golf_app') THEN
        EXECUTE 'REVOKE ALL ON TABLE tag_bindings FROM golf_app';
        EXECUTE 'GRANT SELECT, INSERT ON TABLE tag_bindings TO golf_app';
        EXECUTE 'REVOKE ALL ON SEQUENCE tag_bindings_id_seq FROM golf_app';
        EXECUTE 'GRANT USAGE, SELECT ON SEQUENCE tag_bindings_id_seq TO golf_app';
    END IF;
END;
$$;

COMMIT;
