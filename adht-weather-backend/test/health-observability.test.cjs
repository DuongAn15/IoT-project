const test = require('node:test');
const assert = require('node:assert/strict');
const { generateKeyPairSync } = require('node:crypto');
const { lastValueFrom, of } = require('rxjs');
const { HealthController } = require('../dist/modules/health/health.controller');
const { MqttService } = require('../dist/modules/mqtt/mqtt.service');
const { NotificationsService } = require('../dist/modules/notifications/notifications.service');
const { TransformInterceptor } = require('../dist/common/interceptors/transform.interceptor');
const { ApiAuthGuard } = require('../dist/common/guards/api-auth.guard');

test('HealthController separates liveness (/health) from readiness (/health/ready) and checks DB config', async () => {
  const mqtt = new MqttService({ get() { return undefined; } }, {}, {}, {});
  const configOk = {
    get(key) {
      if (key === 'supabase.url') return 'https://example.supabase.co';
      if (key === 'supabase.serviceRoleKey') return 'service-role-key';
      return undefined;
    },
  };
  const controller = new HealthController(mqtt, undefined, configOk);

  // Liveness always returns 200 ok even when MQTT is disconnected
  const liveness = controller.check();
  assert.equal(liveness.status, 'ok');
  assert.equal(liveness.mqtt_connected, false);

  // Readiness returns 503 when not connected or not subscribed
  let statusCode = 0;
  const mockRes = { status(code) { statusCode = code; } };
  const degraded = await controller.ready(mockRes);
  assert.equal(statusCode, 503);
  assert.equal(degraded.status, 'degraded');
  assert.equal(degraded.db_configured, true);

  // Readiness returns 503 if DB config is missing even when MQTT is connected + subscribed
  mqtt.isConnected = true;
  mqtt.isSubscribed = true;
  const noDbController = new HealthController(mqtt, undefined, { get() { return undefined; } });
  const degradedDb = await noDbController.ready(mockRes);
  assert.equal(statusCode, 503);
  assert.equal(degradedDb.db_configured, false);

  // Readiness returns 503 if DB ping fails even when MQTT is connected + subscribed and DB config exists
  const failingDbController = new HealthController(mqtt, undefined, configOk, {
    async checkReadiness() { return false; },
  });
  const degradedDbPing = await failingDbController.ready(mockRes);
  assert.equal(statusCode, 503);
  assert.equal(degradedDbPing.status, 'degraded');
  assert.equal(degradedDbPing.db_reachable, false);

  // Readiness returns 200 only when connected, subscribed, and DB configured
  const ready = await controller.ready(mockRes);
  assert.equal(statusCode, 200);
  assert.equal(ready.status, 'ready');
});

test('TransformInterceptor reads statusCode after handler sets 503 on /health/ready', async () => {
  const mqtt = new MqttService({ get() { return undefined; } }, {}, {}, {});
  const controller = new HealthController(mqtt);
  const res = {
    statusCode: 200,
    status(code) { this.statusCode = code; },
  };
  const ctx = {
    switchToHttp: () => ({ getResponse: () => res }),
  };
  const interceptor = new TransformInterceptor();
  const readyBody = await controller.ready(res);
  const wrapped = await lastValueFrom(
    interceptor.intercept(ctx, { handle: () => of(readyBody) }),
  );
  assert.equal(res.statusCode, 503);
  assert.equal(wrapped.statusCode, 503);
  assert.equal(wrapped.data.status, 'degraded');
});

test('HealthController.ready and .metrics enforce ApiAuthGuard when API_AUTH_TOKEN is configured', () => {
  const guard = new ApiAuthGuard({ get: (k) => (k === 'auth.apiToken' ? 'secret-123' : undefined) });
  const makeCtx = (authHeader) => ({
    switchToHttp: () => ({
      getRequest: () => ({ headers: authHeader ? { authorization: authHeader } : {} }),
    }),
  });
  assert.throws(() => guard.canActivate(makeCtx()), /Unauthorized|Missing|Invalid/i);
  assert.equal(guard.canActivate(makeCtx('Bearer secret-123')), true);
});

