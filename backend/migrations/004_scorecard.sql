-- 004_scorecard.sql
-- 第 5 步自動分洞與成績卡只追加資料表（Append-Only，禁止 UPDATE / DELETE / TRUNCATE）
-- 依據：docs/CR-STEP5-CONTRACTS.md、shared/web_api_contract.json v1.3、shared/course_schema.json v1.0、AGENTS.md 紅線 1
-- 不得修改 001_raw_events.sql、002_tag_bindings.sql、003_event_adjustments.sql 或既有資料表。

BEGIN;

-- 1. course_revisions：球場幾何與標準桿版本紀錄（CLI 匯入只追加，同 course_id 最新 id 為現行版）
CREATE TABLE IF NOT EXISTS course_revisions (
    id BIGSERIAL PRIMARY KEY,
    course_id TEXT NOT NULL,
    name TEXT NOT NULL,
    hole_count SMALLINT NOT NULL,
    source TEXT NOT NULL,
    attribution TEXT NOT NULL,
    confidence TEXT NOT NULL,
    course_json JSONB NOT NULL,
    is_active BOOLEAN NOT NULL DEFAULT true,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT course_revisions_course_id_format CHECK (course_id ~ '^[a-z0-9][a-z0-9_-]{0,63}$'),
    CONSTRAINT course_revisions_name_len CHECK (length(btrim(name)) BETWEEN 1 AND 80),
    CONSTRAINT course_revisions_hole_count_valid CHECK (hole_count IN (9, 18)),
    CONSTRAINT course_revisions_source_len CHECK (length(btrim(source)) BETWEEN 1 AND 200),
    CONSTRAINT course_revisions_attribution_len CHECK (length(btrim(attribution)) BETWEEN 1 AND 200),
    CONSTRAINT course_revisions_confidence_valid CHECK (confidence IN ('high', 'medium', 'low')),
    CONSTRAINT course_revisions_json_object CHECK (jsonb_typeof(course_json) = 'object')
);

CREATE INDEX IF NOT EXISTS idx_course_revisions_course_id_id
    ON course_revisions (course_id, id DESC);

CREATE OR REPLACE FUNCTION prevent_course_revisions_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    RAISE EXCEPTION 'course_revisions is append-only: % is forbidden', TG_OP
        USING ERRCODE = '42501';
END;
$$;

DROP TRIGGER IF EXISTS trg_course_revisions_no_update ON course_revisions;
CREATE TRIGGER trg_course_revisions_no_update
    BEFORE UPDATE ON course_revisions
    FOR EACH ROW
    EXECUTE FUNCTION prevent_course_revisions_mutation();

DROP TRIGGER IF EXISTS trg_course_revisions_no_delete ON course_revisions;
CREATE TRIGGER trg_course_revisions_no_delete
    BEFORE DELETE ON course_revisions
    FOR EACH ROW
    EXECUTE FUNCTION prevent_course_revisions_mutation();

DROP TRIGGER IF EXISTS trg_course_revisions_no_truncate ON course_revisions;
CREATE TRIGGER trg_course_revisions_no_truncate
    BEFORE TRUNCATE ON course_revisions
    FOR EACH STATEMENT
    EXECUTE FUNCTION prevent_course_revisions_mutation();

