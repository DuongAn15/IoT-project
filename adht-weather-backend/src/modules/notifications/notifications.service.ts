import { BadRequestException, Injectable, Logger, OnModuleDestroy, Optional, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'crypto';
import { App, cert, deleteApp, getApps, initializeApp, ServiceAccount } from 'firebase-admin/app';
import { getMessaging, Messaging } from 'firebase-admin/messaging';
import type { AppConfig } from '../../config/configuration.interface';
import { SupabaseService } from '../database/supabase.service';
import type { CreateTelemetryDto } from '../telemetry/dto/create-telemetry.dto';

type AlertTelemetry = Pick<CreateTelemetryDto, 'device_id' | 'temp' | 'humi' | 'wind_speed' | 'rain_rate'>;
interface Alert {
  type: 'HIGH_TEMP' | 'LOW_TEMP' | 'HIGH_HUMIDITY' | 'STRONG_WIND' | 'HEAVY_RAIN' | 'SENSOR_FAULT';
  value: number;
  threshold: number;
  unit: string;
  title: string;
}
interface AlertCheckOptions {
  sensorOk?: boolean;
  dhtFault?: boolean;
  manageSensorFault?: boolean;
  source?: 'live' | 'v2';
  observedAt?: string;
  intervalStart?: string;
}
interface DeviceEventContext {
  currentAvailability?: {
    bootId?: string;
    sensorOk?: boolean;
    dhtFault?: boolean;
  };
}
interface StationAlertPolicy {
  tempMax: number;
  tempMin: number;
  humiMax: number;
  windMax: number;
  rainMax: number;
  autoWarning: boolean;
  cachedAt: number;
}
const FIREBASE_APP_NAME = 'adht-weather-notifications';
const ALERT_COOLDOWN_MS = 5 * 60 * 1000;
const POLICY_CACHE_TTL_MS = 15 * 1000;
const STATION_NAME_TIMEOUT_MS = 1500;

@Injectable()
export class NotificationsService implements OnModuleDestroy {
  private readonly logger = new Logger(NotificationsService.name);
  private readonly app: App;
  private readonly ownsApp: boolean;
  private readonly messaging: Messaging;
  private readonly topic: string;
  private readonly thresholds: AppConfig['thresholds'];
  private readonly alerts = new Map<string, { inFlight: boolean; sentAt?: number; source?: 'live' | 'v2' }>();
  private readonly policyCache = new Map<string, StationAlertPolicy>();
  private fcmSent = 0;
  private fcmFailed = 0;
  private lastFcmErrorAt: string | null = null;
  private alertEvaluationFailed = 0;
  private lastAlertEvaluationErrorAt: string | null = null;

  constructor(
    private readonly config: ConfigService,
    @Optional() private readonly supabaseService?: SupabaseService,
  ) {
    this.topic = this.config.getOrThrow<string>('firebase.alertTopic');
    this.thresholds = this.config.getOrThrow<AppConfig['thresholds']>('thresholds');
    if (!/^[a-zA-Z0-9\-_.~%]{1,900}$/.test(this.topic)) {
      throw new Error('Invalid FIREBASE_ALERT_TOPIC; use a topic name without /topics/');
    }
    if (Object.values(this.thresholds).some(value => !Number.isFinite(value))) {
      throw new Error('Invalid notification thresholds');
    }
    const existingApp = getApps().find(app => app.name === FIREBASE_APP_NAME);
    this.ownsApp = !existingApp;
    try {
      this.app = existingApp || initializeApp({
        credential: cert(this.loadCredentials()),
      }, FIREBASE_APP_NAME);
      this.messaging = getMessaging(this.app);
    } catch {
      throw new Error(
        'Unable to initialize Firebase Admin; check FIREBASE_CREDENTIALS_JSON / FIREBASE_CREDENTIALS_PATH and service account credentials',
      );
    }
    this.logger.log('Firebase Admin messaging initialized');
  }

  private async resolvePolicy(deviceId: string): Promise<StationAlertPolicy> {
    const now = Date.now();
    const cached = this.policyCache.get(deviceId);
    if (cached && now - cached.cachedAt < POLICY_CACHE_TTL_MS) {
      return cached;
    }

    const base: StationAlertPolicy = {
      tempMax: this.thresholds.tempMax,
      tempMin: this.thresholds.tempMin,
      humiMax: this.thresholds.humiMax,
      windMax: this.thresholds.windMax,
      rainMax: this.thresholds.rainMax,
      autoWarning: true,
      cachedAt: now,
    };

    if (typeof this.supabaseService?.getStationThresholds === 'function') {
      try {
        const override = await this.supabaseService.getStationThresholds(deviceId);
        if (override) {
          if (typeof override.temp_max === 'number') base.tempMax = override.temp_max;
          if (typeof override.temp_min === 'number') base.tempMin = override.temp_min;
          if (typeof override.humi_max === 'number') base.humiMax = override.humi_max;
          if (typeof override.wind_max === 'number') base.windMax = override.wind_max;
          if (typeof override.rain_max === 'number') base.rainMax = override.rain_max;
          if (typeof override.auto_warning === 'boolean') base.autoWarning = override.auto_warning;
        }
      } catch {
        // Fallback to default thresholds when policy lookup fails.
      }
    }

    this.policyCache.set(deviceId, base);
    return base;
  }

  async checkAndAlert(telemetry: AlertTelemetry, options?: AlertCheckOptions): Promise<void> {
    if (!telemetry?.device_id?.trim() ||
      [telemetry.temp, telemetry.humi, telemetry.wind_speed, telemetry.rain_rate].some(value => !Number.isFinite(value))) {
      this.logger.warn('Skipped notification checks: invalid telemetry');
      return;
    }

    const deviceId = telemetry.device_id.trim();
    const policy = await this.resolvePolicy(deviceId);
    const dhtHealthy = options?.sensorOk !== false && options?.dhtFault !== true;

    const candidates: Array<Alert & { active: boolean }> = [
      ...(options?.manageSensorFault === false
        ? []
        : [{ type: 'SENSOR_FAULT' as const, active: !dhtHealthy, value: 0, threshold: 0, unit: '', title: 'Lỗi cảm biến trạm' }]),
      { type: 'HIGH_TEMP', active: policy.autoWarning && dhtHealthy && telemetry.temp >= policy.tempMax, value: telemetry.temp, threshold: policy.tempMax, unit: '°C', title: 'Cảnh báo nhiệt độ cao' },
      { type: 'LOW_TEMP', active: policy.autoWarning && dhtHealthy && telemetry.temp <= policy.tempMin, value: telemetry.temp, threshold: policy.tempMin, unit: '°C', title: 'Cảnh báo nhiệt độ thấp' },
      { type: 'HIGH_HUMIDITY', active: policy.autoWarning && dhtHealthy && telemetry.humi >= policy.humiMax, value: telemetry.humi, threshold: policy.humiMax, unit: '%', title: 'Cảnh báo độ ẩm cao' },
      { type: 'STRONG_WIND', active: policy.autoWarning && telemetry.wind_speed >= policy.windMax, value: telemetry.wind_speed, threshold: policy.windMax, unit: 'm/s', title: 'Cảnh báo gió mạnh' },
      { type: 'HEAVY_RAIN', active: policy.autoWarning && telemetry.rain_rate >= policy.rainMax, value: telemetry.rain_rate, threshold: policy.rainMax, unit: 'mm/h', title: 'Cảnh báo mưa lớn' },
    ];
    const now = Date.now();
    for (const [key, state] of this.alerts) {
      if (!state.inFlight && state.sentAt !== undefined && now - state.sentAt >= ALERT_COOLDOWN_MS) this.alerts.delete(key);
    }

    const source = options?.source ?? 'live';
    await Promise.all(
      candidates.map(async (alert) => {
        // Numeric alerts use Postgres as the source of truth across backend restarts.
        // SENSOR_FAULT continues to use its event/status transition path.
        if (alert.type !== 'SENSOR_FAULT' &&
            typeof this.supabaseService?.evaluateNumericAlert === 'function') {
          if (!options?.observedAt || (source === 'v2' && !options.intervalStart)) return;
          const claimToken = alert.active ? randomUUID() : undefined;
          let decision: Awaited<ReturnType<SupabaseService['evaluateNumericAlert']>>;
          try {
            decision = await this.supabaseService.evaluateNumericAlert({
              deviceId, alertType: alert.type, source, active: alert.active,
              observedAt: options.observedAt, intervalStart: options.intervalStart,
              cooldownSec: Math.floor(ALERT_COOLDOWN_MS / 1000), claimToken,
            });
          } catch {
            this.alertEvaluationFailed++;
            this.lastAlertEvaluationErrorAt = new Date().toISOString();
            this.logger.warn('Numeric alert evaluation failed');
            return;
          }
          if (decision === 'cleared') this.alerts.delete(`${deviceId}:${alert.type}`);
          if (decision === 'send' && claimToken) {
            await this.sendAlert(deviceId, alert, undefined, source, claimToken);
          }
          return;
        }
        if (!alert.active) {
          const key = `${deviceId}:${alert.type}`;
          const existing = this.alerts.get(key);
          if (source === 'live' || existing?.source === 'v2') {
            this.alerts.delete(key);
            if (typeof this.supabaseService?.claimAlertDelivery === 'function') {
              await this.supabaseService.claimAlertDelivery({
                deviceId,
                alertType: alert.type,
                active: false,
              });
            }
          }
          return;
        }
        await this.sendAlert(deviceId, alert, undefined, source);
      }),
    );
  }

  async handleDeviceEvent(
    deviceId: string,
    event: Record<string, unknown>,
    context?: DeviceEventContext,
  ): Promise<void> {
    const eventType = typeof event?.type === 'string' ? event.type : '';
    const eventId = typeof event?.event_id === 'string' ? event.event_id : undefined;
    const active = event?.active === true;

    if (eventType === 'SENSOR_FAULT' || eventType === 'SENSOR_RECOVERED') {
      const isFault = eventType === 'SENSOR_FAULT' && active;
      let availability = context?.currentAvailability;
      if (!availability && typeof this.supabaseService?.getStationAvailability === 'function') {
        const row = await this.supabaseService.getStationAvailability(deviceId);
        if (row) {
          availability = { bootId: row.boot_id, sensorOk: row.sensor_ok, dhtFault: row.dht_fault };
        }
      }
      const eventBootId = typeof event?.boot_id === 'string' ? event.boot_id.trim() : '';
      if (availability?.bootId && eventBootId && eventBootId !== availability.bootId) return;

      if (!isFault) {
        // Replayed recovery events must not clear an active fault (including after backend restart).
        if (!availability || availability.sensorOk === false || availability.dhtFault === true) return;
        this.alerts.delete(`${deviceId}:SENSOR_FAULT`);
        if (typeof this.supabaseService?.claimAlertDelivery === 'function') {
          await this.supabaseService.claimAlertDelivery({
            deviceId,
            alertType: 'SENSOR_FAULT',
            active: false,
            eventId,
          });
        }
        return;
      }
      if (availability) {
        if (availability.sensorOk !== false && availability.dhtFault !== true) {
          return;
        }
      }

      await this.sendAlert(
        deviceId,
        { type: 'SENSOR_FAULT', value: 0, threshold: 0, unit: '', title: 'Lỗi cảm biến trạm' },
        eventId,
      );
    }
  }

  async sendPushNotification(title: string, body: string, data?: Record<string, string>): Promise<void> {
    try {
      await this.messaging.send({ topic: this.topic, notification: { title, body }, ...(data ? { data } : {}) });
      this.fcmSent++;
    } catch {
      this.fcmFailed++;
      this.lastFcmErrorAt = new Date().toISOString();
      this.logger.error('Failed to send FCM topic notification');
      throw new ServiceUnavailableException('Unable to send push notification');
    }
  }

  getMetrics() {
    return {
      fcm_sent: this.fcmSent,
      fcm_failed: this.fcmFailed,
      last_fcm_error_at: this.lastFcmErrorAt,
      alert_evaluation_failed: this.alertEvaluationFailed,
      last_alert_evaluation_error_at: this.lastAlertEvaluationErrorAt,
    };
  }

  async registerToken(token: string): Promise<{ status: 'success'; message: string }> {
    if (typeof token !== 'string' || !token.trim()) throw new BadRequestException('FCM token is required');
    try {
      const result = await this.messaging.subscribeToTopic([token], this.topic);
      if (result.failureCount || result.successCount !== 1) {
        const invalidToken = result.errors.some(({ error }) =>
          ['messaging/invalid-registration-token', 'messaging/registration-token-not-registered', 'messaging/invalid-argument'].includes(error.code));
        if (invalidToken) throw new BadRequestException('Invalid or expired FCM token');
        throw new ServiceUnavailableException('Unable to subscribe FCM token');
      }
      return { status: 'success', message: 'FCM token subscribed to alert topic' };
    } catch (error: unknown) {
      this.logger.error('Failed to register FCM token');
      if (error instanceof BadRequestException || error instanceof ServiceUnavailableException) throw error;
      throw new ServiceUnavailableException('Unable to subscribe FCM token');
    }
  }

  private async getAlertStationName(deviceId: string): Promise<string | undefined> {
    try {
      const station = await this.supabaseService?.getDevice?.(
        deviceId,
        AbortSignal.timeout(STATION_NAME_TIMEOUT_MS),
      );
      const name = station?.name?.trim();
      return name && name !== deviceId ? name : undefined;
    } catch {
      // Tên trạm chỉ dùng để hiển thị. Vẫn gửi cảnh báo khi không tra được tên.
      return undefined;
    }
  }

  private async sendAlert(
    deviceId: string,
    alert: Alert,
    eventId?: string,
    source: 'live' | 'v2' = 'live',
    preclaimedToken?: string,
  ): Promise<void> {
    const key = `${deviceId}:${alert.type}`;
    const state = this.alerts.get(key);
    if (!preclaimedToken && (state?.inFlight || (state?.sentAt !== undefined && Date.now() - state.sentAt < ALERT_COOLDOWN_MS))) return;

    const claimToken = preclaimedToken ?? randomUUID();
    if (!preclaimedToken && typeof this.supabaseService?.claimAlertDelivery === 'function') {
      const claimed = await this.supabaseService.claimAlertDelivery({
        deviceId,
        alertType: alert.type,
        active: true,
        cooldownSec: Math.floor(ALERT_COOLDOWN_MS / 1000),
        eventId,
        claimToken,
      });
      if (!claimed) return;
    }

    this.alerts.set(key, { inFlight: true, source });
    try {
      const stationName = await this.getAlertStationName(deviceId);
      const title = stationName ? `${alert.title} · ${stationName}` : alert.title;
      const body = alert.type === 'SENSOR_FAULT'
        ? 'Cảm biến DHT đang gặp sự cố hoặc dữ liệu không hợp lệ.'
        : `${alert.value} ${alert.unit} · Ngưỡng ${alert.threshold} ${alert.unit}`;
      await this.sendPushNotification(title, body, {
        device_id: deviceId,
        ...(stationName ? { station_name: stationName } : {}),
        alert_type: alert.type,
        value: String(alert.value),
        threshold: String(alert.threshold),
      });
      this.alerts.set(key, { inFlight: false, sentAt: Date.now(), source });
    } catch {
      // Failed sends must roll back DB cooldown & RAM so retries can proceed immediately.
      this.alerts.delete(key);
      if (typeof this.supabaseService?.releaseAlertDelivery === 'function') {
        try {
          await this.supabaseService.releaseAlertDelivery(deviceId, alert.type, claimToken);
        } catch {
          // Ignore rollback error; must not fail telemetry ingestion.
        }
      }
    }
  }

  async onModuleDestroy(): Promise<void> {
    this.alerts.clear();
    if (this.ownsApp) await deleteApp(this.app);
  }

  /**
   * Lấy credential cho Firebase Admin:
   * - Cloud (Render...): không mount được file → đọc FIREBASE_CREDENTIALS_JSON (JSON thô hoặc base64).
   * - Local: không có biến trên → dùng đường dẫn file FIREBASE_CREDENTIALS_PATH như trước.
   */
  private loadCredentials(): string | ServiceAccount {
    const raw = this.config.get<string>('firebase.credentialsJson')?.trim();
    if (!raw) return this.config.getOrThrow<string>('firebase.credentialsPath');
    // JSON hợp lệ luôn bắt đầu bằng '{'; ngược lại coi là base64 (tránh lỗi xuống dòng của private_key khi dán vào ô env).
    const json = raw.startsWith('{') ? raw : Buffer.from(raw, 'base64').toString('utf8');
    return JSON.parse(json) as ServiceAccount;
  }
}
