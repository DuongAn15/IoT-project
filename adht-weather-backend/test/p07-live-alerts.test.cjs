const test = require('node:test');
const assert = require('node:assert/strict');
const { generateKeyPairSync } = require('node:crypto');
const { LiveLeaseService } = require('../dist/modules/websocket/live-lease.service');
const { TelemetryGateway } = require('../dist/modules/websocket/telemetry.gateway');
const { MqttService } = require('../dist/modules/mqtt/mqtt.service');
const { NotificationsService } = require('../dist/modules/notifications/notifications.service');

test('LiveLeaseService reference-counts viewers and sweeps expired leases', async () => {
  const lease = new LiveLeaseService();
  const published = [];
  lease.setPublishHandler((deviceId, payload) => {
    published.push({ deviceId, ...payload });
    return true;
  });

  try {
    assert.equal(await lease.acquireLease('adht_weather_01', 'viewer-1', 30), 1);
    assert.equal(await lease.acquireLease('adht_weather_01', 'viewer-2', 30), 2);
    assert.equal(published.length, 1);
    assert.equal(published[0].active, true);

    assert.equal(await lease.releaseLease('adht_weather_01', 'viewer-1'), 1);
    assert.equal(published.length, 1);

    assert.equal(await lease.releaseLease('adht_weather_01', 'viewer-2'), 0);
    assert.equal(published.length, 2);
    assert.equal(published[1].active, false);

    // Expired lease sweep
    await lease.acquireLease('adht_weather_02', 'viewer-3', 1);
    const deactivated = await lease.sweepExpiredLeases(Date.now() + 5000);
    assert.deepEqual(deactivated, ['adht_weather_02']);
    assert.equal(lease.getActiveViewerCount('adht_weather_02'), 0);
  } finally {
    lease.onModuleDestroy();
  }
});

test('LiveLeaseService does not stop live stream when another instance still holds an active lease', async () => {
  const sharedLeases = new Map();
  const sharedDb = {
    async acquireLiveLease(deviceId, viewerId, ttlSec) {
      const m = sharedLeases.get(deviceId) ?? new Map();
      m.set(viewerId, Date.now() + ttlSec * 1000);
      sharedLeases.set(deviceId, m);
      return m.size;
    },
    async releaseLiveLease(deviceId, viewerId) {
      const m = sharedLeases.get(deviceId);
      if (m) m.delete(viewerId);
      return m?.size ?? 0;
    },
    async countActiveLiveLeases(deviceId) {
      const m = sharedLeases.get(deviceId);
      if (!m) return 0;
      const now = Date.now();
      for (const [k, exp] of m.entries()) {
        if (exp <= now) m.delete(k);
      }
      return m.size;
    },
  };

  const instanceA = new LiveLeaseService(sharedDb);
  const instanceB = new LiveLeaseService(sharedDb);
  const publishedA = [];
  const publishedB = [];
  instanceA.setPublishHandler((d, p) => { publishedA.push({ d, ...p }); return true; });
  instanceB.setPublishHandler((d, p) => { publishedB.push({ d, ...p }); return true; });

  try {
    assert.equal(await instanceA.acquireLease('adht_weather_01', 'viewer-a', 1), 1);
    assert.equal(await instanceB.acquireLease('adht_weather_01', 'viewer-b', 30), 2);
    assert.equal(publishedA.length, 1);
    assert.equal(publishedA[0].active, true);

    // Instance A's viewer expires, but instance B still has viewer-b in shared DB -> must NOT send active: false
    sharedLeases.get('adht_weather_01').set('viewer-a', Date.now() - 1000);
    const deactivatedA = await instanceA.sweepExpiredLeases(Date.now() + 2000);
    assert.deepEqual(deactivatedA, []);
    assert.equal(publishedA.some((p) => p.active === false), false);

    // Once instance B releases viewer-b, count drops to 0 and active: false is sent
    assert.equal(await instanceB.releaseLease('adht_weather_01', 'viewer-b'), 0);
    assert.equal(publishedB.some((p) => p.active === false), true);
  } finally {
    instanceA.onModuleDestroy();
    instanceB.onModuleDestroy();
  }
});

