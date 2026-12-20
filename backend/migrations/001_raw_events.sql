-- 001_raw_events.sql
-- 第 2 步原始擊球感應事件表（Append-Only，禁止 UPDATE / DELETE / TRUNCATE）
-- 依據：shared/event_schema.json、shared/api_contract.json v1.2、AGENTS.md 紅線 1

BEGIN;

CREATE TABLE IF NOT EXISTS raw_events (
    id BIGSERIAL PRIMARY KEY,
    device_id TEXT NOT NULL,
    boot_id BIGINT NOT NULL,
    seq BIGINT NOT NULL,
    uptime_ms BIGINT NULL,
    utc_time TIMESTAMPTZ NULL,
    tag_uid TEXT NOT NULL,
    lat DOUBLE PRECISION NULL,
    lon DOUBLE PRECISION NULL,
    accuracy_m DOUBLE PRECISION NULL,
    hdop DOUBLE PRECISION NULL,
    sats BIGINT NULL,
    battery_mv BIGINT NULL,
    received_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT raw_events_unique_key UNIQUE (device_id, boot_id, seq),
    CONSTRAINT raw_events_device_id_nonempty CHECK (length(device_id) >= 1),
    CONSTRAINT raw_events_boot_id_range CHECK (boot_id >= 0 AND boot_id <= 9007199254740991),
    CONSTRAINT raw_events_seq_range CHECK (seq >= 0 AND seq <= 9007199254740991),
    CONSTRAINT raw_events_uptime_range CHECK (
        uptime_ms IS NULL OR (uptime_ms >= 0 AND uptime_ms <= 9007199254740991)
    ),
    CONSTRAINT raw_events_time_present CHECK (uptime_ms IS NOT NULL OR utc_time IS NOT NULL),
    CONSTRAINT raw_events_lat_range CHECK (lat IS NULL OR (lat >= -90 AND lat <= 90)),
    CONSTRAINT raw_events_lon_range CHECK (lon IS NULL OR (lon >= -180 AND lon <= 180)),
    CONSTRAINT raw_events_coord_pair CHECK ((lat IS NULL) = (lon IS NULL)),
    CONSTRAINT raw_events_accuracy_range CHECK (accuracy_m IS NULL OR accuracy_m >= 0),
    CONSTRAINT raw_events_accuracy_requires_coord CHECK (lat IS NOT NULL OR accuracy_m IS NULL),
    CONSTRAINT raw_events_hdop_range CHECK (hdop IS NULL OR hdop >= 0),
    CONSTRAINT raw_events_sats_range CHECK (
        sats IS NULL OR (sats >= 0 AND sats <= 9007199254740991)
    ),
    CONSTRAINT raw_events_battery_range CHECK (
        battery_mv IS NULL OR (battery_mv >= 0 AND battery_mv <= 9007199254740991)
    )
);

CREATE OR REPLACE FUNCTION prevent_raw_events_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    RAISE EXCEPTION 'raw_events is append-only: % is forbidden', TG_OP
        USING ERRCODE = '42501';
END;
$$;

DROP TRIGGER IF EXISTS trg_raw_events_no_update ON raw_events;
CREATE TRIGGER trg_raw_events_no_update
    BEFORE UPDATE ON raw_events
    FOR EACH ROW
    EXECUTE FUNCTION prevent_raw_events_mutation();

DROP TRIGGER IF EXISTS trg_raw_events_no_delete ON raw_events;
CREATE TRIGGER trg_raw_events_no_delete
    BEFORE DELETE ON raw_events
    FOR EACH ROW
    EXECUTE FUNCTION prevent_raw_events_mutation();

DROP TRIGGER IF EXISTS trg_raw_events_no_truncate ON raw_events;
CREATE TRIGGER trg_raw_events_no_truncate
    BEFORE TRUNCATE ON raw_events
    FOR EACH STATEMENT
    EXECUTE FUNCTION prevent_raw_events_mutation();

REVOKE ALL ON TABLE raw_events FROM PUBLIC;
REVOKE ALL ON SEQUENCE raw_events_id_seq FROM PUBLIC;

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'golf_app') THEN
        EXECUTE 'REVOKE ALL ON TABLE raw_events FROM golf_app';
        EXECUTE 'GRANT SELECT, INSERT ON TABLE raw_events TO golf_app';
        EXECUTE 'REVOKE ALL ON SEQUENCE raw_events_id_seq FROM golf_app';
        EXECUTE 'GRANT USAGE, SELECT ON SEQUENCE raw_events_id_seq TO golf_app';
    END IF;
END;
$$;

COMMIT;
