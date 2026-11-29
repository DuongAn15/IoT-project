-- P08: durable ordering and ownership for numeric alerts.
-- Apply after p07-live-alerts-migration.sql and before the P08 backend.
-- The P07 claim_alert_delivery RPC remains available for rollback compatibility.

ALTER TABLE public.alert_deliveries
  ADD COLUMN IF NOT EXISTS active_source text,
  ADD COLUMN IF NOT EXISTS active_observed_at timestamptz,
  ADD COLUMN IF NOT EXISTS last_live_observed_at timestamptz,
  ADD COLUMN IF NOT EXISTS last_v2_end_at timestamptz;

-- Treat legacy active rows as having a recent live sample. A complete v2
-- window after migration may clear them, while replayed windows cannot.
UPDATE public.alert_deliveries
SET last_live_observed_at = now()
WHERE is_active AND last_live_observed_at IS NULL;

CREATE OR REPLACE FUNCTION public.evaluate_numeric_alert(
  p_device text,
  p_alert_type text,
  p_source text,
  p_active boolean,
  p_observed_at timestamptz,
  p_interval_start timestamptz DEFAULT NULL,
  p_cooldown_sec integer DEFAULT 300,
  p_claim_token text DEFAULT NULL
) RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE current_row public.alert_deliveries%ROWTYPE;
BEGIN
  IF p_device IS NULL OR btrim(p_device) = ''
      OR p_alert_type IS NULL OR p_alert_type NOT IN
        ('HIGH_TEMP', 'LOW_TEMP', 'HIGH_HUMIDITY', 'STRONG_WIND', 'HEAVY_RAIN')
      OR p_source IS NULL OR p_source NOT IN ('live', 'v2')
      OR p_active IS NULL OR p_observed_at IS NULL
      OR p_cooldown_sec IS NULL OR p_cooldown_sec < 0 THEN
    RAISE EXCEPTION 'Invalid numeric alert evaluation';
  END IF;
  IF p_source = 'v2' AND
      (p_interval_start IS NULL OR p_interval_start >= p_observed_at) THEN
    RAISE EXCEPTION 'Invalid v2 alert interval';
  END IF;
  IF p_active AND (p_claim_token IS NULL OR p_claim_token = '') THEN
    RAISE EXCEPTION 'Missing alert claim token';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(p_device || ':' || p_alert_type, 1));
  INSERT INTO public.alert_deliveries (device_id, alert_type, is_active)
    VALUES (p_device, p_alert_type, false)
    ON CONFLICT (device_id, alert_type) DO NOTHING;
  SELECT * INTO current_row FROM public.alert_deliveries
    WHERE device_id = p_device AND alert_type = p_alert_type FOR UPDATE;

  IF p_source = 'live' THEN
    IF current_row.last_live_observed_at IS NOT NULL
        AND p_observed_at <= current_row.last_live_observed_at THEN
      RETURN 'ignored_stale';
    END IF;
    -- Live wins at the same instant as a v2 window end.
    IF current_row.last_v2_end_at IS NOT NULL
        AND p_observed_at < current_row.last_v2_end_at THEN
      RETURN 'ignored_stale';
    END IF;
    UPDATE public.alert_deliveries SET last_live_observed_at = p_observed_at
      WHERE device_id = p_device AND alert_type = p_alert_type;
  ELSE
    IF current_row.last_v2_end_at IS NOT NULL
        AND p_observed_at <= current_row.last_v2_end_at THEN
      RETURN 'ignored_stale';
    END IF;
    -- A minute summary cannot override an instantaneous live reading in its window.
    IF current_row.last_live_observed_at IS NOT NULL
        AND p_interval_start <= current_row.last_live_observed_at THEN
      RETURN 'ignored_overlap';
    END IF;
    UPDATE public.alert_deliveries SET last_v2_end_at = p_observed_at
      WHERE device_id = p_device AND alert_type = p_alert_type;
  END IF;

  IF NOT p_active THEN
    IF current_row.is_active THEN
      UPDATE public.alert_deliveries SET
        is_active = false, active_source = NULL, active_observed_at = NULL,
        claim_token = NULL
      WHERE device_id = p_device AND alert_type = p_alert_type;
      RETURN 'cleared';
    END IF;
    RETURN 'updated_no_send';
  END IF;

  IF current_row.is_active AND current_row.cooldown_until > now() THEN
    UPDATE public.alert_deliveries SET
      active_source = p_source, active_observed_at = p_observed_at
    WHERE device_id = p_device AND alert_type = p_alert_type;
    RETURN 'updated_no_send';
  END IF;

  UPDATE public.alert_deliveries SET
    is_active = true, active_source = p_source, active_observed_at = p_observed_at,
    claim_token = p_claim_token, last_sent_at = now(),
    cooldown_until = now() + make_interval(secs => greatest(p_cooldown_sec, 10))
  WHERE device_id = p_device AND alert_type = p_alert_type;
  RETURN 'send';
END $$;

REVOKE ALL ON FUNCTION public.evaluate_numeric_alert(
  text, text, text, boolean, timestamptz, timestamptz, integer, text
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.evaluate_numeric_alert(
  text, text, text, boolean, timestamptz, timestamptz, integer, text
) TO service_role;

NOTIFY pgrst, 'reload schema';