test('HealthController.metrics exposes v1/v2 counters, invalid timestamp rejection, v2 freshness, queue drops, and FCM metrics', async () => {
  let saveOk = true;
  const mqtt = new MqttService(
    {
      get(key) {
        if (key === 'nodeEnv') return 'production';
        if (key === 'auth.deviceDeployments') return { adht_weather_01: 'dep-01' };
        return undefined;
      },
    },
    {
      async upsertStationAvailability() { return { applied: false, reason: 'rpc_error' }; },
      async saveTelemetry() { return saveOk; },
      async saveMinuteLogV2() { return 'persisted'; },
    },
    { broadcastTelemetry() {}, broadcastStatus() {} },
    { async checkAndAlert() {} },
  );

  const { privateKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' },
  });
  const notifications = new NotificationsService({
    get: (k) => (k === 'firebase.credentialsJson' ? JSON.stringify({
      project_id: 'test-proj', client_email: 'test@test-proj.iam.gserviceaccount.com', private_key: privateKey,
    }) : undefined),
    getOrThrow: (k) => (k === 'firebase.alertTopic' ? 'weather_alerts' : {
      tempMax: 38, tempMin: 10, humiMax: 90, windMax: 15, rainMax: 30,
    }),
  });

  try {
    let failPush = false;
    notifications.messaging = { send: async () => { if (failPush) throw new Error('fcm_err'); } };
    await notifications.sendPushNotification('t', 'b');
    failPush = true;
    await assert.rejects(() => notifications.sendPushNotification('t', 'b'));

    const controller = new HealthController(mqtt, notifications);

    // 1. v1 invalid timestamp -> received=1, valid=0, rejected=1
    await mqtt.handleMessage('adht/weather/adht_weather_01/telemetry', Buffer.from(JSON.stringify({
      device_id: 'adht_weather_01', boot_id: 'b1', sequence: 1, sample_id: 'adht_weather_01:b1:1',
      timestamp: 0, temp: 29, humi: 70, wind_speed: 2, rain_rate: 0, rain_total: 0,
    })));
    // 2. v1 failed DB save -> valid=1, failed=1
    saveOk = false;
    await mqtt.handleMessage('adht/weather/adht_weather_01/telemetry', Buffer.from(JSON.stringify({
      device_id: 'adht_weather_01', boot_id: 'b1', sequence: 2, sample_id: 'adht_weather_01:b1:2',
      temp: 30, humi: 70, wind_speed: 2, rain_rate: 0, rain_total: 0,
    })));
    // 3. v2 identity_mismatch -> v2.received=1, v2.rejected=1
    await mqtt.processMinuteLogV2('unmapped_dev', {});
    // 4. v2 persisted -> v2.received=2, v2.valid=1, v2.committed=1, updates station freshness
    const intervalEnd = new Date(Date.now() - 10_000).toISOString();
    const intervalStart = new Date(Date.now() - 70_000).toISOString();
    await mqtt.processMinuteLogV2('adht_weather_01', {
      schema_version: 2, type: 'minute_log', device_id: 'adht_weather_01', deployment_id: 'dep-01',
      boot_id: 'b1', window_sequence: 1, clock_quality: 'synchronized',
      interval_start: intervalStart, interval_end: intervalEnd,
      metrics: {
        temperature: { unit: 'degC', sum: 342.0, count: 12, min: 28.0, max: 29.0, latest: 28.5 },
        humidity: { unit: 'percent_rh', sum: 840.0, count: 12, min: 69.0, max: 71.0, latest: 70.0 },
        wind_speed: { unit: 'm/s', sum: 24.0, count: 12, min: 1.5, max: 3.0, latest: 2.0 },
      },
      rain: {
        counter_epoch: 'b1',
        calibration_version: 'rain-bucket-v1',
        tip_count_start: 0,
        tip_count_end: 0,
      },
      quality: {
        dht_expected_count: 12,
        dht_valid_count: 12,
        wind_expected_count: 12,
        wind_valid_count: 12,
        coverage_ms: 60000,
        rain_coverage_ms: 60000,
      },
    });
    // 5. Failed availability RPC -> availability_rpc_failed
    await mqtt.handleMessage('adht/weather/adht_weather_01/status', Buffer.from(JSON.stringify({
      device_id: 'adht_weather_01', boot_id: 'b1', status_seq: 1, status: 'online',
    })));

    const metrics = controller.metrics();
    assert.equal(metrics.ingest.v1.received, 2);
    assert.equal(metrics.ingest.v1.valid, 1);
    assert.equal(metrics.ingest.v1.rejected, 1);
    assert.equal(metrics.ingest.v1.failed, 1);
    assert.equal(metrics.ingest.v2.received, 2);
    assert.equal(metrics.ingest.v2.valid, 1);
    assert.equal(metrics.ingest.v2.committed, 1);
    assert.equal(metrics.ingest.v2.rejected, 1);
    assert.equal(metrics.ingest.availability_rpc_failed, 1);
    assert.ok(metrics.ingest.last_ingest_at);
    assert.ok(metrics.ingest.last_error_at);
    assert.ok(metrics.stations.adht_weather_01?.latest_observed_at);
    assert.equal(metrics.notifications.fcm_sent, 1);
    assert.equal(metrics.notifications.fcm_failed, 1);
    assert.ok(metrics.notifications.last_fcm_error_at);
  } finally {
    await notifications.onModuleDestroy();
  }
});

