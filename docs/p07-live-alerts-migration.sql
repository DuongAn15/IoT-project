-- P07: Live, WebSocket, Availability, and Alert Delivery tables & RPCs.
-- Apply in the Supabase SQL editor before deploying the P07 backend.

CREATE TABLE IF NOT EXISTS public.station_availability (
  device_id text PRIMARY KEY REFERENCES public.devices(device_id) ON DELETE RESTRICT,
  deployment_id text,
  boot_id text,
  boot_counter bigint,
  status_seq integer NOT NULL DEFAULT 0,
  status text NOT NULL DEFAULT 'offline' CHECK (status IN ('online', 'offline')),
  sensor_ok boolean NOT NULL DEFAULT true,
  dht_fault boolean NOT NULL DEFAULT false,
  last_seen_at timestamptz,
  online_status_observed_at timestamptz,
  latest_observed_at timestamptz,
  latest_telemetry jsonb,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.live_leases (
  device_id text NOT NULL REFERENCES public.devices(device_id) ON DELETE RESTRICT,
  viewer_id text NOT NULL,
  expires_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (device_id, viewer_id)
);
CREATE INDEX IF NOT EXISTS live_leases_expires_idx ON public.live_leases(expires_at);
CREATE SEQUENCE IF NOT EXISTS public.live_lease_version_seq AS bigint;
ALTER TABLE public.station_availability ADD COLUMN IF NOT EXISTS boot_counter bigint;
ALTER TABLE public.station_availability ADD COLUMN IF NOT EXISTS online_status_observed_at timestamptz;

CREATE TABLE IF NOT EXISTS public.alert_deliveries (
  device_id text NOT NULL REFERENCES public.devices(device_id) ON DELETE RESTRICT,
  alert_type text NOT NULL,
  is_active boolean NOT NULL DEFAULT false,
  last_event_id text,
  claim_token text,
  last_sent_at timestamptz,
  cooldown_until timestamptz,
  PRIMARY KEY (device_id, alert_type)
);

ALTER TABLE public.alert_deliveries ADD COLUMN IF NOT EXISTS claim_token text;

ALTER TABLE public.station_availability ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.live_leases ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.alert_deliveries ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.station_availability, public.live_leases, public.alert_deliveries
  FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.station_availability, public.live_leases, public.alert_deliveries
  TO service_role;

DROP FUNCTION IF EXISTS public.upsert_station_availability(text,text,text,integer,text,boolean,boolean,timestamptz);
CREATE OR REPLACE FUNCTION public.upsert_station_availability(
  p_device text,
  p_deployment text,
  p_boot_id text,
  p_status_seq integer,
  p_status text,
  p_sensor_ok boolean DEFAULT NULL,
  p_dht_fault boolean DEFAULT NULL,
  p_observed_at timestamptz DEFAULT NULL,
  p_boot_counter bigint DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE existing_row public.station_availability%ROWTYPE;
DECLARE result_row public.station_availability%ROWTYPE;
DECLARE effective_observed_at timestamptz;
BEGIN
  IF p_device IS NULL OR p_device = '' OR p_status NOT IN ('online', 'offline') THEN
    RAISE EXCEPTION 'invalid_availability' USING ERRCODE = '22023';
  END IF;

  effective_observed_at := coalesce(p_observed_at, now());

  -- Serialize the first insert as well as updates for this device; FOR UPDATE cannot lock a missing row.
  PERFORM pg_advisory_xact_lock(hashtextextended(p_device, 0));
  SELECT * INTO existing_row FROM public.station_availability WHERE device_id = p_device FOR UPDATE;
  IF FOUND THEN
    IF existing_row.deployment_id IS NOT NULL AND p_deployment IS DISTINCT FROM existing_row.deployment_id THEN
      RETURN jsonb_build_object('applied', false, 'reason', 'deployment_mismatch');
    END IF;
    IF p_boot_counter IS NOT NULL AND p_boot_counter > 0 AND existing_row.boot_counter IS NOT NULL
       AND existing_row.boot_counter > 0 AND p_boot_counter < existing_row.boot_counter THEN
      RETURN jsonb_build_object('applied', false, 'reason', 'stale_boot_counter');
    END IF;
    IF p_status_seq IS NOT NULL AND existing_row.boot_id IS NOT NULL AND p_boot_id IS NOT NULL
       AND existing_row.boot_id = p_boot_id AND p_status_seq < existing_row.status_seq THEN
      RETURN jsonb_build_object('applied', false, 'reason', 'stale_status_seq');
    END IF;
    IF existing_row.boot_id IS NOT NULL AND p_boot_id IS NOT NULL AND existing_row.boot_id <> p_boot_id
       AND NOT (p_boot_counter IS NOT NULL AND p_boot_counter > 0 AND existing_row.boot_counter IS NOT NULL
         AND existing_row.boot_counter > 0 AND p_boot_counter > existing_row.boot_counter) THEN
      IF p_observed_at IS NULL AND existing_row.status = 'online' THEN
        RETURN jsonb_build_object('applied', false, 'reason', 'stale_boot_untrusted_time');
      END IF;
      IF p_observed_at IS NOT NULL AND existing_row.last_seen_at IS NOT NULL AND p_observed_at < existing_row.last_seen_at THEN
        RETURN jsonb_build_object('applied', false, 'reason', 'stale_boot_status');
      END IF;
      IF p_observed_at IS NOT NULL AND existing_row.last_seen_at IS NOT NULL
         AND p_observed_at = existing_row.last_seen_at AND p_status = existing_row.status THEN
        RETURN jsonb_build_object('applied', false, 'reason', 'ambiguous_boot_status');
      END IF;
    END IF;
  END IF;

  INSERT INTO public.station_availability (
    device_id, deployment_id, boot_id, boot_counter, status_seq, status, sensor_ok, dht_fault,
    last_seen_at, online_status_observed_at, updated_at
  )
  VALUES (
    p_device, p_deployment, p_boot_id, nullif(p_boot_counter, 0),
    greatest(
      coalesce(
        p_status_seq,
        CASE WHEN existing_row.boot_id IS NOT DISTINCT FROM p_boot_id THEN coalesce(existing_row.status_seq, 0) ELSE 0 END
      ),
      0
    ),
    p_status,
    coalesce(p_sensor_ok, true), coalesce(p_dht_fault, false), effective_observed_at,
    CASE WHEN p_status = 'online' THEN p_observed_at ELSE NULL END, now()
  )
  ON CONFLICT (device_id) DO UPDATE SET
    deployment_id = coalesce(EXCLUDED.deployment_id, public.station_availability.deployment_id),
    boot_id = coalesce(EXCLUDED.boot_id, public.station_availability.boot_id),
    boot_counter = coalesce(EXCLUDED.boot_counter, public.station_availability.boot_counter),
    status_seq = CASE
      WHEN public.station_availability.boot_id IS DISTINCT FROM EXCLUDED.boot_id
        THEN EXCLUDED.status_seq
      ELSE greatest(public.station_availability.status_seq, EXCLUDED.status_seq)
    END,
    status = EXCLUDED.status,
    sensor_ok = coalesce(p_sensor_ok, public.station_availability.sensor_ok),
    dht_fault = coalesce(p_dht_fault, public.station_availability.dht_fault),
    last_seen_at = greatest(coalesce(public.station_availability.last_seen_at, EXCLUDED.last_seen_at), EXCLUDED.last_seen_at),
    online_status_observed_at = CASE
      WHEN public.station_availability.boot_id IS DISTINCT FROM EXCLUDED.boot_id
        THEN EXCLUDED.online_status_observed_at
      WHEN p_status = 'online' AND p_observed_at IS NOT NULL
        THEN greatest(coalesce(public.station_availability.online_status_observed_at, p_observed_at), p_observed_at)
      ELSE public.station_availability.online_status_observed_at
    END,
    updated_at = now()
  RETURNING * INTO result_row;

  RETURN jsonb_build_object('applied', true, 'availability', to_jsonb(result_row));
END $$;

DROP FUNCTION IF EXISTS public.acquire_live_lease(text,text,integer);
CREATE OR REPLACE FUNCTION public.acquire_live_lease(
  p_device text,
  p_viewer text,
  p_ttl_sec integer DEFAULT 45
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE active_count integer;
DECLARE lease_version bigint;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(p_device, 0));
  lease_version := nextval('public.live_lease_version_seq');
  DELETE FROM public.live_leases WHERE device_id = p_device AND expires_at <= now();
  INSERT INTO public.live_leases (device_id, viewer_id, expires_at, updated_at)
  VALUES (p_device, p_viewer, now() + make_interval(secs => greatest(p_ttl_sec, 5)), now())
  ON CONFLICT (device_id, viewer_id) DO UPDATE SET
    expires_at = EXCLUDED.expires_at,
    updated_at = now();
  SELECT count(*)::integer INTO active_count FROM public.live_leases WHERE device_id = p_device AND expires_at > now();
  RETURN jsonb_build_object('active_count', active_count, 'lease_version', lease_version);
END $$;

DROP FUNCTION IF EXISTS public.release_live_lease(text,text);
CREATE OR REPLACE FUNCTION public.release_live_lease(
  p_device text,
  p_viewer text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE active_count integer;
DECLARE lease_version bigint;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(p_device, 0));
  lease_version := nextval('public.live_lease_version_seq');
  DELETE FROM public.live_leases WHERE device_id = p_device AND (viewer_id = p_viewer OR expires_at <= now());
  SELECT count(*)::integer INTO active_count FROM public.live_leases WHERE device_id = p_device AND expires_at > now();
  RETURN jsonb_build_object('active_count', active_count, 'lease_version', lease_version);
END $$;

DROP FUNCTION IF EXISTS public.count_active_live_leases(text);
CREATE OR REPLACE FUNCTION public.count_active_live_leases(
  p_device text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE active_count integer;
DECLARE lease_version bigint;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(p_device, 0));
  lease_version := nextval('public.live_lease_version_seq');
  DELETE FROM public.live_leases WHERE device_id = p_device AND expires_at <= now();
  SELECT count(*)::integer INTO active_count FROM public.live_leases WHERE device_id = p_device AND expires_at > now();
  RETURN jsonb_build_object('active_count', active_count, 'lease_version', lease_version);
END $$;

DROP FUNCTION IF EXISTS public.claim_alert_delivery(text,text,boolean,integer,text);
CREATE OR REPLACE FUNCTION public.claim_alert_delivery(
  p_device text,
  p_alert_type text,
  p_active boolean,
  p_cooldown_sec integer DEFAULT 300,
  p_event_id text DEFAULT NULL,
  p_claim_token text DEFAULT NULL
) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE existing_row public.alert_deliveries%ROWTYPE;
DECLARE claimed_row integer;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(p_device || ':' || p_alert_type, 1));

  IF NOT p_active THEN
    UPDATE public.alert_deliveries SET is_active = false
      WHERE device_id = p_device AND alert_type = p_alert_type AND is_active = true;
    RETURN false;
  END IF;

  SELECT * INTO existing_row FROM public.alert_deliveries
    WHERE device_id = p_device AND alert_type = p_alert_type FOR UPDATE;

  IF FOUND THEN
    IF p_event_id IS NOT NULL AND existing_row.last_event_id = p_event_id THEN
      RETURN false;
    END IF;
    IF existing_row.is_active AND existing_row.cooldown_until IS NOT NULL AND existing_row.cooldown_until > now() THEN
      RETURN false;
    END IF;
  END IF;

  INSERT INTO public.alert_deliveries (device_id, alert_type, is_active, last_event_id, claim_token, last_sent_at, cooldown_until)
  VALUES (
    p_device, p_alert_type, true, p_event_id, p_claim_token, now(),
    now() + make_interval(secs => greatest(p_cooldown_sec, 10))
  )
  ON CONFLICT (device_id, alert_type) DO UPDATE SET
    is_active = true,
    last_event_id = coalesce(EXCLUDED.last_event_id, public.alert_deliveries.last_event_id),
    claim_token = EXCLUDED.claim_token,
    last_sent_at = EXCLUDED.last_sent_at,
    cooldown_until = EXCLUDED.cooldown_until
  WHERE (p_event_id IS NULL OR public.alert_deliveries.last_event_id IS DISTINCT FROM p_event_id)
    AND (
      NOT public.alert_deliveries.is_active
      OR public.alert_deliveries.cooldown_until IS NULL
      OR public.alert_deliveries.cooldown_until <= now()
    )
  RETURNING 1 INTO claimed_row;

  RETURN FOUND;
END $$;

DROP FUNCTION IF EXISTS public.release_alert_delivery(text,text);
CREATE OR REPLACE FUNCTION public.release_alert_delivery(
  p_device text,
  p_alert_type text,
  p_claim_token text
) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(p_device || ':' || p_alert_type, 1));
  UPDATE public.alert_deliveries
    SET is_active = false, cooldown_until = NULL, last_event_id = NULL
    WHERE device_id = p_device AND alert_type = p_alert_type AND claim_token = p_claim_token;
END $$;

REVOKE ALL ON FUNCTION
  public.upsert_station_availability(text,text,text,integer,text,boolean,boolean,timestamptz,bigint),
  public.acquire_live_lease(text,text,integer),
  public.release_live_lease(text,text),
  public.count_active_live_leases(text),
  public.claim_alert_delivery(text,text,boolean,integer,text,text),
  public.release_alert_delivery(text,text,text)
  FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION
  public.upsert_station_availability(text,text,text,integer,text,boolean,boolean,timestamptz,bigint),
  public.acquire_live_lease(text,text,integer),
  public.release_live_lease(text,text),
  public.count_active_live_leases(text),
  public.claim_alert_delivery(text,text,boolean,integer,text,text),
  public.release_alert_delivery(text,text,text)
  TO service_role;

NOTIFY pgrst, 'reload schema';
