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
  let version = 0;
  const sharedDb = {
    async acquireLiveLease(deviceId, viewerId, ttlSec) {
      const m = sharedLeases.get(deviceId) ?? new Map();
      m.set(viewerId, Date.now() + ttlSec * 1000);
      sharedLeases.set(deviceId, m);
      return { activeCount: m.size, leaseVersion: ++version };
    },
    async releaseLiveLease(deviceId, viewerId) {
      const m = sharedLeases.get(deviceId);
      if (m) m.delete(viewerId);
      return { activeCount: m?.size ?? 0, leaseVersion: ++version };
    },
    async countActiveLiveLeases(deviceId) {
      const m = sharedLeases.get(deviceId);
      if (!m) return { activeCount: 0, leaseVersion: ++version };
      const now = Date.now();
      for (const [k, exp] of m.entries()) {
        if (exp <= now) m.delete(k);
      }
      return { activeCount: m.size, leaseVersion: ++version };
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

test('LiveLeaseService refreshes firmware TTL for two viewers and restores it after broker reconnect', async () => {
  const viewers = new Set();
  const published = [];
  let version = 0;
  const db = {
    async acquireLiveLease(_device, viewer) { viewers.add(viewer); return { activeCount: viewers.size, leaseVersion: ++version }; },
    async releaseLiveLease(_device, viewer) { viewers.delete(viewer); return { activeCount: viewers.size, leaseVersion: ++version }; },
    async countActiveLiveLeases() { return { activeCount: viewers.size, leaseVersion: ++version }; },
  };
  const lease = new LiveLeaseService(db);
  lease.setPublishHandler((_device, payload) => { published.push(payload); return true; });
  try {
    await lease.acquireLease('station', 'viewer-1');
    await lease.acquireLease('station', 'viewer-2');
    assert.deepEqual(published.map(p => p.active), [true]);
    await lease.renewLease('station', 'viewer-1');
    await lease.renewLease('station', 'viewer-2');
    assert.deepEqual(published.map(p => p.active), [true, true, true]);
    await lease.republishActiveLeases();
    assert.deepEqual(published.map(p => p.active), [true, true, true, true]);
    await lease.renewLease('station', 'viewer-1');
    assert.deepEqual(published.map(p => p.lease_version), [1, 3, 4, 5, 6]);
  } finally {
    lease.onModuleDestroy();
  }
});

test('LiveLeaseService does not deactivate on an unknown shared viewer count', async () => {
  const sent = [];
  const db = {
    async acquireLiveLease() { return { activeCount: 1, leaseVersion: 1 }; },
    async releaseLiveLease() { throw new Error('db_unavailable'); },
    async countActiveLiveLeases() { throw new Error('db_unavailable'); },
  };
  const lease = new LiveLeaseService(db);
  lease.setPublishHandler((_device, payload) => { sent.push(payload.active); return true; });
  try {
    await lease.acquireLease('station', 'viewer-1', 1);
    await lease.releaseLease('station', 'viewer-1');
    assert.deepEqual(sent, [true]);
    await lease.acquireLease('station', 'viewer-2', 1);
    assert.deepEqual(await lease.sweepExpiredLeases(Date.now() + 2000), []);
    assert.deepEqual(sent, [true, true]);
  } finally {
    lease.onModuleDestroy();
  }
});

test('LiveLeaseService versions lease commands so a delayed deactivate cannot beat a newer viewer', async () => {
  const shared = new Set();
  let version = 0;
  const firstCommands = [];
  const secondCommands = [];
  let releaseDeactivate;
  let deactivateStarted;
  const deactivateGate = new Promise((resolve) => { releaseDeactivate = resolve; });
  const deactivateStartedGate = new Promise((resolve) => { deactivateStarted = resolve; });
  const db = {
    async acquireLiveLease(_device, viewer) { shared.add(viewer); return { activeCount: shared.size, leaseVersion: ++version }; },
    async releaseLiveLease(_device, viewer) { shared.delete(viewer); return { activeCount: shared.size, leaseVersion: ++version }; },
  };
  const first = new LiveLeaseService(db);
  const second = new LiveLeaseService(db);
  first.setPublishHandler(async (_device, payload) => {
    if (!payload.active) {
      deactivateStarted();
      await deactivateGate;
    }
    firstCommands.push(payload);
    return true;
  });
  second.setPublishHandler((_device, payload) => {
    secondCommands.push(payload);
    return true;
  });
  try {
    await first.acquireLease('station', 'viewer-a');
    const release = first.releaseLease('station', 'viewer-a');
    await deactivateStartedGate;
    await second.acquireLease('station', 'viewer-b');
    releaseDeactivate();
    await release;
    assert.equal(shared.size, 1);
    assert.ok(firstCommands[0].lease_version < secondCommands[0].lease_version);
    assert.ok(firstCommands.at(-1).lease_version < secondCommands[0].lease_version);
  } finally {
    first.onModuleDestroy();
    second.onModuleDestroy();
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
  const currentSec = Math.floor((baseMs + 3000) / 1000);
  await mqtt.handleMessage('adht/weather/adht_weather_01/telemetry', Buffer.from(JSON.stringify({
    device_id: 'adht_weather_01',
    temp: 26, humi: 70, rain_rate: 0, rain_total: 0, wind_speed: 2,
    timestamp: currentSec,
    dht_ok: false,
  })));
  await mqtt.handleMessage('adht/weather/adht_weather_01/telemetry', Buffer.from(JSON.stringify({
    device_id: 'adht_weather_01',
    temp: 45, humi: 95, rain_rate: 50, rain_total: 0, wind_speed: 25,
    timestamp: currentSec - 1,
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
    async getDevice(deviceId, signal) {
      assert.ok(signal instanceof AbortSignal);
      if (deviceId === 'adht_weather_01') return { name: 'Trạm 01' };
      throw new Error('Catalogue unavailable');
    },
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
    assert.equal(sent[0].title, 'Cảnh báo nhiệt độ cao · Trạm 01');
    assert.equal(sent[0].body, '31 °C · Ngưỡng 30 °C');
    assert.equal(sent[0].data.station_name, 'Trạm 01');
    assert.equal(sent[0].data.device_id, 'adht_weather_01');

    // DHT fault suppresses HIGH_TEMP/HIGH_HUMIDITY and sends SENSOR_FAULT instead
    await svc.checkAndAlert(
      { device_id: 'adht_weather_02', temp: 99, humi: 99, wind_speed: 1, rain_rate: 0 },
      { sensorOk: false, dhtFault: true },
    );
    assert.equal(sent.length, 2);
    assert.equal(sent[1].data.alert_type, 'SENSOR_FAULT');
    assert.equal(sent[1].title, 'Lỗi cảm biến trạm');
    assert.equal(sent[1].body, 'Cảm biến DHT đang gặp sự cố hoặc dữ liệu không hợp lệ.');
    assert.equal(sent[1].data.station_name, undefined);
    assert.equal(sent[1].data.device_id, 'adht_weather_02');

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

test('Failed FCM send releases only its own claim after another instance claims a new alert', async () => {
  const row = { active: false, claimToken: null };
  const claims = [];
  const released = [];
  const db = {
    async claimAlertDelivery({ active, claimToken }) {
      if (!active) { row.active = false; return false; }
      if (row.active) return false;
      row.active = true;
      row.claimToken = claimToken;
      claims.push(claimToken);
      return true;
    },
    async releaseAlertDelivery(_device, _type, claimToken) {
      released.push(claimToken);
      if (row.claimToken === claimToken) row.active = false;
    },
  };
  const makeService = () => {
    const svc = Object.create(NotificationsService.prototype);
    svc.alerts = new Map();
    svc.supabaseService = db;
    return svc;
  };
  const first = makeService();
  const second = makeService();
  let failFirst;
  let firstStarted;
  const started = new Promise((resolve) => { firstStarted = resolve; });
  first.sendPushNotification = async () => {
    firstStarted();
    await new Promise((_, reject) => { failFirst = reject; });
  };
  second.sendPushNotification = async () => {};
  const alert = { type: 'SENSOR_FAULT', value: 0, threshold: 0, unit: '', title: 'Fault' };
  const pending = first.sendAlert('station', alert, 'event-1');
  await started;
  await db.claimAlertDelivery({ active: false });
  await second.sendAlert('station', alert, 'event-2');
  failFirst(new Error('fcm_unavailable'));
  await pending;
  assert.equal(claims.length, 2);
  assert.notEqual(claims[0], claims[1]);
  assert.deepEqual(released, [claims[0]]);
  assert.equal(row.claimToken, claims[1]);
  assert.equal(row.active, true);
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

    // A current fault must survive a recovery replay from an older boot or earlier in the same boot.
    await mqtt.handleMessage('adht/weather/adht_weather_01/status', Buffer.from(JSON.stringify({
      device_id: 'adht_weather_01', boot_id: 'boot-2', status_seq: 2,
      status: 'online', sensor_ok: false, dht_fault: true,
    })));
    await mqtt.handleMessage('adht/weather/adht_weather_01/events', Buffer.from(JSON.stringify({
      device_id: 'adht_weather_01', boot_id: 'boot-2', seq: 3,
      event_id: 'adht_weather_01:boot-2:3', type: 'SENSOR_FAULT', active: true,
    })));
    assert.equal(sent.length, 1);
    assert.equal(activeAlerts.has('adht_weather_01:SENSOR_FAULT'), true);

    for (const [bootId, seq] of [['boot-1', 9], ['boot-2', 2]]) {
      await mqtt.handleMessage('adht/weather/adht_weather_01/events', Buffer.from(JSON.stringify({
        device_id: 'adht_weather_01', boot_id: bootId, seq,
        event_id: `adht_weather_01:${bootId}:${seq}`, type: 'SENSOR_RECOVERED', active: false,
      })));
      assert.equal(activeAlerts.has('adht_weather_01:SENSOR_FAULT'), true);
    }

    await mqtt.handleMessage('adht/weather/adht_weather_01/status', Buffer.from(JSON.stringify({
      device_id: 'adht_weather_01', boot_id: 'boot-2', status_seq: 3,
      status: 'online', sensor_ok: true, dht_fault: false,
    })));
    await mqtt.handleMessage('adht/weather/adht_weather_01/events', Buffer.from(JSON.stringify({
      device_id: 'adht_weather_01', boot_id: 'boot-2', seq: 4,
      event_id: 'adht_weather_01:boot-2:4', type: 'SENSOR_RECOVERED', active: false,
    })));
    assert.equal(activeAlerts.has('adht_weather_01:SENSOR_FAULT'), false);
  } finally {
    await notifications.onModuleDestroy();
  }
});

test('LWT offline without sensor_ok/dht_fault preserves existing DHT fault state', async () => {
  const statusBroadcasts = [];
  const dbRows = new Map();
  const supabase = {
    async upsertStationAvailability(args) {
      const existing = dbRows.get(args.deviceId) ?? { sensor_ok: true, dht_fault: false };
      const next = {
        status: args.status,
        sensor_ok: args.sensorOk ?? existing.sensor_ok,
        dht_fault: args.dhtFault ?? existing.dht_fault,
      };
      dbRows.set(args.deviceId, next);
      return { applied: true, availability: next };
    },
  };
  const gateway = {
    broadcastStatus(payload) { statusBroadcasts.push(payload); },
    broadcastEvent() {},
  };
  const mqtt = new MqttService({ get() { return undefined; } }, supabase, gateway, {});

  // 1. Online with DHT fault
  await mqtt.handleMessage('adht/weather/adht_weather_01/status', Buffer.from(JSON.stringify({
    device_id: 'adht_weather_01', boot_id: 'boot-1', status_seq: 1,
    status: 'online', sensor_ok: false, dht_fault: true,
  })));
  assert.equal(statusBroadcasts[0].sensor_ok, false);
  assert.equal(statusBroadcasts[0].dht_fault, true);

  // 2. LWT offline without sensor_ok/dht_fault must preserve DHT fault
  await mqtt.handleMessage('adht/weather/adht_weather_01/status', Buffer.from(JSON.stringify({
    schema_version: 2, device_id: 'adht_weather_01', deployment_id: 'dep-1',
    boot_id: 'boot-1', status: 'offline',
  })));
  assert.equal(statusBroadcasts.length, 2);
  assert.equal(statusBroadcasts[1].status, 'offline');
  assert.equal(statusBroadcasts[1].sensor_ok, false);
  assert.equal(statusBroadcasts[1].dht_fault, true);
  assert.deepEqual(dbRows.get('adht_weather_01'), { status: 'offline', sensor_ok: false, dht_fault: true });
});

test('MqttService serializes queued status and event messages per device', async () => {
  const order = [];
  let releaseStatus;
  const statusGate = new Promise((resolve) => { releaseStatus = resolve; });
  const supabase = {
    async upsertStationAvailability(args) {
      order.push(`status:start:${args.sensorOk}`);
      await statusGate;
      order.push(`status:end:${args.sensorOk}`);
      return { applied: true, availability: { sensor_ok: args.sensorOk, dht_fault: args.dhtFault } };
    },
  };
  const notifications = {
    async handleDeviceEvent(_deviceId, event, context) {
      order.push(`event:${event.type}:sensorOk=${context?.currentAvailability?.sensorOk}`);
    },
  };
  const gateway = { broadcastStatus() {}, broadcastEvent() {} };
  const mqtt = new MqttService({ get() { return undefined; } }, supabase, gateway, notifications);

  mqtt.enqueueMessage('adht/weather/adht_weather_01/status', Buffer.from(JSON.stringify({
    device_id: 'adht_weather_01', boot_id: 'boot-1', status_seq: 1,
    status: 'online', sensor_ok: true, dht_fault: false,
  })));
  mqtt.enqueueMessage('adht/weather/adht_weather_01/events', Buffer.from(JSON.stringify({
    device_id: 'adht_weather_01', boot_id: 'boot-1', seq: 1,
    event_id: 'adht_weather_01:boot-1:1', type: 'SENSOR_FAULT', active: true,
  })));

  // Allow microtasks to start status worker; event must wait until status finishes
  await new Promise((r) => setTimeout(r, 15));
  assert.deepEqual(order, ['status:start:true']);

  releaseStatus();
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(order, [
    'status:start:true',
    'status:end:true',
    'event:SENSOR_FAULT:sensorOk=true',
  ]);
});

test('MqttService skips live broadcast and alerts for out-of-order sequence or aged backlogged telemetry', async () => {
  const saved = [];
  const broadcasts = [];
  const alerts = [];
  const supabase = {
    async saveTelemetry(t) { saved.push(t); return true; },
  };
  const gateway = {
    broadcastTelemetry(t) { broadcasts.push(t); },
  };
  const notifications = {
    async checkAndAlert(t) { alerts.push(t); },
  };
  const mqtt = new MqttService({ get() { return undefined; } }, supabase, gateway, notifications);

  // 1. Fresh telemetry seq=10 (no timestamp) -> saved, broadcast, alerted
  await mqtt.handleMessage('adht/weather/adht_weather_01/telemetry', Buffer.from(JSON.stringify({
    device_id: 'adht_weather_01', boot_id: 'boot-1', sequence: 10, sample_id: 'adht_weather_01:boot-1:10',
    temp: 30, humi: 60, wind_speed: 1, rain_rate: 0, rain_total: 0,
  })));
  assert.equal(broadcasts.length, 1);
  assert.equal(alerts.length, 1);

  // 2. Older sequence seq=9 in same boot (no timestamp) -> ignored because it cannot be dated safely
  await mqtt.handleMessage('adht/weather/adht_weather_01/telemetry', Buffer.from(JSON.stringify({
    device_id: 'adht_weather_01', boot_id: 'boot-1', sequence: 9, sample_id: 'adht_weather_01:boot-1:9',
    temp: 45, humi: 60, wind_speed: 1, rain_rate: 0, rain_total: 0,
  })));
  assert.equal(saved.length, 1);
  assert.equal(broadcasts.length, 1);
  assert.equal(alerts.length, 1);

  // 3. Backlogged telemetry with timestamp older than 120s -> saved to DB, NOT broadcast/alerted
  const staleSec = Math.floor(Date.now() / 1000) - 300;
  await mqtt.handleMessage('adht/weather/adht_weather_01/telemetry', Buffer.from(JSON.stringify({
    device_id: 'adht_weather_01', boot_id: 'boot-1', sequence: 11, sample_id: 'adht_weather_01:boot-1:11',
    timestamp: staleSec, temp: 46, humi: 60, wind_speed: 1, rain_rate: 0, rain_total: 0,
  })));
  assert.equal(saved.length, 2);
  assert.equal(saved[1].recorded_at, new Date(staleSec * 1000).toISOString());
  assert.equal(broadcasts.length, 1);
  assert.equal(alerts.length, 1);
});

test('MqttService ignores old-boot telemetry without timestamp', async () => {
  const saved = [];
  const broadcasts = [];
  const alerts = [];
  const mqtt = new MqttService(
    { get() { return undefined; } },
    {
      async upsertStationAvailability() { return { applied: true }; },
      async saveTelemetry(t) { saved.push(t); return true; },
    },
    { broadcastStatus() {}, broadcastTelemetry(t) { broadcasts.push(t); } },
    { async checkAndAlert(t) { alerts.push(t); } },
  );
  await mqtt.handleMessage('adht/weather/station/status', Buffer.from(JSON.stringify({
    device_id: 'station', boot_id: 'new', status_seq: 1, status: 'online',
  })));
  await mqtt.handleMessage('adht/weather/station/telemetry', Buffer.from(JSON.stringify({
    device_id: 'station', boot_id: 'old', sequence: 1, sample_id: 'station:old:1',
    temp: 45, humi: 60, wind_speed: 1, rain_rate: 0, rain_total: 0,
  })));
  assert.equal(saved.length, 0);
  assert.equal(broadcasts.length, 0);
  assert.equal(alerts.length, 0);
});

test('MqttService delivers live and alert when telemetry for a new boot arrives before its online status', async () => {
  const saved = [];
  const broadcasts = [];
  const alerts = [];
  const mqtt = new MqttService(
    { get() { return undefined; } },
    {
      async upsertStationAvailability() { return { applied: true }; },
      async saveTelemetry(t) { saved.push(t); return true; },
    },
    { broadcastStatus() {}, broadcastTelemetry(t) { broadcasts.push(t); } },
    { async checkAndAlert(t) { alerts.push(t); } },
  );

  const nowSec = Math.floor(Date.now() / 1000);
  // 1. Old boot is currently online
  await mqtt.handleMessage('adht/weather/adht_weather_01/status', Buffer.from(JSON.stringify({
    device_id: 'adht_weather_01', boot_id: 'old', boot_counter: 1, status_seq: 1, status: 'online',
  })));

  // 2. Telemetry new:1 arrives before status new
  const newTelemetryPayload = Buffer.from(JSON.stringify({
    device_id: 'adht_weather_01', boot_id: 'new', sequence: 1, sample_id: 'adht_weather_01:new:1',
    timestamp: nowSec, temp: 42, humi: 70, wind_speed: 2, rain_rate: 0, rain_total: 0,
  }));
  await mqtt.handleMessage('adht/weather/adht_weather_01/telemetry', newTelemetryPayload);
  assert.equal(saved.length, 1);
  assert.equal(broadcasts.length, 0);
  assert.equal(alerts.length, 0);

  // 3. Status new arrives -> promotes pending telemetry to live & alerts without duplicating DB save
  await mqtt.handleMessage('adht/weather/adht_weather_01/status', Buffer.from(JSON.stringify({
    device_id: 'adht_weather_01', boot_id: 'new', boot_counter: 2, status_seq: 1, status: 'online',
  })));
  assert.equal(saved.length, 1);
  assert.equal(broadcasts.length, 1);
  assert.equal(alerts.length, 1);

  // 4. Retrying telemetry new:1 after status new does not duplicate DB save, live broadcast, or alert
  await mqtt.handleMessage('adht/weather/adht_weather_01/telemetry', newTelemetryPayload);
  assert.equal(saved.length, 1);
  assert.equal(broadcasts.length, 1);
  assert.equal(alerts.length, 1);
});

test('MqttService rejects delayed online/old without observed_at and keeps boot=new for telemetry/new', async () => {
  const statusBroadcasts = [];
  const telemetryBroadcasts = [];
  const alerts = [];
  const dbRows = new Map();
  const supabase = {
    async saveTelemetry() { return true; },
    async upsertStationAvailability(args) {
      const existing = dbRows.get(args.deviceId);
      if (existing && existing.boot_id && args.bootId && existing.boot_id !== args.bootId) {
        if (!args.observedAt && existing.status === 'online') {
          return { applied: false, reason: 'stale_boot_untrusted_time' };
        }
        if (args.observedAt && existing.last_seen_at && args.observedAt < existing.last_seen_at) {
          return { applied: false, reason: 'stale_boot_status' };
        }
      }
      const next = {
        boot_id: args.bootId ?? existing?.boot_id,
        status: args.status,
        last_seen_at: args.observedAt ?? existing?.last_seen_at,
      };
      dbRows.set(args.deviceId, next);
      return { applied: true, availability: next };
    },
  };
  const gateway = {
    broadcastStatus(data) { statusBroadcasts.push(data); },
    broadcastTelemetry(t) { telemetryBroadcasts.push(t); },
  };
  const notifications = {
    async checkAndAlert(t) { alerts.push(t); },
  };
  const mqtt = new MqttService({ get() { return undefined; } }, supabase, gateway, notifications);

  // 1. New boot comes online
  await mqtt.handleMessage('adht/weather/adht_weather_01/status', Buffer.from(JSON.stringify({
    device_id: 'adht_weather_01', boot_id: 'boot-new', status_seq: 1, status: 'online',
  })));
  assert.equal(statusBroadcasts.length, 1);
  assert.equal(dbRows.get('adht_weather_01').boot_id, 'boot-new');

  // 2. Delayed online from old boot (without observed_at) must be rejected by both RAM and DB
  await mqtt.handleMessage('adht/weather/adht_weather_01/status', Buffer.from(JSON.stringify({
    device_id: 'adht_weather_01', boot_id: 'boot-old', status_seq: 5, status: 'online',
  })));
  assert.equal(statusBroadcasts.length, 1);
  assert.equal(dbRows.get('adht_weather_01').boot_id, 'boot-new');

  // 3. Telemetry from boot-new still flows to WS and alerts
  await mqtt.handleMessage('adht/weather/adht_weather_01/telemetry', Buffer.from(JSON.stringify({
    device_id: 'adht_weather_01', boot_id: 'boot-new', sequence: 1, sample_id: 'adht_weather_01:boot-new:1',
    temp: 32, humi: 70, wind_speed: 2, rain_rate: 0, rain_total: 0,
  })));
  assert.equal(telemetryBroadcasts.length, 1);
  assert.equal(alerts.length, 1);
});

test('MqttService rejects same-time replay from another online boot', async () => {
  const statuses = [];
  const now = new Date(Date.now()).toISOString();
  const mqtt = new MqttService(
    { get() { return undefined; } },
    { async upsertStationAvailability() { return { applied: true }; } },
    { broadcastStatus(data) { statuses.push(data.boot_id); } },
    {},
  );
  const makeStatus = (boot) => ({
    device_id: 'station', boot_id: boot, status_seq: 1, status: 'online', observed_at: now,
  });
  await mqtt.handleMessage('adht/weather/station/status', Buffer.from(JSON.stringify(makeStatus('boot-new'))));
  await mqtt.handleMessage('adht/weather/station/status', Buffer.from(JSON.stringify(makeStatus('boot-old'))));
  assert.deepEqual(statuses, ['boot-new']);
});

test('MqttService accepts newer boot after LWT in same second and rejects old boot replay', async () => {
  const statuses = [];
  const observed = new Date(Math.floor(Date.now() / 1000) * 1000).toISOString();
  const mqtt = new MqttService(
    { get() { return undefined; } },
    { async upsertStationAvailability() { return { applied: true }; } },
    { broadcastStatus(data) { statuses.push([data.boot_id, data.status]); } },
    {},
  );
  const send = async payload => mqtt.handleMessage('adht/weather/station/status', Buffer.from(JSON.stringify({device_id:'station', ...payload})));
  await send({boot_id:'old', boot_counter:1, status_seq:1, status:'online', observed_at:observed});
  await send({boot_id:'old', boot_counter:1, status:'offline'});
  await send({boot_id:'new', boot_counter:2, status_seq:1, status:'online', observed_at:observed});
  await send({boot_id:'old', boot_counter:1, status_seq:9, status:'online', observed_at:observed});
  assert.deepEqual(statuses, [['old','online'], ['old','offline'], ['new','online']]);
});

test('telemetry arriving after LWT cannot revive the station or trigger alerts', async () => {
  const emitted = [];
  const mqtt = new MqttService(
    { get(key) { return key === 'auth.v2CutoverEnabled' ? true : undefined; } },
    { async upsertStationAvailability() { return { applied: true }; } },
    { broadcastStatus(data) { emitted.push(data.status); }, broadcastTelemetry() { emitted.push('telemetry'); } },
    { async checkAndAlert() { emitted.push('alert'); } },
  );
  const send = (topic, payload) => mqtt.handleMessage(topic, Buffer.from(JSON.stringify(payload)));
  await send('adht/weather/station/status', { device_id:'station', boot_id:'boot-1', boot_counter:1, status_seq:1, status:'online' });
  await send('adht/weather/station/status', { device_id:'station', boot_id:'boot-1', boot_counter:1, status:'offline' });
  await send('adht/weather/station/telemetry', { device_id:'station', boot_id:'boot-1', sequence:1,
    sample_id:'station:boot-1:1', temp:30, humi:60, rain_rate:0, rain_total:0, wind_speed:1 });
  assert.deepEqual(emitted, ['online', 'offline']);
  await send('adht/weather/station/status', { device_id:'station', boot_id:'boot-1', boot_counter:1, status_seq:2, status:'online' });
  await send('adht/weather/station/telemetry', { device_id:'station', boot_id:'boot-1', sequence:2,
    sample_id:'station:boot-1:2', temp:30, humi:60, rain_rate:0, rain_total:0, wind_speed:1 });
  assert.deepEqual(emitted, ['online', 'offline', 'online', 'telemetry', 'alert']);
});

test('SupabaseService & MqttService do not update RAM or broadcast WS when availability RPC fails or rejects', async () => {
  const { SupabaseService } = require('../dist/modules/database/supabase.service');
  const statusBroadcasts = [];
  const gateway = { broadcastStatus(data) { statusBroadcasts.push(data); } };

  // Case 1 & 2: RPC error via real SupabaseService returns applied: false
  let rpcResponse = { data: null, error: { message: 'connection refused' } };
  const fakeClient = {
    rpc: async () => rpcResponse,
    from() {
      return { select() { return { eq() { return { maybeSingle: async () => ({ data: null, error: null }) }; } }; } };
    },
  };
  const supaSvc = Object.create(SupabaseService.prototype);
  supaSvc.client = fakeClient;
  supaSvc.logger = { warn() {} };
  supaSvc.describeError = (e) => e.message;

  const mqtt = new MqttService({ get() { return undefined; } }, supaSvc, gateway, {});
  await mqtt.handleMessage('adht/weather/adht_weather_01/status', Buffer.from(JSON.stringify({
    device_id: 'adht_weather_01', boot_id: 'boot-1', status_seq: 1, status: 'online',
  })));
  assert.equal(statusBroadcasts.length, 0);

  // Case 2: RPC rejects stale status -> applied: false, no broadcast
  rpcResponse = { data: { applied: false, reason: 'stale_status_seq' }, error: null };
  await mqtt.handleMessage('adht/weather/adht_weather_01/status', Buffer.from(JSON.stringify({
    device_id: 'adht_weather_01', boot_id: 'boot-1', status_seq: 1, status: 'online',
  })));
  assert.equal(statusBroadcasts.length, 0);

  // Case 3: RPC succeeds -> applied: true, broadcasts status
  rpcResponse = { data: { applied: true, availability: { sensor_ok: true, dht_fault: false } }, error: null };
  await mqtt.handleMessage('adht/weather/adht_weather_01/status', Buffer.from(JSON.stringify({
    device_id: 'adht_weather_01', boot_id: 'boot-1', status_seq: 2, status: 'online',
  })));
  assert.equal(statusBroadcasts.length, 1);
});

test('MqttService ignores future telemetry timestamps so subsequent valid live samples still broadcast', async () => {
  const broadcasts = [];
  const alerts = [];
  const mqtt = new MqttService(
    { get() { return undefined; } },
    { async saveTelemetry() { return true; } },
    { broadcastTelemetry(t) { broadcasts.push(t); } },
    { async checkAndAlert(t) { alerts.push(t); } },
  );

  const nowSec = Math.floor(Date.now() / 1000);
  // 1. Future sample (+1 day) must not advance latestObservedMsByDevice or broadcast
  await mqtt.handleMessage('adht/weather/adht_weather_01/telemetry', Buffer.from(JSON.stringify({
    device_id: 'adht_weather_01', boot_id: 'boot-1', sequence: 1, sample_id: 'adht_weather_01:boot-1:1',
    timestamp: nowSec + 86400, temp: 45, humi: 70, wind_speed: 2, rain_rate: 0, rain_total: 0,
  })));
  assert.equal(broadcasts.length, 0);
  assert.equal(alerts.length, 0);

  // 2. Normal sample at current time must still broadcast and trigger alerts
  await mqtt.handleMessage('adht/weather/adht_weather_01/telemetry', Buffer.from(JSON.stringify({
    device_id: 'adht_weather_01', boot_id: 'boot-1', sequence: 2, sample_id: 'adht_weather_01:boot-1:2',
    timestamp: nowSec, temp: 39, humi: 70, wind_speed: 2, rain_rate: 0, rain_total: 0,
  })));
  assert.equal(broadcasts.length, 1);
  assert.equal(broadcasts[0].temp, 39);
  assert.equal(alerts.length, 1);
});

test('MqttService rejects invalid epoch timestamps instead of alerting', async () => {
  const broadcasts = [];
  const alerts = [];
  const mqtt = new MqttService(
    { get() { return undefined; } },
    { async saveTelemetry() { throw new Error('must_not_persist'); } },
    { broadcastTelemetry(t) { broadcasts.push(t); } },
    { async checkAndAlert(t) { alerts.push(t); } },
  );
  await mqtt.handleMessage('adht/weather/adht_weather_01/telemetry', Buffer.from(JSON.stringify({
    device_id: 'adht_weather_01', boot_id: 'boot-1', sequence: 1,
    sample_id: 'adht_weather_01:boot-1:1', timestamp: 0,
    temp: 45, humi: 70, wind_speed: 2, rain_rate: 0, rain_total: 0,
  })));
  assert.equal(broadcasts.length, 0);
  assert.equal(alerts.length, 0);
});

test('MqttService promotes newest pending boot telemetry regardless of arrival order (new:2 -> new:1 and new:1 -> new:2)', async () => {
  for (const order of [['new:2', 'new:1'], ['new:1', 'new:2']]) {
    const saved = [];
    const broadcasts = [];
    const alerts = [];
    const mqtt = new MqttService(
      { get() { return undefined; } },
      {
        async upsertStationAvailability() { return { applied: true }; },
        async saveTelemetry(t) { saved.push(t); return true; },
      },
      { broadcastStatus() {}, broadcastTelemetry(t) { broadcasts.push(t); } },
      { async checkAndAlert(t) { alerts.push(t); } },
    );

    const nowSec = Math.floor(Date.now() / 1000);
    await mqtt.handleMessage('adht/weather/adht_weather_01/status', Buffer.from(JSON.stringify({
      device_id: 'adht_weather_01', boot_id: 'old', boot_counter: 1, status_seq: 1, status: 'online',
    })));

    const samples = {
      'new:1': Buffer.from(JSON.stringify({
        device_id: 'adht_weather_01', boot_id: 'new', sequence: 1, sample_id: 'adht_weather_01:new:1',
        timestamp: nowSec - 5, temp: 29, humi: 70, wind_speed: 2, rain_rate: 0, rain_total: 0,
      })),
      'new:2': Buffer.from(JSON.stringify({
        device_id: 'adht_weather_01', boot_id: 'new', sequence: 2, sample_id: 'adht_weather_01:new:2',
        timestamp: nowSec, temp: 42, humi: 70, wind_speed: 2, rain_rate: 0, rain_total: 0,
      })),
    };

    for (const key of order) {
      await mqtt.handleMessage('adht/weather/adht_weather_01/telemetry', samples[key]);
    }
    assert.equal(saved.length, 2);
    assert.equal(broadcasts.length, 0);
    assert.equal(alerts.length, 0);

    await mqtt.handleMessage('adht/weather/adht_weather_01/status', Buffer.from(JSON.stringify({
      device_id: 'adht_weather_01', boot_id: 'new', boot_counter: 2, status_seq: 1, status: 'online',
    })));
    assert.equal(saved.length, 2);
    assert.equal(broadcasts.length, 1);
    assert.equal(broadcasts[0].sequence, 2);
    assert.equal(broadcasts[0].temp, 42);
    assert.equal(alerts.length, 1);
    assert.equal(alerts[0].temp, 42);
  }
});

test('Cold-started MqttService checks DB availability before allowing old-boot telemetry into live or alerts', async () => {
  const saved = [];
  const broadcasts = [];
  const alerts = [];
  const statusBroadcasts = [];
  const dbAvailability = {
    status: 'online',
    boot_id: 'new',
    boot_counter: 2,
    status_seq: 1,
    sensor_ok: true,
    dht_fault: false,
    last_seen_at: new Date().toISOString(),
  };

  const mqtt = new MqttService(
    { get() { return undefined; } },
    {
      async getStationAvailability(deviceId) {
        return deviceId === 'adht_weather_01' ? dbAvailability : null;
      },
      async upsertStationAvailability(args) {
        if (args.bootCounter !== undefined && args.bootCounter < dbAvailability.boot_counter) {
          return { applied: false, reason: 'stale_boot_counter' };
        }
        return { applied: true };
      },
      async saveTelemetry(t) { saved.push(t); return true; },
    },
    {
      broadcastStatus(data) { statusBroadcasts.push(data); },
      broadcastTelemetry(t) { broadcasts.push(t); },
    },
    { async checkAndAlert(t) { alerts.push(t); } },
  );

  const nowSec = Math.floor(Date.now() / 1000);
  // 1. Fresh backend receives telemetry from old boot before any MQTT status arrives
  await mqtt.handleMessage('adht/weather/adht_weather_01/telemetry', Buffer.from(JSON.stringify({
    device_id: 'adht_weather_01', boot_id: 'old', sequence: 9, sample_id: 'adht_weather_01:old:9',
    timestamp: nowSec, temp: 45, humi: 70, wind_speed: 2, rain_rate: 0, rain_total: 0,
  })));
  assert.equal(broadcasts.length, 0);
  assert.equal(alerts.length, 0);

  // 2. Old boot status arriving later is rejected by boot_counter
  await mqtt.handleMessage('adht/weather/adht_weather_01/status', Buffer.from(JSON.stringify({
    device_id: 'adht_weather_01', boot_id: 'old', boot_counter: 1, status_seq: 5, status: 'online',
  })));
  assert.equal(statusBroadcasts.length, 0);

  // 3. Telemetry from current DB boot=new flows to live & alerts
  await mqtt.handleMessage('adht/weather/adht_weather_01/telemetry', Buffer.from(JSON.stringify({
    device_id: 'adht_weather_01', boot_id: 'new', sequence: 1, sample_id: 'adht_weather_01:new:1',
    timestamp: nowSec, temp: 41, humi: 70, wind_speed: 2, rain_rate: 0, rain_total: 0,
  })));
  assert.equal(broadcasts.length, 1);
  assert.equal(broadcasts[0].boot_id, 'new');
  assert.equal(alerts.length, 1);
});


test('P07 availability read failure is distinct from a missing row', async () => {
  const { SupabaseService } = require('../dist/modules/database/supabase.service');
  const db = Object.create(SupabaseService.prototype);
  let response = { data: null, error: { message: 'temporary database failure' } };
  db.client = {
    from(table) {
      assert.equal(table, 'station_availability');
      return { select() { return { eq() { return { maybeSingle: async () => response }; } }; } };
    },
  };

  await assert.rejects(
    db.getStationAvailability('station'),
    (error) => error.getStatus?.() === 503,
  );
  response = { data: null, error: null };
  assert.equal(await db.getStationAvailability('station'), null);
});

test('P07 suppresses telemetry during availability read failure and permits retry after recovery', async () => {
  let dbAvailable = false;
  let saved = 0;
  const live = [];
  const alerts = [];
  const mqtt = new MqttService(
    { get() { return undefined; } },
    {
      async getStationAvailability() {
        if (!dbAvailable) throw new Error('temporary database failure');
        return {
          status: 'online', boot_id: 'new', boot_counter: 2, status_seq: 1,
          sensor_ok: true, dht_fault: false, last_seen_at: new Date().toISOString(),
        };
      },
      async saveTelemetry() { saved++; return true; },
    },
    { broadcastTelemetry(t) { live.push(t); } },
    { async checkAndAlert(t) { alerts.push(t); } },
  );
  const send = (boot, seq) => mqtt.handleMessage(
    'adht/weather/station/telemetry',
    Buffer.from(JSON.stringify({
      device_id: 'station', boot_id: boot, sequence: seq, sample_id: `station:${boot}:${seq}`,
      timestamp: Math.floor(Date.now() / 1000), temp: 45, humi: 60,
      wind_speed: 1, rain_rate: 0, rain_total: 0,
    })),
  );

  await assert.rejects(send('old', 1), /temporary database failure/);
  assert.equal(saved, 0);
  assert.equal(live.length, 0);
  assert.equal(alerts.length, 0);

  dbAvailable = true;
  await send('old', 1);
  assert.equal(live.length, 0);
  assert.equal(alerts.length, 0);
  await send('new', 1);
  assert.equal(live.length, 1);
  assert.equal(alerts.length, 1);
});

test('P07 suppresses fault event during availability read failure and rejects stale boot on retry', async () => {
  let dbAvailable = false;
  let currentFault = false;
  const sent = [];
  const events = [];
  const db = {
    async getStationAvailability() {
      if (!dbAvailable) throw new Error('temporary database failure');
      return {
        status: 'online', boot_id: 'new', sensor_ok: !currentFault, dht_fault: currentFault,
      };
    },
  };
  const notifications = Object.create(NotificationsService.prototype);
  notifications.supabaseService = db;
  notifications.sendAlert = async (deviceId, alert) => sent.push({ deviceId, type: alert.type });
  const mqtt = new MqttService(
    { get() { return undefined; } }, db,
    { broadcastEvent(id, event) { events.push({ id, event }); } }, notifications,
  );
  const send = (boot) => mqtt.handleMessage(
    'adht/weather/station/events',
    Buffer.from(JSON.stringify({
      device_id: 'station', boot_id: boot, event_id: `station:${boot}:1`,
      type: 'SENSOR_FAULT', active: true,
    })),
  );

  await assert.rejects(send('old'), /temporary database failure/);
  assert.equal(sent.length, 0);
  assert.equal(events.length, 0);

  dbAvailable = true;
  await send('old');
  assert.equal(sent.length, 0);
  currentFault = true;
  await send('new');
  assert.deepEqual(sent, [{ deviceId: 'station', type: 'SENSOR_FAULT' }]);
});


test('P07 keeps pre-status same-boot telemetry historical after reconnect', async () => {
  for (const currentFault of [false, true]) {
    const saved = [];
    const live = [];
    const checked = [];
    const mqtt = new MqttService(
      { get() { return undefined; } },
      {
        async getStationAvailability() { return null; },
        async upsertStationAvailability() { return { applied: true }; },
        async saveTelemetry(t) { saved.push(t); return true; },
      },
      { broadcastStatus() {}, broadcastTelemetry(t) { live.push(t); } },
      { async checkAndAlert(t, options) { checked.push({ t, options }); } },
    );
    const nowSec = Math.floor(Date.now() / 1000);
    const send = (kind, data) => mqtt.handleMessage(
      `adht/weather/station/${kind}`,
      Buffer.from(JSON.stringify({ device_id: 'station', ...data })),
    );

    await send('status', {
      boot_id: 'boot-1', boot_counter: 1, status_seq: 2, status: 'online',
      sensor_ok: !currentFault, dht_fault: currentFault,
      observed_at: new Date(nowSec * 1000 + 500).toISOString(),
    });
    // A failed firmware publish can enter backlog and arrive after the reconnect status.
    await send('telemetry', {
      boot_id: 'boot-1', sequence: 1, sample_id: 'station:boot-1:1',
      timestamp: nowSec - 15, temp: 30, humi: 60, wind_speed: 1, rain_rate: 0,
      rain_total: 0, dht_ok: currentFault, dht_fault: !currentFault,
    });
    assert.equal(saved.length, 1);
    assert.equal(saved[0].recorded_at, new Date((nowSec - 15) * 1000).toISOString());
    assert.equal(live.length, 0);
    assert.equal(checked.length, 0);

    // Firmware timestamps only have second precision; a current sample in the same second is valid.
    await send('telemetry', {
      boot_id: 'boot-1', sequence: 2, sample_id: 'station:boot-1:2',
      timestamp: nowSec, temp: 31, humi: 61, wind_speed: 1, rain_rate: 0,
      rain_total: 0, dht_ok: !currentFault, dht_fault: currentFault,
    });
    assert.equal(saved.length, 2);
    assert.equal(live.length, 1);
    assert.equal(live[0].sequence, 2);
    assert.equal(checked.length, 1);
    assert.equal(checked[0].options.dhtFault, currentFault);
    assert.equal(checked[0].options.observedAt, new Date(nowSec * 1000).toISOString());
  }
});

test('P07 uses persisted online status time after backend restart without mistaking later LWT arrival for status time', async () => {
  const nowSec = Math.floor(Date.now() / 1000);
  const onlineSec = nowSec - 20;
  const live = [];
  const checked = [];
  const mqtt = new MqttService(
    { get(key) { return key === 'auth.v2CutoverEnabled' ? true : undefined; } },
    {
      async getStationAvailability() {
        return {
          status: 'online', boot_id: 'boot-1', boot_counter: 1, status_seq: 2,
          sensor_ok: true, dht_fault: false,
          last_seen_at: new Date((onlineSec + 10) * 1000).toISOString(),
          online_status_observed_at: new Date(onlineSec * 1000).toISOString(),
        };
      },
    },
    { broadcastTelemetry(t) { live.push(t); } },
    { async checkAndAlert(t) { checked.push(t); } },
  );
  const send = (sequence, timestamp, dhtFault) => mqtt.handleMessage(
    'adht/weather/station/telemetry',
    Buffer.from(JSON.stringify({
      device_id: 'station', boot_id: 'boot-1', sequence,
      sample_id: `station:boot-1:${sequence}`, timestamp,
      temp: 30, humi: 60, wind_speed: 1, rain_rate: 0, rain_total: 0,
      dht_ok: !dhtFault, dht_fault: dhtFault,
    })),
  );
  await send(1, onlineSec - 15, true);
  assert.equal(live.length, 0);
  assert.equal(checked.length, 0);
  // This sample is after online status but before the later LWT arrival recorded in last_seen_at.
  await send(2, onlineSec + 5, false);
  assert.equal(live.length, 1);
  assert.equal(checked.length, 1);
});