test('TelemetryGateway enforces allowedDevices and room isolation', async () => {
  const lease = new LiveLeaseService();
  const config = {
    get(key) {
      if (key === 'auth.allowedDevices') return ['adht_weather_01'];
      return undefined;
    },
  };
  const gateway = new TelemetryGateway(config, lease);
  const emitted = [];
  gateway.server = {
    to(room) {
      return {
        emit(event, data) {
          emitted.push({ room, event, data });
        },
      };
    },
  };

  try {
    const rooms = new Set();
    const client = {
      id: 'sock-1',
      rooms,
      async join(r) { rooms.add(r); },
      async leave(r) { rooms.delete(r); },
    };

    const denied = await gateway.handleSubscribeStation(client, 'adht_weather_02');
    assert.deepEqual(denied, { error: 'forbidden' });

    const ok = await gateway.handleSubscribeStation(client, 'adht_weather_01');
    assert.deepEqual(ok, { subscribed: 'adht_weather_01' });
    assert.equal(lease.getActiveViewerCount('adht_weather_01'), 1);

    gateway.broadcastTelemetry({
      device_id: 'adht_weather_01',
      temp: 29,
      humi: 70,
      rain_rate: 0,
      wind_speed: 2,
    });
    gateway.broadcastStatus({ status: 'online', device_id: 'adht_weather_01' });
    assert.equal(emitted.length, 2);
    assert.equal(emitted[0].room, 'station:adht_weather_01');
    assert.equal(emitted[1].room, 'station:adht_weather_01');

    const unsub = await gateway.handleUnsubscribeStation(client, 'adht_weather_01');
    assert.deepEqual(unsub, { unsubscribed: ['adht_weather_01'] });
    assert.equal(lease.getActiveViewerCount('adht_weather_01'), 0);
  } finally {
    lease.onModuleDestroy();
  }
});

test('MqttService guards stale status/telemetry and routes sensor fault events', async () => {
  const statusBroadcasts = [];
  const telemetryBroadcasts = [];
  const events = [];
  const gateway = {
    broadcastStatus(data, deviceId) { statusBroadcasts.push({ deviceId, data }); },
    broadcastTelemetry(data) { telemetryBroadcasts.push(data); },
    broadcastEvent(deviceId, data) { events.push({ deviceId, data }); },
  };
  const alertCalls = [];
  const notifications = {
    async checkAndAlert(telemetry, opts) { alertCalls.push({ telemetry, opts }); },
    async handleDeviceEvent(deviceId, data) { events.push({ handled: deviceId, data }); },
  };
  const supabase = {
    async saveTelemetry() { return true; },
    async upsertStationAvailability() { return { applied: true }; },
  };
  const mqtt = new MqttService({ get: () => undefined }, supabase, gateway, notifications);

  // Newer status seq=2 applied; stale seq=1 ignored
  await mqtt.handleMessage('adht/weather/adht_weather_01/status', Buffer.from(JSON.stringify({
    device_id: 'adht_weather_01',
    boot_id: 'boot-2',
    status_seq: 2,
    status: 'online',
    observed_at: '2026-11-28T10:00:10Z',
  })));
  await mqtt.handleMessage('adht/weather/adht_weather_01/status', Buffer.from(JSON.stringify({
    device_id: 'adht_weather_01',
    boot_id: 'boot-2',
    status_seq: 1,
    status: 'offline',
    observed_at: '2026-11-28T10:00:05Z',
  })));
  // Stale old boot LWT without observed_at/status_seq (exact firmware LWT payload) must be ignored
  await mqtt.handleMessage('adht/weather/adht_weather_01/status', Buffer.from(JSON.stringify({
    schema_version: 2,
    device_id: 'adht_weather_01',
    deployment_id: 'dep-001',
    boot_id: 'boot-1',
    status: 'offline',
  })));
  assert.equal(statusBroadcasts.length, 1);
  assert.equal(statusBroadcasts[0].data.status, 'online');

  // Active boot LWT (no status_seq, no observed_at) must mark the station offline
  await mqtt.handleMessage('adht/weather/adht_weather_01/status', Buffer.from(JSON.stringify({
    schema_version: 2,
    device_id: 'adht_weather_01',
    deployment_id: 'dep-001',
    boot_id: 'boot-2',
    status: 'offline',
  })));
  assert.equal(statusBroadcasts.length, 2);
  assert.equal(statusBroadcasts[1].data.status, 'offline');

  // Boot transition resets status_seq: boot-2 seq=20 -> boot-3 seq=1 -> boot-3 seq=2 must all apply
  const baseMs = Date.now() + 1000;
  await mqtt.handleMessage('adht/weather/adht_weather_01/status', Buffer.from(JSON.stringify({
    device_id: 'adht_weather_01',
    boot_id: 'boot-2',
    status_seq: 20,
    status: 'online',
    observed_at: new Date(baseMs).toISOString(),
  })));
  await mqtt.handleMessage('adht/weather/adht_weather_01/status', Buffer.from(JSON.stringify({
    device_id: 'adht_weather_01',
    boot_id: 'boot-3',
    status_seq: 1,
    status: 'online',
    dht_fault: true,
    sensor_ok: false,
    observed_at: new Date(baseMs + 1000).toISOString(),
  })));
  await mqtt.handleMessage('adht/weather/adht_weather_01/status', Buffer.from(JSON.stringify({
    device_id: 'adht_weather_01',
    boot_id: 'boot-3',
    status_seq: 2,
    status: 'online',
    dht_fault: false,
    sensor_ok: true,
    observed_at: new Date(baseMs + 2000).toISOString(),
  })));
  assert.equal(statusBroadcasts.length, 5);
  assert.equal(statusBroadcasts[4].data.boot_id, 'boot-3');
  assert.equal(statusBroadcasts[4].data.status_seq, 2);
  assert.equal(statusBroadcasts[4].data.dht_fault, false);

  // Out-of-order older telemetry does not overwrite newer WS current AND does not trigger alert
  await mqtt.handleMessage('adht/weather/adht_weather_01/telemetry', Buffer.from(JSON.stringify({
    device_id: 'adht_weather_01',
    temp: 26, humi: 70, rain_rate: 0, rain_total: 0, wind_speed: 2,
    timestamp: 2000,
    dht_ok: false,
  })));
  await mqtt.handleMessage('adht/weather/adht_weather_01/telemetry', Buffer.from(JSON.stringify({
    device_id: 'adht_weather_01',
    temp: 45, humi: 95, rain_rate: 50, rain_total: 0, wind_speed: 25,
    timestamp: 1000,
  })));
  assert.equal(telemetryBroadcasts.length, 1);
  assert.equal(alertCalls.length, 1);
  assert.equal(alertCalls[0].opts.sensorOk, false);
  assert.equal(alertCalls[0].opts.dhtFault, true);

  await mqtt.handleMessage('adht/weather/adht_weather_01/events', Buffer.from(JSON.stringify({
    device_id: 'adht_weather_01',
    event_id: 'ev-1',
    type: 'SENSOR_FAULT',
    active: true,
  })));
  assert.equal(events.length, 2);
});