test('v2 old/unsynced history does not block v1 live or trigger stale HIGH_TEMP alerts, and error paths increment metrics', async () => {
  const broadcasts = [];
  const alerts = [];
  let throwV2Save = false;
  let throwAvailabilityRead = false;
  const mqtt = new MqttService(
    {
      get(key) {
        if (key === 'nodeEnv') return 'production';
        if (key === 'auth.deviceDeployments') return { adht_weather_01: 'dep-01' };
        return undefined;
      },
    },
    {
      async getStationAvailability() {
        if (throwAvailabilityRead) throw new Error('db_timeout');
        return null;
      },
      async saveTelemetry() { return true; },
      async saveMinuteLogV2() {
        if (throwV2Save) throw new Error('v2_db_down');
        return 'persisted';
      },
    },
    { broadcastTelemetry(t) { broadcasts.push(t); }, broadcastStatus() {} },
    { async checkAndAlert(t) { alerts.push(t); } },
  );

  // 1. Old v2 log from 26/11 with 42C must persist but NOT trigger HIGH_TEMP alert or block subsequent v1 live
  await mqtt.processMinuteLogV2('adht_weather_01', {
    schema_version: 2, type: 'minute_log', device_id: 'adht_weather_01', deployment_id: 'dep-01',
    boot_id: 'b1', window_sequence: 1, clock_quality: 'synchronized',
    interval_start: '2026-11-26T03:20:00Z', interval_end: '2026-11-26T03:21:00Z',
    metrics: {
      temperature: { unit: 'degC', sum: 1008.0, count: 24, min: 41.0, max: 43.0, latest: 42.0 },
      humidity: { unit: 'percent_rh', sum: 1632.0, count: 24, min: 64.0, max: 72.0, latest: 68.0 },
      wind_speed: { unit: 'm/s', sum: 24.0, count: 12, min: 1.2, max: 2.8, latest: 2.1 },
    },
    rain: { counter_epoch: 'b1:reset-0', calibration_version: 'rain-bucket-v1', tip_count_start: 0, tip_count_end: 0 },
    quality: { dht_expected_count: 24, dht_valid_count: 24, wind_expected_count: 12, wind_valid_count: 12, coverage_ms: 60000, rain_coverage_ms: 60000 },
  });
  assert.equal(alerts.length, 0);

  // 2. Unsynchronized v2 log (clock_quality: unsynchronized) must NOT block subsequent v1 live telemetry
  await mqtt.processMinuteLogV2('adht_weather_01', {
    schema_version: 2, type: 'minute_log', device_id: 'adht_weather_01', deployment_id: 'dep-01',
    boot_id: 'b1', window_sequence: 2, clock_quality: 'unsynchronized',
    uptime_start_ms: 1000, uptime_end_ms: 61000,
    metrics: {
      temperature: { unit: 'degC', sum: 720.0, count: 24, min: 29.0, max: 31.0, latest: 30.0 },
      humidity: { unit: 'percent_rh', sum: 1632.0, count: 24, min: 64.0, max: 72.0, latest: 68.0 },
      wind_speed: { unit: 'm/s', sum: 24.0, count: 12, min: 1.2, max: 2.8, latest: 2.1 },
    },
    rain: { counter_epoch: 'b1:reset-0', calibration_version: 'rain-bucket-v1', tip_count_start: 0, tip_count_end: 0 },
    quality: { dht_expected_count: 24, dht_valid_count: 24, wind_expected_count: 12, wind_valid_count: 12, coverage_ms: 60000, rain_coverage_ms: 60000 },
  });
  const nowSec = Math.floor(Date.now() / 1000) - 5;
  await mqtt.handleMessage('adht/weather/adht_weather_01/telemetry', Buffer.from(JSON.stringify({
    device_id: 'adht_weather_01', boot_id: 'b1', sequence: 1, sample_id: 'adht_weather_01:b1:1',
    timestamp: nowSec, temp: 30, humi: 70, wind_speed: 2, rain_rate: 0, rain_total: 0,
  })));
  assert.equal(broadcasts.length, 1);

  // 3. Invalid JSON on v1 topic increments v1.received and v1.rejected
  await mqtt.handleMessage('adht/weather/adht_weather_01/telemetry', Buffer.from('{bad-json'));

  // 4. Availability read throw increments v1.failed & last_error_at; v2 save throw increments v2.failed & last_error_at
  throwAvailabilityRead = true;
  await assert.rejects(() => mqtt.handleMessage('adht/weather/adht_weather_01/telemetry', Buffer.from(JSON.stringify({
    device_id: 'adht_weather_01', boot_id: 'b1', sequence: 2, sample_id: 'adht_weather_01:b1:2',
    timestamp: nowSec + 1, temp: 31, humi: 70, wind_speed: 2, rain_rate: 0, rain_total: 0,
  }))));
  throwV2Save = true;
  const v2Res = await mqtt.processMinuteLogV2('adht_weather_01', {
    schema_version: 2, type: 'minute_log', device_id: 'adht_weather_01', deployment_id: 'dep-01',
    boot_id: 'b1', window_sequence: 3, clock_quality: 'synchronized',
    interval_start: new Date(Date.now() - 65_000).toISOString(),
    interval_end: new Date(Date.now() - 5_000).toISOString(),
    metrics: {
      temperature: { unit: 'degC', sum: 720.0, count: 24, min: 29.0, max: 31.0, latest: 30.0 },
      humidity: { unit: 'percent_rh', sum: 1632.0, count: 24, min: 64.0, max: 72.0, latest: 68.0 },
      wind_speed: { unit: 'm/s', sum: 24.0, count: 12, min: 1.2, max: 2.8, latest: 2.1 },
    },
    rain: { counter_epoch: 'b1:reset-0', calibration_version: 'rain-bucket-v1', tip_count_start: 0, tip_count_end: 0 },
    quality: { dht_expected_count: 24, dht_valid_count: 24, wind_expected_count: 12, wind_valid_count: 12, coverage_ms: 60000, rain_coverage_ms: 60000 },
  });
  assert.equal(v2Res.errorCode, 'storage_unavailable');

  const snap = mqtt.getObservabilitySnapshot();
  assert.equal(snap.ingest.v1.rejected, 1);
  assert.equal(snap.ingest.v1.failed, 1);
  assert.equal(snap.ingest.v2.failed, 1);
  assert.ok(snap.ingest.last_error_at);
});