-- 2. event_hole_overrides：單點人工指定洞號（1..18）、洞外不計（0）或還原自動分洞（reset）
CREATE TABLE IF NOT EXISTS event_hole_overrides (
    id BIGSERIAL PRIMARY KEY,
    event_id BIGINT NOT NULL REFERENCES raw_events(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
    action TEXT NOT NULL,
    hole_number SMALLINT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT event_hole_overrides_action_valid CHECK (action IN ('set', 'reset')),
    CONSTRAINT event_hole_overrides_value_valid CHECK (
        (action = 'set' AND hole_number BETWEEN 0 AND 18)
        OR (action = 'reset' AND hole_number IS NULL)
    )
);

CREATE INDEX IF NOT EXISTS idx_event_hole_overrides_event_id_id
    ON event_hole_overrides (event_id, id DESC);

CREATE OR REPLACE FUNCTION prevent_event_hole_overrides_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    RAISE EXCEPTION 'event_hole_overrides is append-only: % is forbidden', TG_OP
        USING ERRCODE = '42501';
END;
$$;

DROP TRIGGER IF EXISTS trg_event_hole_overrides_no_update ON event_hole_overrides;
CREATE TRIGGER trg_event_hole_overrides_no_update
    BEFORE UPDATE ON event_hole_overrides
    FOR EACH ROW
    EXECUTE FUNCTION prevent_event_hole_overrides_mutation();

DROP TRIGGER IF EXISTS trg_event_hole_overrides_no_delete ON event_hole_overrides;
CREATE TRIGGER trg_event_hole_overrides_no_delete
    BEFORE DELETE ON event_hole_overrides
    FOR EACH ROW
    EXECUTE FUNCTION prevent_event_hole_overrides_mutation();

DROP TRIGGER IF EXISTS trg_event_hole_overrides_no_truncate ON event_hole_overrides;
CREATE TRIGGER trg_event_hole_overrides_no_truncate
    BEFORE TRUNCATE ON event_hole_overrides
    FOR EACH STATEMENT
    EXECUTE FUNCTION prevent_event_hole_overrides_mutation();

-- 3. hole_stroke_adjustments：單洞手動加減桿目標值（set / reset），錨定至不可變事件 ID
CREATE TABLE IF NOT EXISTS hole_stroke_adjustments (
    id BIGSERIAL PRIMARY KEY,
    anchor_event_id BIGINT NOT NULL REFERENCES raw_events(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
    hole_number SMALLINT NOT NULL,
    action TEXT NOT NULL,
    manual_delta SMALLINT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT hole_stroke_adjustments_hole_range CHECK (hole_number BETWEEN 1 AND 18),
    CONSTRAINT hole_stroke_adjustments_action_valid CHECK (action IN ('set', 'reset')),
    CONSTRAINT hole_stroke_adjustments_delta_valid CHECK (
        (action = 'set' AND manual_delta BETWEEN -10 AND 20 AND manual_delta <> 0)
        OR (action = 'reset' AND manual_delta = 0)
    )
);

CREATE INDEX IF NOT EXISTS idx_hole_stroke_adjustments_anchor_hole_id
    ON hole_stroke_adjustments (anchor_event_id, hole_number, id DESC);

CREATE OR REPLACE FUNCTION prevent_hole_stroke_adjustments_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    RAISE EXCEPTION 'hole_stroke_adjustments is append-only: % is forbidden', TG_OP
        USING ERRCODE = '42501';
END;
$$;

DROP TRIGGER IF EXISTS trg_hole_stroke_adjustments_no_update ON hole_stroke_adjustments;
CREATE TRIGGER trg_hole_stroke_adjustments_no_update
    BEFORE UPDATE ON hole_stroke_adjustments
    FOR EACH ROW
    EXECUTE FUNCTION prevent_hole_stroke_adjustments_mutation();

DROP TRIGGER IF EXISTS trg_hole_stroke_adjustments_no_delete ON hole_stroke_adjustments;
CREATE TRIGGER trg_hole_stroke_adjustments_no_delete
    BEFORE DELETE ON hole_stroke_adjustments
    FOR EACH ROW
    EXECUTE FUNCTION prevent_hole_stroke_adjustments_mutation();

DROP TRIGGER IF EXISTS trg_hole_stroke_adjustments_no_truncate ON hole_stroke_adjustments;
CREATE TRIGGER trg_hole_stroke_adjustments_no_truncate
    BEFORE TRUNCATE ON hole_stroke_adjustments
    FOR EACH STATEMENT
    EXECUTE FUNCTION prevent_hole_stroke_adjustments_mutation();

-- 4. suggestion_resolutions：換桿與暫定球建議處理紀錄（accept / reject / reset）
CREATE TABLE IF NOT EXISTS suggestion_resolutions (
    id BIGSERIAL PRIMARY KEY,
    suggestion_type TEXT NOT NULL,
    target_event_id BIGINT NOT NULL REFERENCES raw_events(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
    paired_event_id BIGINT NOT NULL REFERENCES raw_events(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
    action TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT suggestion_resolutions_type_valid CHECK (suggestion_type IN ('club_switch', 'provisional_merge')),
    CONSTRAINT suggestion_resolutions_action_valid CHECK (action IN ('accept', 'reject', 'reset')),
    CONSTRAINT suggestion_resolutions_distinct_events CHECK (target_event_id <> paired_event_id)
);

CREATE INDEX IF NOT EXISTS idx_suggestion_resolutions_key_id
    ON suggestion_resolutions (suggestion_type, target_event_id, paired_event_id, id DESC);

CREATE INDEX IF NOT EXISTS idx_suggestion_resolutions_target_id
    ON suggestion_resolutions (target_event_id, id DESC);

CREATE OR REPLACE FUNCTION prevent_suggestion_resolutions_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    RAISE EXCEPTION 'suggestion_resolutions is append-only: % is forbidden', TG_OP
        USING ERRCODE = '42501';
END;
$$;

DROP TRIGGER IF EXISTS trg_suggestion_resolutions_no_update ON suggestion_resolutions;
CREATE TRIGGER trg_suggestion_resolutions_no_update
    BEFORE UPDATE ON suggestion_resolutions
    FOR EACH ROW
    EXECUTE FUNCTION prevent_suggestion_resolutions_mutation();

DROP TRIGGER IF EXISTS trg_suggestion_resolutions_no_delete ON suggestion_resolutions;
CREATE TRIGGER trg_suggestion_resolutions_no_delete
    BEFORE DELETE ON suggestion_resolutions
    FOR EACH ROW
    EXECUTE FUNCTION prevent_suggestion_resolutions_mutation();

DROP TRIGGER IF EXISTS trg_suggestion_resolutions_no_truncate ON suggestion_resolutions;
CREATE TRIGGER trg_suggestion_resolutions_no_truncate
    BEFORE TRUNCATE ON suggestion_resolutions
    FOR EACH STATEMENT
    EXECUTE FUNCTION prevent_suggestion_resolutions_mutation();

-- 權限隔離：移除 PUBLIC，golf_app 僅授予 SELECT、INSERT 與序列 USAGE、SELECT
REVOKE ALL ON TABLE course_revisions FROM PUBLIC;
REVOKE ALL ON SEQUENCE course_revisions_id_seq FROM PUBLIC;
REVOKE ALL ON TABLE event_hole_overrides FROM PUBLIC;
REVOKE ALL ON SEQUENCE event_hole_overrides_id_seq FROM PUBLIC;
REVOKE ALL ON TABLE hole_stroke_adjustments FROM PUBLIC;
REVOKE ALL ON SEQUENCE hole_stroke_adjustments_id_seq FROM PUBLIC;
REVOKE ALL ON TABLE suggestion_resolutions FROM PUBLIC;
REVOKE ALL ON SEQUENCE suggestion_resolutions_id_seq FROM PUBLIC;

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'golf_app') THEN
        EXECUTE 'REVOKE ALL ON TABLE course_revisions FROM golf_app';
        EXECUTE 'GRANT SELECT, INSERT ON TABLE course_revisions TO golf_app';
        EXECUTE 'REVOKE ALL ON SEQUENCE course_revisions_id_seq FROM golf_app';
        EXECUTE 'GRANT USAGE, SELECT ON SEQUENCE course_revisions_id_seq TO golf_app';

        EXECUTE 'REVOKE ALL ON TABLE event_hole_overrides FROM golf_app';
        EXECUTE 'GRANT SELECT, INSERT ON TABLE event_hole_overrides TO golf_app';
        EXECUTE 'REVOKE ALL ON SEQUENCE event_hole_overrides_id_seq FROM golf_app';
        EXECUTE 'GRANT USAGE, SELECT ON SEQUENCE event_hole_overrides_id_seq TO golf_app';

        EXECUTE 'REVOKE ALL ON TABLE hole_stroke_adjustments FROM golf_app';
        EXECUTE 'GRANT SELECT, INSERT ON TABLE hole_stroke_adjustments TO golf_app';
        EXECUTE 'REVOKE ALL ON SEQUENCE hole_stroke_adjustments_id_seq FROM golf_app';
        EXECUTE 'GRANT USAGE, SELECT ON SEQUENCE hole_stroke_adjustments_id_seq TO golf_app';

        EXECUTE 'REVOKE ALL ON TABLE suggestion_resolutions FROM golf_app';
        EXECUTE 'GRANT SELECT, INSERT ON TABLE suggestion_resolutions TO golf_app';
        EXECUTE 'REVOKE ALL ON SEQUENCE suggestion_resolutions_id_seq FROM golf_app';
        EXECUTE 'GRANT USAGE, SELECT ON SEQUENCE suggestion_resolutions_id_seq TO golf_app';
    END IF;
END;
$$;

COMMIT;
