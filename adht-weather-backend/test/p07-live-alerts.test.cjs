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
  // Stale old boot LWT ignored
  await mqtt.handleMessage('adht/weather/adht_weather_01/status', Buffer.from(JSON.stringify({
    device_id: 'adht_weather_01',
    boot_id: 'boot-1',
    status_seq: 99,
    status: 'offline',
    observed_at: '2026-11-28T09:59:00Z',
  })));
  assert.equal(statusBroadcasts.length, 1);
  assert.equal(statusBroadcasts[0].data.status, 'online');

  // Active boot LWT (no status_seq) must mark the station offline
  await mqtt.handleMessage('adht/weather/adht_weather_01/status', Buffer.from(JSON.stringify({
    device_id: 'adht_weather_01',
    boot_id: 'boot-2',
    status: 'offline',
    observed_at: '2026-11-28T10:01:00Z',
  })));
  assert.equal(statusBroadcasts.length, 2);
  assert.equal(statusBroadcasts[1].data.status, 'offline');

  // Out-of-order older telemetry does not overwrite newer WS current
  await mqtt.handleMessage('adht/weather/adht_weather_01/telemetry', Buffer.from(JSON.stringify({
    device_id: 'adht_weather_01',
    temp: 30, humi: 70, rain_rate: 0, rain_total: 0, wind_speed: 2,
    timestamp: 2000,
    dht_ok: false,
  })));
  await mqtt.handleMessage('adht/weather/adht_weather_01/telemetry', Buffer.from(JSON.stringify({
    device_id: 'adht_weather_01',
    temp: 28, humi: 65, rain_rate: 0, rain_total: 0, wind_speed: 1,
    timestamp: 1000,
  })));
  assert.equal(telemetryBroadcasts.length, 1);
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
  } finally {
    await svc.onModuleDestroy();
  }
});