test('NotificationsService uses per-station thresholds, suppresses DHT alerts on fault, and dedups via DB', async () => {
  const sent = [];
  const claimedKeys = new Set();
  const supabase = {
    async getStationThresholds(deviceId) {
      if (deviceId === 'adht_weather_01') {
        return { temp_max: 30, temp_min: 10, humi_max: 90, wind_max: 15, rain_max: 30, auto_warning: true };
      }
      return null;
    },
    async claimAlertDelivery({ deviceId, alertType, active }) {
      const k = `${deviceId}:${alertType}`;
      if (!active) {
        claimedKeys.delete(k);
        return false;
      }
      if (claimedKeys.has(k)) return false;
      claimedKeys.add(k);
      return true;
    },
    async releaseAlertDelivery(deviceId, alertType) {
      claimedKeys.delete(`${deviceId}:${alertType}`);
    },
  };

  const { privateKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' },
  });
  const config = {
    get(key) {
      if (key === 'firebase.credentialsJson') {
        return JSON.stringify({
          project_id: 'test-proj',
          client_email: 'test@test-proj.iam.gserviceaccount.com',
          private_key: privateKey,
        });
      }
      return undefined;
    },
    getOrThrow(key) {
      if (key === 'firebase.alertTopic') return 'weather_alerts';
      if (key === 'thresholds') {
        return { tempMax: 38, tempMin: 10, humiMax: 90, windMax: 15, rainMax: 30 };
      }
      throw new Error(`Missing ${key}`);
    },
  };

  const svc = new NotificationsService(config, supabase);
  svc.sendPushNotification = async (title, body, data) => {
    sent.push({ title, body, data });
  };

  try {
    // 31C triggers per-station temp_max=30 (even though global default is 38)
    await svc.checkAndAlert({ device_id: 'adht_weather_01', temp: 31, humi: 70, wind_speed: 2, rain_rate: 0 });
    await svc.checkAndAlert({ device_id: 'adht_weather_01', temp: 31, humi: 70, wind_speed: 2, rain_rate: 0 });
    assert.equal(sent.length, 1);
    assert.equal(sent[0].data.alert_type, 'HIGH_TEMP');

    // DHT fault suppresses HIGH_TEMP/HIGH_HUMIDITY and sends SENSOR_FAULT instead
    await svc.checkAndAlert(
      { device_id: 'adht_weather_02', temp: 99, humi: 99, wind_speed: 1, rain_rate: 0 },
      { sensorOk: false, dhtFault: true },
    );
    assert.equal(sent.length, 2);
    assert.equal(sent[1].data.alert_type, 'SENSOR_FAULT');

    // FCM failure rolls back DB claim so immediate retry succeeds
    let shouldFail = true;
    svc.sendPushNotification = async (title, body, data) => {
      if (shouldFail) throw new Error('fcm_unavailable');
      sent.push({ title, body, data });
    };
    await svc.checkAndAlert({ device_id: 'adht_weather_03', temp: 40, humi: 50, wind_speed: 1, rain_rate: 0 });
    assert.equal(sent.length, 2);
    shouldFail = false;
    await svc.checkAndAlert({ device_id: 'adht_weather_03', temp: 40, humi: 50, wind_speed: 1, rain_rate: 0 });
    assert.equal(sent.length, 3);
    assert.equal(sent[2].data.device_id, 'adht_weather_03');
  } finally {
    await svc.onModuleDestroy();
  }
});

