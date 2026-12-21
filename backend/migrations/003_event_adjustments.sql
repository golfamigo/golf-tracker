-- 003_event_adjustments.sql
-- 第 4 步衛星地圖點位調整與隱藏紀錄表（Append-Only，禁止 UPDATE / DELETE / TRUNCATE）
-- 依據：shared/web_api_contract.json v1.2、AGENTS.md 紅線 1
-- 不得修改 001_raw_events.sql、002_tag_bindings.sql 或 raw_events／tag_bindings 資料表。

BEGIN;

CREATE TABLE IF NOT EXISTS event_adjustments (
    id BIGSERIAL PRIMARY KEY,
    event_id BIGINT NOT NULL REFERENCES raw_events(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
    action TEXT NOT NULL,
    lat DOUBLE PRECISION NULL,
    lon DOUBLE PRECISION NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT event_adjustments_action_valid CHECK (action IN ('move', 'reset', 'hide', 'show')),
    CONSTRAINT event_adjustments_move_coords CHECK (
        action <> 'move' OR (
            lat IS NOT NULL
            AND lon IS NOT NULL
            AND lat <> 'NaN'::double precision
            AND lon <> 'NaN'::double precision
            AND lat >= -90 AND lat <= 90
            AND lon >= -180 AND lon <= 180
        )
    ),
    CONSTRAINT event_adjustments_non_move_null_coords CHECK (
        action = 'move' OR (lat IS NULL AND lon IS NULL)
    )
);

CREATE INDEX IF NOT EXISTS idx_event_adjustments_event_id_id
    ON event_adjustments (event_id, id DESC);

CREATE INDEX IF NOT EXISTS idx_event_adjustments_event_action_id
    ON event_adjustments (event_id, action, id DESC);

CREATE OR REPLACE FUNCTION prevent_event_adjustments_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    RAISE EXCEPTION 'event_adjustments is append-only: % is forbidden', TG_OP
        USING ERRCODE = '42501';
END;
$$;

DROP TRIGGER IF EXISTS trg_event_adjustments_no_update ON event_adjustments;
CREATE TRIGGER trg_event_adjustments_no_update
    BEFORE UPDATE ON event_adjustments
    FOR EACH ROW
    EXECUTE FUNCTION prevent_event_adjustments_mutation();

DROP TRIGGER IF EXISTS trg_event_adjustments_no_delete ON event_adjustments;
CREATE TRIGGER trg_event_adjustments_no_delete
    BEFORE DELETE ON event_adjustments
    FOR EACH ROW
    EXECUTE FUNCTION prevent_event_adjustments_mutation();

DROP TRIGGER IF EXISTS trg_event_adjustments_no_truncate ON event_adjustments;
CREATE TRIGGER trg_event_adjustments_no_truncate
    BEFORE TRUNCATE ON event_adjustments
    FOR EACH STATEMENT
    EXECUTE FUNCTION prevent_event_adjustments_mutation();

REVOKE ALL ON TABLE event_adjustments FROM PUBLIC;
REVOKE ALL ON SEQUENCE event_adjustments_id_seq FROM PUBLIC;

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'golf_app') THEN
        EXECUTE 'REVOKE ALL ON TABLE event_adjustments FROM golf_app';
        EXECUTE 'GRANT SELECT, INSERT ON TABLE event_adjustments TO golf_app';
        EXECUTE 'REVOKE ALL ON SEQUENCE event_adjustments_id_seq FROM golf_app';
        EXECUTE 'GRANT USAGE, SELECT ON SEQUENCE event_adjustments_id_seq TO golf_app';
    END IF;
END;
$$;

COMMIT;
