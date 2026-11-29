const { test } = require('node:test');
const assert = require('node:assert/strict');
const { NotificationsService } = require('../dist/modules/notifications/notifications.service');
const { SupabaseService } = require('../dist/modules/database/supabase.service');

const normal = { device_id: 'station', temp: 25, humi: 60, wind_speed: 2, rain_rate: 0 };
const hot = { ...normal, temp: 40 };
const thresholds = { tempMax: 38, tempMin: 10, humiMax: 90, windMax: 15, rainMax: 30 };

function notificationService(db, sent) {
  const service = Object.create(NotificationsService.prototype);
  service.supabaseService = db;
  service.thresholds = thresholds;
  service.policyCache = new Map();
  service.alerts = new Map();
  service.logger = { warn() {}, error() {} };
  service.alertEvaluationFailed = 0;
  service.lastAlertEvaluationErrorAt = null;
  service.sendPushNotification = async (_title, _body, data) => { sent.push(data); };
  return service;
}

test('numeric alerts use durable decisions across service restart and pass the v2 window', async () => {
  const sent = [];
  const active = new Set();
  const calls = [];
  const db = {
    async evaluateNumericAlert(args) {
      calls.push(args);
      const key = `${args.deviceId}:${args.alertType}`;
      if (!args.active) {
        const wasActive = active.delete(key);
        return wasActive ? 'cleared' : 'updated_no_send';
      }
      if (active.has(key)) return 'updated_no_send';
      active.add(key);
      return 'send';
    },
  };
  const first = notificationService(db, sent);
  await first.checkAndAlert(hot, { source: 'v2', observedAt: '2026-11-29T00:01:00Z', intervalStart: '2026-11-29T00:00:00Z', manageSensorFault: false });
  assert.equal(sent.length, 1);
  assert.equal(calls.find(c => c.alertType === 'HIGH_TEMP').intervalStart, '2026-11-29T00:00:00Z');
  assert.ok(calls.find(c => c.alertType === 'HIGH_TEMP').claimToken);

  // New service instance simulates a backend restart; DB state still exists.
  const second = notificationService(db, sent);
  await second.checkAndAlert(normal, { source: 'v2', observedAt: '2026-11-29T00:02:00Z', intervalStart: '2026-11-29T00:01:00Z', manageSensorFault: false });
  await second.checkAndAlert(hot, { source: 'v2', observedAt: '2026-11-29T00:03:00Z', intervalStart: '2026-11-29T00:02:00Z', manageSensorFault: false });
  assert.equal(sent.length, 2);
  assert.deepEqual(sent.map(m => m.alert_type), ['HIGH_TEMP', 'HIGH_TEMP']);
});

test('missing source timestamp fails closed for numeric alerts; RPC failure is observable', async () => {
  const sent = [];
  let called = 0;
  const db = {
    async evaluateNumericAlert() { called++; throw new Error('private DB detail'); },
  };
  const service = notificationService(db, sent);
  await service.checkAndAlert(hot, { source: 'live', manageSensorFault: false });
  await service.checkAndAlert(hot, { source: 'v2', observedAt: '2026-11-29T00:01:00Z', manageSensorFault: false });
  assert.equal(called, 0);
  await service.checkAndAlert(hot, { source: 'live', observedAt: '2026-11-29T00:01:00Z', manageSensorFault: false });
  assert.equal(called, 5);
  assert.equal(sent.length, 0);
  assert.equal(service.getMetrics().alert_evaluation_failed, 5);
  assert.ok(service.getMetrics().last_alert_evaluation_error_at);
});

test('FCM failure releases only the claimed token and allows the next sample to retry', async () => {
  const releases = [];
  const sent = [];
  const db = {
    async evaluateNumericAlert(args) { return args.alertType === 'HIGH_TEMP' && args.active ? 'send' : 'updated_no_send'; },
    async releaseAlertDelivery(...args) { releases.push(args); },
  };
  const service = notificationService(db, sent);
  service.sendPushNotification = async () => { throw new Error('FCM unavailable'); };
  await service.checkAndAlert(hot, { source: 'live', observedAt: '2026-11-29T00:01:00Z', manageSensorFault: false });
  assert.equal(releases.length, 1);
  assert.equal(releases[0][1], 'HIGH_TEMP');
  assert.ok(releases[0][2]);
  service.sendPushNotification = async (_title, _body, data) => { sent.push(data); };
  await service.checkAndAlert(hot, { source: 'live', observedAt: '2026-11-29T00:01:05Z', manageSensorFault: false });
  assert.deepEqual(sent.map(m => m.alert_type), ['HIGH_TEMP']);
});

test('Supabase adapter passes RPC arguments and rejects unknown or failed decisions', async () => {
  const service = Object.create(SupabaseService.prototype);
  const calls = [];
  service.client = { rpc: async (...args) => { calls.push(args); return { data: 'ignored_overlap', error: null }; } };
  service.logger = { warn() {} };
  const args = { deviceId: 'station', alertType: 'HIGH_TEMP', source: 'v2', active: false,
    observedAt: '2026-11-29T00:01:00Z', intervalStart: '2026-11-29T00:00:00Z' };
  assert.equal(await service.evaluateNumericAlert(args), 'ignored_overlap');
  assert.deepEqual(calls[0], ['evaluate_numeric_alert', {
    p_device: 'station', p_alert_type: 'HIGH_TEMP', p_source: 'v2', p_active: false,
    p_observed_at: args.observedAt, p_interval_start: args.intervalStart,
    p_cooldown_sec: 300, p_claim_token: null,
  }]);
  service.client.rpc = async () => ({ data: 'unexpected', error: null });
  await assert.rejects(service.evaluateNumericAlert(args), error => error.getStatus() === 503);
  service.client.rpc = async () => ({ data: null, error: { code: '08006' } });
  await assert.rejects(service.evaluateNumericAlert(args), error => error.getStatus() === 503);
});
