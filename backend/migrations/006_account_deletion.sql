-- 006_account_deletion.sql
-- 刪除單一免登入帳號的全部資料（產品負責人 2026-12-28 決定；AGENTS.md 紅線 1 的唯一例外）。
-- 只能經由 purge_account() 整批刪除 'u_' 開頭的匿名帳號；'owner' 的資料無法用此途徑刪除。
-- 其他任何 UPDATE／DELETE／TRUNCATE 仍被拒絕。
-- 須在 005 之後、以資料表擁有者（postgres）執行，可重跑。
-- 注意：重跑 001–004 會還原原本的嚴格觸發器，之後須再跑一次本檔，否則刪除功能會失敗（不會誤刪）。
--
-- 管理者手動刪除：SELECT purge_account('u_<32 位十六進位>');

BEGIN;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'raw_events' AND column_name = 'owner_id'
    ) THEN
        RAISE EXCEPTION '請先套用 005_owner_scope.sql';
    END IF;
END;
$$;

-- 已刪除的帳號：舊 cookie 或延遲送達的請求不得再寫入。只存匿名代號與時間。
CREATE TABLE IF NOT EXISTS purged_accounts (
    owner_id TEXT PRIMARY KEY,
    purged_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
REVOKE ALL ON TABLE purged_accounts FROM PUBLIC;

CREATE INDEX IF NOT EXISTS idx_suggestion_resolutions_paired_id
    ON suggestion_resolutions (paired_event_id);

-- 這一列是否屬於正在整批刪除的匿名帳號。只有資料表擁有者（即 purge_account 內）成立。
CREATE OR REPLACE FUNCTION is_purging_owner(row_owner TEXT, rel OID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
AS $$
    SELECT COALESCE(
        row_owner ~ '^u_[0-9a-f]{32}$'
        AND row_owner = current_setting('app.purge_owner', true)
        AND current_user = (SELECT pg_get_userbyid(relowner) FROM pg_catalog.pg_class WHERE oid = rel),
        false
    );
$$;

CREATE OR REPLACE FUNCTION prevent_raw_events_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    IF TG_OP = 'DELETE' THEN
        IF public.is_purging_owner(OLD.owner_id, TG_RELID) THEN
            RETURN OLD;
        END IF;
    END IF;
    RAISE EXCEPTION 'raw_events is append-only: % is forbidden', TG_OP
        USING ERRCODE = '42501';
END;
$$;

CREATE OR REPLACE FUNCTION prevent_tag_bindings_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    IF TG_OP = 'DELETE' THEN
        IF public.is_purging_owner(OLD.owner_id, TG_RELID) THEN
            RETURN OLD;
        END IF;
    END IF;
    RAISE EXCEPTION 'tag_bindings is append-only: % is forbidden', TG_OP
        USING ERRCODE = '42501';
END;
$$;

CREATE OR REPLACE FUNCTION prevent_event_adjustments_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    IF TG_OP = 'DELETE' THEN
        IF public.is_purging_owner((SELECT owner_id FROM public.raw_events WHERE id = OLD.event_id), TG_RELID) THEN
            RETURN OLD;
        END IF;
    END IF;
    RAISE EXCEPTION 'event_adjustments is append-only: % is forbidden', TG_OP
        USING ERRCODE = '42501';
END;
$$;

CREATE OR REPLACE FUNCTION prevent_event_hole_overrides_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    IF TG_OP = 'DELETE' THEN
        IF public.is_purging_owner((SELECT owner_id FROM public.raw_events WHERE id = OLD.event_id), TG_RELID) THEN
            RETURN OLD;
        END IF;
    END IF;
    RAISE EXCEPTION 'event_hole_overrides is append-only: % is forbidden', TG_OP
        USING ERRCODE = '42501';
END;
$$;

CREATE OR REPLACE FUNCTION prevent_hole_stroke_adjustments_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    IF TG_OP = 'DELETE' THEN
        IF public.is_purging_owner((SELECT owner_id FROM public.raw_events WHERE id = OLD.anchor_event_id), TG_RELID) THEN
            RETURN OLD;
        END IF;
    END IF;
    RAISE EXCEPTION 'hole_stroke_adjustments is append-only: % is forbidden', TG_OP
        USING ERRCODE = '42501';
END;
$$;

CREATE OR REPLACE FUNCTION prevent_suggestion_resolutions_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    IF TG_OP = 'DELETE' THEN
        IF public.is_purging_owner((SELECT owner_id FROM public.raw_events WHERE id = OLD.target_event_id), TG_RELID) THEN
            RETURN OLD;
        END IF;
    END IF;
    RAISE EXCEPTION 'suggestion_resolutions is append-only: % is forbidden', TG_OP
        USING ERRCODE = '42501';
END;
$$;

CREATE OR REPLACE FUNCTION reject_purged_owner()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
    IF EXISTS (SELECT 1 FROM public.purged_accounts p WHERE p.owner_id = NEW.owner_id) THEN
        RAISE EXCEPTION 'account has been deleted' USING ERRCODE = '42501';
    END IF;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_raw_events_not_purged ON raw_events;
CREATE TRIGGER trg_raw_events_not_purged
    BEFORE INSERT ON raw_events
    FOR EACH ROW
    EXECUTE FUNCTION reject_purged_owner();

DROP TRIGGER IF EXISTS trg_tag_bindings_not_purged ON tag_bindings;
CREATE TRIGGER trg_tag_bindings_not_purged
    BEFORE INSERT ON tag_bindings
    FOR EACH ROW
    EXECUTE FUNCTION reject_purged_owner();

CREATE OR REPLACE FUNCTION purge_account(p_owner TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
    n_events BIGINT;
    n_tags BIGINT;
BEGIN
    IF p_owner IS NULL OR p_owner !~ '^u_[0-9a-f]{32}$' THEN
        RAISE EXCEPTION 'only anonymous accounts can be deleted' USING ERRCODE = '22023';
    END IF;
    -- 應用程式連線只能刪自己目前的帳號；資料表擁有者可指定帳號
    IF session_user <> (SELECT pg_get_userbyid(relowner) FROM pg_catalog.pg_class WHERE oid = 'public.raw_events'::regclass)
       AND p_owner IS DISTINCT FROM current_setting('app.owner_id', true) THEN
        RAISE EXCEPTION 'a session may only delete its own account' USING ERRCODE = '42501';
    END IF;

    -- 等進行中的上傳寫完再刪，刪除完成前擋住新的寫入
    LOCK TABLE public.raw_events, public.tag_bindings IN SHARE ROW EXCLUSIVE MODE;
    INSERT INTO public.purged_accounts (owner_id) VALUES (p_owner) ON CONFLICT (owner_id) DO NOTHING;
    PERFORM set_config('app.purge_owner', p_owner, true);

    DELETE FROM public.suggestion_resolutions r USING public.raw_events e
        WHERE e.owner_id = p_owner AND (r.target_event_id = e.id OR r.paired_event_id = e.id);
    DELETE FROM public.hole_stroke_adjustments a USING public.raw_events e
        WHERE e.owner_id = p_owner AND a.anchor_event_id = e.id;
    DELETE FROM public.event_hole_overrides o USING public.raw_events e
        WHERE e.owner_id = p_owner AND o.event_id = e.id;
    DELETE FROM public.event_adjustments j USING public.raw_events e
        WHERE e.owner_id = p_owner AND j.event_id = e.id;
    DELETE FROM public.raw_events WHERE owner_id = p_owner;
    GET DIAGNOSTICS n_events = ROW_COUNT;
    DELETE FROM public.tag_bindings WHERE owner_id = p_owner;
    GET DIAGNOSTICS n_tags = ROW_COUNT;

    PERFORM set_config('app.purge_owner', '', true);
    RETURN jsonb_build_object('events', n_events, 'tags', n_tags);
END;
$$;

-- 帳號是否已刪除：刪除的回應若沒送達，裝置續期時要換新帳號，不能卡在寫不進的舊帳號
CREATE OR REPLACE FUNCTION is_account_deleted(p_owner TEXT)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
    SELECT EXISTS (SELECT 1 FROM public.purged_accounts p WHERE p.owner_id = p_owner);
$$;

REVOKE ALL ON FUNCTION purge_account(TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION is_account_deleted(TEXT) FROM PUBLIC;

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'golf_app') THEN
        EXECUTE 'REVOKE ALL ON TABLE purged_accounts FROM golf_app';
        EXECUTE 'GRANT EXECUTE ON FUNCTION purge_account(TEXT) TO golf_app';
        EXECUTE 'GRANT EXECUTE ON FUNCTION is_account_deleted(TEXT) TO golf_app';
    END IF;
END;
$$;

COMMIT;
