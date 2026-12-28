-- 005_owner_scope.sql
-- 免登入使用：各人資料以資料庫列層級安全（RLS）分開。
-- 既有資料一律屬於 'owner'（密碼登入者與硬體上傳）。只新增欄位與政策，不更動任何既有列。
-- 須以資料表擁有者（postgres）執行；應用程式帳號 golf_app 不得是超級使用者或擁有者。

BEGIN;

ALTER TABLE raw_events ADD COLUMN IF NOT EXISTS owner_id TEXT NOT NULL DEFAULT 'owner';
ALTER TABLE raw_events ALTER COLUMN owner_id
    SET DEFAULT COALESCE(NULLIF(current_setting('app.owner_id', true), ''), 'owner');
ALTER TABLE tag_bindings ADD COLUMN IF NOT EXISTS owner_id TEXT NOT NULL DEFAULT 'owner';
ALTER TABLE tag_bindings ALTER COLUMN owner_id
    SET DEFAULT COALESCE(NULLIF(current_setting('app.owner_id', true), ''), 'owner');

CREATE INDEX IF NOT EXISTS idx_raw_events_owner_id ON raw_events (owner_id, id);
CREATE INDEX IF NOT EXISTS idx_tag_bindings_owner_uid ON tag_bindings (owner_id, tag_uid, id DESC);

ALTER TABLE raw_events ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS owner_scope ON raw_events;
CREATE POLICY owner_scope ON raw_events
    USING (owner_id = COALESCE(NULLIF(current_setting('app.owner_id', true), ''), 'owner'))
    WITH CHECK (owner_id = COALESCE(NULLIF(current_setting('app.owner_id', true), ''), 'owner'));

ALTER TABLE tag_bindings ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS owner_scope ON tag_bindings;
CREATE POLICY owner_scope ON tag_bindings
    USING (owner_id = COALESCE(NULLIF(current_setting('app.owner_id', true), ''), 'owner'))
    WITH CHECK (owner_id = COALESCE(NULLIF(current_setting('app.owner_id', true), ''), 'owner'));

-- 以下各表跟著所指的擊球紀錄：看得到該紀錄的人才看得到、寫得進
ALTER TABLE event_adjustments ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS owner_scope ON event_adjustments;
CREATE POLICY owner_scope ON event_adjustments
    USING (EXISTS (SELECT 1 FROM raw_events e WHERE e.id = event_adjustments.event_id));

ALTER TABLE event_hole_overrides ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS owner_scope ON event_hole_overrides;
CREATE POLICY owner_scope ON event_hole_overrides
    USING (EXISTS (SELECT 1 FROM raw_events e WHERE e.id = event_hole_overrides.event_id));

ALTER TABLE hole_stroke_adjustments ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS owner_scope ON hole_stroke_adjustments;
CREATE POLICY owner_scope ON hole_stroke_adjustments
    USING (EXISTS (SELECT 1 FROM raw_events e WHERE e.id = hole_stroke_adjustments.anchor_event_id));

ALTER TABLE suggestion_resolutions ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS owner_scope ON suggestion_resolutions;
CREATE POLICY owner_scope ON suggestion_resolutions
    USING (
        EXISTS (SELECT 1 FROM raw_events e WHERE e.id = suggestion_resolutions.target_event_id)
        AND EXISTS (SELECT 1 FROM raw_events e WHERE e.id = suggestion_resolutions.paired_event_id)
    );

-- 球場圖：匿名帳號只看得到（也只寫得進）OpenStreetMap 的可公開資料；
-- 其他來源的球場圖只有擁有者看得到。條件須與 osm_courses.is_public_course 一致。
ALTER TABLE course_revisions ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS owner_scope ON course_revisions;
CREATE POLICY owner_scope ON course_revisions
    USING (
        COALESCE(NULLIF(current_setting('app.owner_id', true), ''), 'owner') = 'owner'
        OR (course_id LIKE 'osm-%' AND source LIKE 'OpenStreetMap（ODbL）%')
    );

COMMIT;