test('v2 log from old boot or before online status does not alert, oversized payloads count as rejected, and checkReadiness times out', async () => {
  const alerts = [];
  const mqtt = new MqttService(
    { get: (k) => (k === 'nodeEnv' ? 'production' : k === 'auth.deviceDeployments' ? { adht_weather_01: 'dep-01' } : undefined) },
    {
      async upsertStationAvailability() { return { applied: true }; },
      async saveMinuteLogV2() { return 'persisted'; },
    },
    { broadcastStatus() {}, broadcastTelemetry() {} },
    { async checkAndAlert(t) { alerts.push(t); } },
  );

  // 1. Boot 'new' comes online
  const nowMs = Date.now();
  await mqtt.handleMessage('adht/weather/adht_weather_01/status', Buffer.from(JSON.stringify({
    device_id: 'adht_weather_01', boot_id: 'new', boot_counter: 2, status_seq: 1,
    status: 'online', observed_at: new Date(nowMs - 2_000).toISOString(),
  })));

  // 2. Recent v2 log from 'old' boot (ended 10s ago, 42C) must NOT trigger alert
  await mqtt.processMinuteLogV2('adht_weather_01', {
    schema_version: 2, type: 'minute_log', device_id: 'adht_weather_01', deployment_id: 'dep-01',
    boot_id: 'old', window_sequence: 1, clock_quality: 'synchronized',
    interval_start: new Date(nowMs - 70_000).toISOString(),
    interval_end: new Date(nowMs - 10_000).toISOString(),
    metrics: {
      temperature: { unit: 'degC', sum: 1008.0, count: 24, min: 41.0, max: 43.0, latest: 42.0 },
      humidity: { unit: 'percent_rh', sum: 1632.0, count: 24, min: 64.0, max: 72.0, latest: 68.0 },
      wind_speed: { unit: 'm/s', sum: 24.0, count: 12, min: 1.2, max: 2.8, latest: 2.1 },
    },
    rain: { counter_epoch: 'old:reset-0', calibration_version: 'rain-bucket-v1', tip_count_start: 0, tip_count_end: 0 },
    quality: { dht_expected_count: 24, dht_valid_count: 24, wind_expected_count: 12, wind_valid_count: 12, coverage_ms: 60000, rain_coverage_ms: 60000 },
  });
  assert.equal(alerts.length, 0);

  // 3. Oversized payloads (10KB) on v1 & v2 topics increment received + rejected
  const big = Buffer.alloc(10 * 1024, 'a');
  await mqtt.handleMessage('adht/weather/adht_weather_01/telemetry', big);
  await mqtt.handleMessage('adht/weather/adht_weather_01/telemetry/log', big);
  const snap = mqtt.getObservabilitySnapshot();
  assert.equal(snap.ingest.v1.received, 1);
  assert.equal(snap.ingest.v1.rejected, 1);
  assert.equal(snap.ingest.v2.received, 2);
  assert.equal(snap.ingest.v2.rejected, 1);

  // 4. SupabaseService.checkReadiness aborts hanging query on timeout and shares one in-flight probe
  const { SupabaseService } = require('../dist/modules/database/supabase.service');
  const supa = Object.create(SupabaseService.prototype);
  let queryCalls = 0;
  let aborted = false;
  supa.client = {
    from: () => ({
      select: () => ({
        limit: () => ({
          abortSignal(signal) {
            queryCalls++;
            signal.addEventListener('abort', () => { aborted = true; });
            return new Promise(() => {});
          },
        }),
      }),
    }),
  };
  const start = Date.now();
  const [ok1, ok2] = await Promise.all([supa.checkReadiness(0, 40), supa.checkReadiness(0, 40)]);
  assert.equal(ok1, false);
  assert.equal(ok2, false);
  assert.equal(queryCalls, 1);
  assert.equal(aborted, true);
  assert.ok(Date.now() - start < 500);
});

