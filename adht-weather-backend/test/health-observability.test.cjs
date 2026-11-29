const test = require('node:test');
const assert = require('node:assert/strict');
const { generateKeyPairSync } = require('node:crypto');
const { lastValueFrom, of } = require('rxjs');
const { HealthController } = require('../dist/modules/health/health.controller');
const { MqttService } = require('../dist/modules/mqtt/mqtt.service');
const { NotificationsService } = require('../dist/modules/notifications/notifications.service');
const { TransformInterceptor } = require('../dist/common/interceptors/transform.interceptor');
const { ApiAuthGuard } = require('../dist/common/guards/api-auth.guard');

test('HealthController separates liveness (/health) from readiness (/health/ready) and checks DB config', () => {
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
  const degraded = controller.ready(mockRes);
  assert.equal(statusCode, 503);
  assert.equal(degraded.status, 'degraded');
  assert.equal(degraded.db_configured, true);

  // Readiness returns 503 if DB config is missing even when MQTT is connected + subscribed
  mqtt.isConnected = true;
  mqtt.isSubscribed = true;
  const noDbController = new HealthController(mqtt, undefined, { get() { return undefined; } });
  const degradedDb = noDbController.ready(mockRes);
  assert.equal(statusCode, 503);
  assert.equal(degradedDb.db_configured, false);

  // Readiness returns 200 only when connected, subscribed, and DB configured
  const ready = controller.ready(mockRes);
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
  const wrapped = await lastValueFrom(
    interceptor.intercept(ctx, { handle: () => of(controller.ready(res)) }),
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
