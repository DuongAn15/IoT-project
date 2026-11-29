-- Local PostgreSQL regression test. Run after p07-live-alerts-migration.sql
-- and p08-alert-evaluation-migration.sql against a disposable database.
BEGIN;
INSERT INTO public.devices (device_id) VALUES ('p08-sql-test');

DO $$
DECLARE result text;
BEGIN
  -- v2-only: a normal window re-arms the alert after a process restart.
  result := public.evaluate_numeric_alert('p08-sql-test','HIGH_TEMP','v2',true,'2026-11-29 00:01Z','2026-11-29 00:00Z',300,'a');
  IF result <> 'send' THEN RAISE EXCEPTION 'v2 first high: %', result; END IF;
  result := public.evaluate_numeric_alert('p08-sql-test','HIGH_TEMP','v2',false,'2026-11-29 00:02Z','2026-11-29 00:01Z');
  IF result <> 'cleared' THEN RAISE EXCEPTION 'v2 normal: %', result; END IF;
  result := public.evaluate_numeric_alert('p08-sql-test','HIGH_TEMP','v2',true,'2026-11-29 00:03Z','2026-11-29 00:02Z',300,'b');
  IF result <> 'send' THEN RAISE EXCEPTION 'v2 second high: %', result; END IF;
  result := public.evaluate_numeric_alert('p08-sql-test','HIGH_TEMP','v2',false,'2026-11-29 00:02Z','2026-11-29 00:01Z');
  IF result <> 'ignored_stale' THEN RAISE EXCEPTION 'v2 replay: %', result; END IF;
  result := public.evaluate_numeric_alert('p08-sql-test','HIGH_TEMP','live',false,'2026-11-29 00:02:30Z');
  IF result <> 'ignored_stale' THEN RAISE EXCEPTION 'old live: %', result; END IF;
  IF NOT (SELECT is_active FROM public.alert_deliveries WHERE device_id='p08-sql-test' AND alert_type='HIGH_TEMP') THEN
    RAISE EXCEPTION 'old samples cleared active alert';
  END IF;

  -- A summary overlapping live cannot clear it; the next complete window can.
  DELETE FROM public.alert_deliveries WHERE device_id='p08-sql-test';
  result := public.evaluate_numeric_alert('p08-sql-test','HIGH_TEMP','live',true,'2026-11-29 01:00:30Z',NULL,300,'c');
  IF result <> 'send' THEN RAISE EXCEPTION 'live first high: %', result; END IF;
  result := public.evaluate_numeric_alert('p08-sql-test','HIGH_TEMP','v2',false,'2026-11-29 01:01Z','2026-11-29 01:00Z');
  IF result <> 'ignored_overlap' THEN RAISE EXCEPTION 'overlap normal: %', result; END IF;
  result := public.evaluate_numeric_alert('p08-sql-test','HIGH_TEMP','live',true,'2026-11-29 01:00:40Z',NULL,300,'d');
  IF result <> 'updated_no_send' THEN RAISE EXCEPTION 'live repeated high: %', result; END IF;
  result := public.evaluate_numeric_alert('p08-sql-test','HIGH_TEMP','v2',false,'2026-11-29 01:02Z','2026-11-29 01:01Z');
  IF result <> 'cleared' THEN RAISE EXCEPTION 'complete normal window: %', result; END IF;
  result := public.evaluate_numeric_alert('p08-sql-test','HIGH_TEMP','v2',true,'2026-11-29 01:03Z','2026-11-29 01:02Z',300,'e');
  IF result <> 'send' THEN RAISE EXCEPTION 'high after handoff: %', result; END IF;
  result := public.evaluate_numeric_alert('p08-sql-test','HIGH_TEMP','v2',false,'2026-11-29 01:02Z','2026-11-29 01:01Z');
  IF result <> 'ignored_stale' THEN RAISE EXCEPTION 'late normal replay: %', result; END IF;

  -- Failed FCM sends use the original P07 token-aware release RPC.
  PERFORM public.release_alert_delivery('p08-sql-test','HIGH_TEMP','wrong');
  IF NOT (SELECT is_active FROM public.alert_deliveries WHERE device_id='p08-sql-test' AND alert_type='HIGH_TEMP') THEN
    RAISE EXCEPTION 'wrong token released claim';
  END IF;
  PERFORM public.release_alert_delivery('p08-sql-test','HIGH_TEMP','e');
  IF (SELECT is_active FROM public.alert_deliveries WHERE device_id='p08-sql-test' AND alert_type='HIGH_TEMP') THEN
    RAISE EXCEPTION 'matching token did not release claim';
  END IF;
  result := public.evaluate_numeric_alert('p08-sql-test','HIGH_TEMP','v2',true,'2026-11-29 01:04Z','2026-11-29 01:03Z',300,'f');
  IF result <> 'send' THEN RAISE EXCEPTION 'retry after FCM failure: %', result; END IF;
END $$;
ROLLBACK;