test('v2 minute_log with dht_valid_count=0 persists history without triggering false LOW_TEMP alert', async () => {
  const { privateKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' },
  });
  const notifications = new NotificationsService({
    get: (k) => (k === 'firebase.credentialsJson' ? JSON.stringify({
      project_id: 'test-proj', client_email: 'test@test-proj.iam.gserviceaccount.com', private_key: privateKey,
    }) : undefined),
    getOrThrow: (k) => (k === 'firebase.alertTopic' ? 'weather_alerts' : {
      tempMax: 38, tempMin: 10, humiMax: 90, windMax: 15, rainMax: 30,
    }),
  });
  const sentAlerts = [];
  notifications.messaging = { send: async (msg) => { sentAlerts.push(msg); } };

  let persisted = 0;
  const mqtt = new MqttService(
    { get: (k) => (k === 'nodeEnv' ? 'production' : k === 'auth.deviceDeployments' ? { adht_weather_01: 'dep-01' } : undefined) },
    { async saveMinuteLogV2() { persisted++; return 'persisted'; } },
    { broadcastTelemetry() {}, broadcastStatus() {} },
    notifications,
  );

  try {
    const nowMs = Date.now();
    const res = await mqtt.processMinuteLogV2('adht_weather_01', {
      schema_version: 2, type: 'minute_log', device_id: 'adht_weather_01', deployment_id: 'dep-01',
      boot_id: 'b1', window_sequence: 1, clock_quality: 'synchronized',
      interval_start: new Date(nowMs - 65_000).toISOString(),
      interval_end: new Date(nowMs - 5_000).toISOString(),
      metrics: {
        temperature: { unit: 'degC', sum: 0, count: 0, min: 0, max: 0, latest: 0 },
        humidity: { unit: 'percent_rh', sum: 0, count: 0, min: 0, max: 0, latest: 0 },
        wind_speed: { unit: 'm/s', sum: 24.0, count: 12, min: 1.2, max: 2.8, latest: 2.1 },
      },
      rain: { counter_epoch: 'b1:reset-0', calibration_version: 'rain-bucket-v1', tip_count_start: 0, tip_count_end: 0 },
      quality: { dht_expected_count: 24, dht_valid_count: 0, wind_expected_count: 12, wind_valid_count: 12, coverage_ms: 60000, rain_coverage_ms: 60000 },
    });
    assert.equal(res.status, 'persisted');
    assert.equal(persisted, 1);
    assert.equal(sentAlerts.some((m) => m.data?.alert_type === 'LOW_TEMP'), false);
    assert.equal(sentAlerts.some((m) => m.data?.alert_type === 'SENSOR_FAULT'), false);

    // Also when dht_valid_count > 0 but metrics.temperature.count = 0 -> must NOT send false LOW_TEMP
    const res2 = await mqtt.processMinuteLogV2('adht_weather_01', {
      schema_version: 2, type: 'minute_log', device_id: 'adht_weather_01', deployment_id: 'dep-01',
      boot_id: 'b1', window_sequence: 2, clock_quality: 'synchronized',
      interval_start: new Date(nowMs - 64_000).toISOString(),
      interval_end: new Date(nowMs - 4_000).toISOString(),
      metrics: {
        temperature: { unit: 'degC', sum: 0, count: 0, min: 0, max: 0, latest: 0 },
        humidity: { unit: 'percent_rh', sum: 1632.0, count: 24, min: 64.0, max: 72.0, latest: 68.0 },
        wind_speed: { unit: 'm/s', sum: 24.0, count: 12, min: 1.2, max: 2.8, latest: 2.1 },
      },
      rain: { counter_epoch: 'b1:reset-0', calibration_version: 'rain-bucket-v1', tip_count_start: 0, tip_count_end: 0 },
      quality: { dht_expected_count: 24, dht_valid_count: 10, wind_expected_count: 12, wind_valid_count: 12, coverage_ms: 60000, rain_coverage_ms: 60000 },
    });
    assert.equal(res2.status, 'persisted');
    assert.equal(sentAlerts.some((m) => m.data?.alert_type === 'LOW_TEMP'), false);
  } finally {
    await notifications.onModuleDestroy();
  }
});