test('MqttService and NotificationsService suppress stale SENSOR_FAULT push when station is already healthy', async () => {
  const sent = [];
  const activeAlerts = new Set();
  const wsEvents = [];
  const supabase = {
    async upsertStationAvailability() { return { applied: true }; },
    async getStationAvailability() { return { status: 'online', sensor_ok: true, dht_fault: false }; },
    async claimAlertDelivery({ deviceId, alertType, active }) {
      const k = `${deviceId}:${alertType}`;
      if (!active) {
        activeAlerts.delete(k);
        return false;
      }
      if (activeAlerts.has(k)) return false;
      activeAlerts.add(k);
      return true;
    },
    async releaseAlertDelivery(deviceId, alertType) {
      activeAlerts.delete(`${deviceId}:${alertType}`);
    },
  };

  const { privateKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' },
  });
  const config = {
    get(key) {
      if (key === 'firebase.credentialsJson') {
        return JSON.stringify({
          project_id: 'test-proj',
          client_email: 'test@test-proj.iam.gserviceaccount.com',
          private_key: privateKey,
        });
      }
      return undefined;
    },
    getOrThrow(key) {
      if (key === 'firebase.alertTopic') return 'weather_alerts';
      if (key === 'thresholds') {
        return { tempMax: 38, tempMin: 10, humiMax: 90, windMax: 15, rainMax: 30 };
      }
      throw new Error(`Missing ${key}`);
    },
  };

  const notifications = new NotificationsService(config, supabase);
  notifications.sendPushNotification = async (title, body, data) => {
    sent.push({ title, body, data });
  };
  const gateway = {
    broadcastStatus() {},
    broadcastEvent(id, payload) { wsEvents.push({ id, payload }); },
  };
  const mqtt = new MqttService({ get() { return undefined; } }, supabase, gateway, notifications);

  try {
    // Reconnect status reports sensor is healthy
    await mqtt.handleMessage('adht/weather/adht_weather_01/status', Buffer.from(JSON.stringify({
      device_id: 'adht_weather_01',
      boot_id: 'boot-2',
      status_seq: 1,
      status: 'online',
      sensor_ok: true,
      dht_fault: false,
    })));

    // Backlogged SENSOR_FAULT arrives after reconnect -> broadcast as history, NO push, NO active fault alert
    await mqtt.handleMessage('adht/weather/adht_weather_01/events', Buffer.from(JSON.stringify({
      device_id: 'adht_weather_01',
      boot_id: 'boot-2',
      seq: 1,
      event_id: 'adht_weather_01:boot-2:1',
      type: 'SENSOR_FAULT',
      active: true,
    })));
    assert.equal(wsEvents.length, 1);
    assert.equal(sent.length, 0);
    assert.equal(activeAlerts.has('adht_weather_01:SENSOR_FAULT'), false);

    // Subsequent SENSOR_RECOVERED clears fault state without sending push
    await mqtt.handleMessage('adht/weather/adht_weather_01/events', Buffer.from(JSON.stringify({
      device_id: 'adht_weather_01',
      boot_id: 'boot-2',
      seq: 2,
      event_id: 'adht_weather_01:boot-2:2',
      type: 'SENSOR_RECOVERED',
      active: false,
    })));
    assert.equal(wsEvents.length, 2);
    assert.equal(sent.length, 0);
    assert.equal(activeAlerts.has('adht_weather_01:SENSOR_FAULT'), false);
  } finally {
    await notifications.onModuleDestroy();
  }
});