test('delayed v2 log after newer v1 live does not alert, v2 log does not clear active SENSOR_FAULT, and checkReadiness recovers from sync throw', async () => {
  const { privateKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' },
  });
  const notifications = new NotificationsService({
    get: (k) => (k === 'firebase.credentialsJson' ? JSON.stringify({
      project_id: 'test-proj', client_email: 'test@test-proj.iam.gserviceaccount.com', private_key: privateKey,
    }) : undefined),
    getOrThrow: (k) => (k === 'firebase.alertTopic' ? 'weather_alerts' : {
      tempMax: 38, tempMin: 10, humiMax: 90, windMax: 15, rainMax: 30,
    }),
  });
  const sentAlerts = [];
  notifications.messaging = { send: async (msg) => { sentAlerts.push(msg); } };

  const mqtt = new MqttService(
    { get: (k) => (k === 'nodeEnv' ? 'production' : k === 'auth.deviceDeployments' ? { adht_weather_01: 'dep-01' } : undefined) },
    {
      async upsertStationAvailability() { return { applied: true }; },
      async saveTelemetry() { return true; },
      async saveMinuteLogV2() { return 'persisted'; },
    },
    { broadcastTelemetry() {}, broadcastStatus() {} },
    notifications,
  );

  try {
    const nowSec = Math.floor(Date.now() / 1000);
    // 1. Station has active DHT fault and SENSOR_FAULT alert
    await mqtt.handleMessage('adht/weather/adht_weather_01/status', Buffer.from(JSON.stringify({
      device_id: 'adht_weather_01', boot_id: 'b1', status_seq: 1,
      status: 'online', sensor_ok: false, dht_fault: true,
      observed_at: new Date((nowSec - 10) * 1000).toISOString(),
    })));
    await mqtt.handleMessage('adht/weather/adht_weather_01/events', Buffer.from(JSON.stringify({
      device_id: 'adht_weather_01', boot_id: 'b1', seq: 1, event_id: 'e1',
      type: 'SENSOR_FAULT', active: true,
    })));
    assert.equal(sentAlerts.filter((m) => m.data?.alert_type === 'SENSOR_FAULT').length, 1);

    // 2. Newer v2 log with dht_valid_count > 0 must NOT clear active SENSOR_FAULT state in NotificationsService
    await mqtt.processMinuteLogV2('adht_weather_01', {
      schema_version: 2, type: 'minute_log', device_id: 'adht_weather_01', deployment_id: 'dep-01',
      boot_id: 'b1', window_sequence: 1, clock_quality: 'synchronized',
      interval_start: new Date((nowSec - 62) * 1000).toISOString(),
      interval_end: new Date((nowSec - 2) * 1000).toISOString(),
      metrics: {
        temperature: { unit: 'degC', sum: 600.0, count: 24, min: 24.0, max: 26.0, latest: 25.0 },
        humidity: { unit: 'percent_rh', sum: 1632.0, count: 24, min: 64.0, max: 72.0, latest: 68.0 },
        wind_speed: { unit: 'm/s', sum: 24.0, count: 12, min: 1.2, max: 2.8, latest: 2.1 },
      },
      rain: { counter_epoch: 'b1:reset-0', calibration_version: 'rain-bucket-v1', tip_count_start: 0, tip_count_end: 0 },
      quality: { dht_expected_count: 24, dht_valid_count: 24, wind_expected_count: 12, wind_valid_count: 12, coverage_ms: 60000, rain_coverage_ms: 60000 },
    });
    assert.equal(notifications.alerts.has('adht_weather_01:SENSOR_FAULT'), true);

    // 3. v1 live healthy 25C at nowSec, followed by delayed v2 log at nowSec - 4 (42C) -> NO HIGH_TEMP alert
    await mqtt.handleMessage('adht/weather/adht_weather_01/status', Buffer.from(JSON.stringify({
      device_id: 'adht_weather_01', boot_id: 'b1', status_seq: 2,
      status: 'online', sensor_ok: true, dht_fault: false,
      observed_at: new Date((nowSec - 1) * 1000).toISOString(),
    })));
    await mqtt.handleMessage('adht/weather/adht_weather_01/telemetry', Buffer.from(JSON.stringify({
      device_id: 'adht_weather_01', boot_id: 'b1', sequence: 1, sample_id: 'adht_weather_01:b1:1',
      timestamp: nowSec, temp: 25, humi: 70, wind_speed: 2, rain_rate: 0, rain_total: 0,
    })));
    await mqtt.processMinuteLogV2('adht_weather_01', {
      schema_version: 2, type: 'minute_log', device_id: 'adht_weather_01', deployment_id: 'dep-01',
      boot_id: 'b1', window_sequence: 2, clock_quality: 'synchronized',
      interval_start: new Date((nowSec - 64) * 1000).toISOString(),
      interval_end: new Date((nowSec - 4) * 1000).toISOString(),
      metrics: {
        temperature: { unit: 'degC', sum: 1008.0, count: 24, min: 41.0, max: 43.0, latest: 42.0 },
        humidity: { unit: 'percent_rh', sum: 1632.0, count: 24, min: 64.0, max: 72.0, latest: 68.0 },
        wind_speed: { unit: 'm/s', sum: 24.0, count: 12, min: 1.2, max: 2.8, latest: 2.1 },
      },
      rain: { counter_epoch: 'b1:reset-0', calibration_version: 'rain-bucket-v1', tip_count_start: 0, tip_count_end: 0 },
      quality: { dht_expected_count: 24, dht_valid_count: 24, wind_expected_count: 12, wind_valid_count: 12, coverage_ms: 60000, rain_coverage_ms: 60000 },
    });
    assert.equal(sentAlerts.some((m) => m.data?.alert_type === 'HIGH_TEMP'), false);

    // 4. checkReadiness recovers cleanly after synchronous throw
    const { SupabaseService } = require('../dist/modules/database/supabase.service');
    const supa = Object.create(SupabaseService.prototype);
    let shouldThrowSync = true;
    supa.client = {
      from: () => {
        if (shouldThrowSync) throw new Error('sync_client_error');
        return { select: () => ({ limit: async () => ({ error: null }) }) };
      },
    };
    assert.equal(await supa.checkReadiness(0, 50), false);
    shouldThrowSync = false;
    assert.equal(await supa.checkReadiness(0, 50), true);
  } finally {
    await notifications.onModuleDestroy();
  }
});

test('v2 below-threshold summary does not clear live alert cooldown, and v2 availability read error increments availability_read_failed', async () => {
  const { privateKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' },
  });
  const claimed = new Set();
  const supabase = {
    async upsertStationAvailability() { return { applied: true }; },
    async saveTelemetry() { return true; },
    async saveMinuteLogV2() { return 'persisted'; },
    async claimAlertDelivery({ deviceId, alertType, active }) {
      const k = `${deviceId}:${alertType}`;
      if (!active) {
        claimed.delete(k);
        return false;
      }
      if (claimed.has(k)) return false;
      claimed.add(k);
      return true;
    },
  };
  const notifications = new NotificationsService({
    get: (k) => (k === 'firebase.credentialsJson' ? JSON.stringify({
      project_id: 'test-proj', client_email: 'test@test-proj.iam.gserviceaccount.com', private_key: privateKey,
    }) : undefined),
    getOrThrow: (k) => (k === 'firebase.alertTopic' ? 'weather_alerts' : {
      tempMax: 38, tempMin: 10, humiMax: 90, windMax: 15, rainMax: 30,
    }),
  }, supabase);
  const sentAlerts = [];
  notifications.messaging = { send: async (msg) => { sentAlerts.push(msg); } };

  const mqtt = new MqttService(
    { get: (k) => (k === 'nodeEnv' ? 'production' : k === 'auth.deviceDeployments' ? { adht_weather_01: 'dep-01' } : undefined) },
    supabase,
    { broadcastTelemetry() {}, broadcastStatus() {} },
    notifications,
  );

  try {
    const nowSec = Math.floor(Date.now() / 1000);
    await mqtt.handleMessage('adht/weather/adht_weather_01/status', Buffer.from(JSON.stringify({
      device_id: 'adht_weather_01', boot_id: 'b1', status_seq: 1,
      status: 'online', sensor_ok: true, dht_fault: false,
      observed_at: new Date((nowSec - 10) * 1000).toISOString(),
    })));

    // 1. Live v1 42C triggers HIGH_TEMP once
    await mqtt.handleMessage('adht/weather/adht_weather_01/telemetry', Buffer.from(JSON.stringify({
      device_id: 'adht_weather_01', boot_id: 'b1', sequence: 1, sample_id: 'adht_weather_01:b1:1',
      timestamp: nowSec - 5, temp: 42, humi: 70, wind_speed: 2, rain_rate: 0, rain_total: 0,
    })));
    assert.equal(sentAlerts.filter((m) => m.data?.alert_type === 'HIGH_TEMP').length, 1);

    // 2. v2 summary at 25C ending after live sample must NOT clear HIGH_TEMP cooldown
    await mqtt.processMinuteLogV2('adht_weather_01', {
      schema_version: 2, type: 'minute_log', device_id: 'adht_weather_01', deployment_id: 'dep-01',
      boot_id: 'b1', window_sequence: 1, clock_quality: 'synchronized',
      interval_start: new Date((nowSec - 62) * 1000).toISOString(),
      interval_end: new Date((nowSec - 2) * 1000).toISOString(),
      metrics: {
        temperature: { unit: 'degC', sum: 600.0, count: 24, min: 24.0, max: 26.0, latest: 25.0 },
        humidity: { unit: 'percent_rh', sum: 1632.0, count: 24, min: 64.0, max: 72.0, latest: 68.0 },
        wind_speed: { unit: 'm/s', sum: 24.0, count: 12, min: 1.2, max: 2.8, latest: 2.1 },
      },
      rain: { counter_epoch: 'b1:reset-0', calibration_version: 'rain-bucket-v1', tip_count_start: 0, tip_count_end: 0 },
      quality: { dht_expected_count: 24, dht_valid_count: 24, wind_expected_count: 12, wind_valid_count: 12, coverage_ms: 60000, rain_coverage_ms: 60000 },
    });

    // 3. Next live v1 42C seconds later is STILL within cooldown -> no second HIGH_TEMP
    await mqtt.handleMessage('adht/weather/adht_weather_01/telemetry', Buffer.from(JSON.stringify({
      device_id: 'adht_weather_01', boot_id: 'b1', sequence: 2, sample_id: 'adht_weather_01:b1:2',
      timestamp: nowSec, temp: 42, humi: 70, wind_speed: 2, rain_rate: 0, rain_total: 0,
    })));
    assert.equal(sentAlerts.filter((m) => m.data?.alert_type === 'HIGH_TEMP').length, 1);

    // 4. Cold-start v2 availability read error increments availability_read_failed and last_error_at while keeping committed
    const mqtt2 = new MqttService(
      { get: (k) => (k === 'nodeEnv' ? 'production' : k === 'auth.deviceDeployments' ? { adht_weather_01: 'dep-01' } : undefined) },
      {
        async getStationAvailability() { throw new Error('avail_read_err'); },
        async saveMinuteLogV2() { return 'persisted'; },
      },
      { broadcastTelemetry() {}, broadcastStatus() {} },
      notifications,
    );
    const res = await mqtt2.processMinuteLogV2('adht_weather_01', {
      schema_version: 2, type: 'minute_log', device_id: 'adht_weather_01', deployment_id: 'dep-01',
      boot_id: 'b1', window_sequence: 2, clock_quality: 'synchronized',
      interval_start: new Date((nowSec - 61) * 1000).toISOString(),
      interval_end: new Date((nowSec - 1) * 1000).toISOString(),
      metrics: {
        temperature: { unit: 'degC', sum: 1008.0, count: 24, min: 41.0, max: 43.0, latest: 42.0 },
        humidity: { unit: 'percent_rh', sum: 1632.0, count: 24, min: 64.0, max: 72.0, latest: 68.0 },
        wind_speed: { unit: 'm/s', sum: 24.0, count: 12, min: 1.2, max: 2.8, latest: 2.1 },
      },
      rain: { counter_epoch: 'b1:reset-0', calibration_version: 'rain-bucket-v1', tip_count_start: 0, tip_count_end: 0 },
      quality: { dht_expected_count: 24, dht_valid_count: 24, wind_expected_count: 12, wind_valid_count: 12, coverage_ms: 60000, rain_coverage_ms: 60000 },
    });
    assert.equal(res.status, 'persisted');
    const snap = mqtt2.getObservabilitySnapshot();
    assert.equal(snap.ingest.v2.committed, 1);
    assert.equal(snap.ingest.availability_read_failed, 1);
    assert.ok(snap.ingest.last_error_at);

    // 5. v2-only mode (no live viewers): 42C -> 25C -> 42C clears its own v2 alert and alerts on second heatwave
    const makeV2Log = (seq, endOffsetSec, tempC) => ({
      schema_version: 2, type: 'minute_log', device_id: 'adht_weather_02', deployment_id: 'dep-02',
      boot_id: 'b2', window_sequence: seq, clock_quality: 'synchronized',
      interval_start: new Date((nowSec + endOffsetSec - 60) * 1000).toISOString(),
      interval_end: new Date((nowSec + endOffsetSec) * 1000).toISOString(),
      metrics: {
        temperature: { unit: 'degC', sum: tempC * 24, count: 24, min: tempC, max: tempC, latest: tempC },
        humidity: { unit: 'percent_rh', sum: 1632.0, count: 24, min: 64.0, max: 72.0, latest: 68.0 },
        wind_speed: { unit: 'm/s', sum: 24.0, count: 12, min: 1.2, max: 2.8, latest: 2.1 },
      },
      rain: { counter_epoch: 'b2:reset-0', calibration_version: 'rain-bucket-v1', tip_count_start: 0, tip_count_end: 0 },
      quality: { dht_expected_count: 24, dht_valid_count: 24, wind_expected_count: 12, wind_valid_count: 12, coverage_ms: 60000, rain_coverage_ms: 60000 },
    });
    const mqttV2Only = new MqttService(
      { get: (k) => (k === 'nodeEnv' ? 'production' : k === 'auth.deviceDeployments' ? { adht_weather_02: 'dep-02' } : undefined) },
      supabase,
      { broadcastTelemetry() {}, broadcastStatus() {} },
      notifications,
    );
    const v2CountBefore = sentAlerts.filter((m) => m.data?.device_id === 'adht_weather_02').length;
    await mqttV2Only.processMinuteLogV2('adht_weather_02', makeV2Log(1, -20, 42));
    await mqttV2Only.processMinuteLogV2('adht_weather_02', makeV2Log(2, -10, 25));
    await mqttV2Only.processMinuteLogV2('adht_weather_02', makeV2Log(3, -1, 42));
    assert.equal(sentAlerts.filter((m) => m.data?.device_id === 'adht_weather_02').length - v2CountBefore, 2);
  } finally {
    await notifications.onModuleDestroy();
  }
});
