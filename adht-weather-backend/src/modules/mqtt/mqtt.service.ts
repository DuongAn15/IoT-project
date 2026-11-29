import { Injectable, Logger, OnModuleInit, OnModuleDestroy, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'fs';
import { dirname } from 'path';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { connect, MqttClient } from 'mqtt';
import { CreateTelemetryDto } from '../telemetry/dto/create-telemetry.dto';
import {
  MAX_V2_PAYLOAD_BYTES,
  validateAndDeriveMinuteLogV2,
  V2ErrorCode,
} from '../telemetry/minute-log-v2';
import { SupabaseService } from '../database/supabase.service';
import { TelemetryGateway } from '../websocket/telemetry.gateway';
import { LiveLeasePayload, LiveLeaseService } from '../websocket/live-lease.service';
import { NotificationsService } from '../notifications/notifications.service';
import type { SendCommandDto } from '../devices/dto/send-command.dto';
import type { UpdateConfigDto } from '../devices/dto/update-config.dto';

interface QueuedMqttMessage {
  topic: string;
  payload: Buffer;
}

export interface V2IngestResult {
  status: 'persisted' | 'duplicate' | 'rejected';
  errorCode?: V2ErrorCode;
  retryable?: boolean;
}

@Injectable()
export class MqttService implements OnModuleInit, OnModuleDestroy {
  private static readonly MAX_QUEUE_SIZE = 200;
  private static readonly MAX_CONCURRENCY = 4;
  private static readonly MAX_DEDUP_KEYS = 1000;
  private static readonly MAX_V2_DEDUP_KEYS = 2000;
  private static readonly MAX_TELEMETRY_ALERT_AGE_MS = 120_000;
  private static readonly MAX_TELEMETRY_FUTURE_SKEW_MS = 60_000;

  private readonly logger = new Logger(MqttService.name);
  private client?: MqttClient;
  public isConnected = false;
  public isSubscribed = false;

  private readonly metrics = {
    v1: { received: 0, valid: 0, committed: 0, duplicate: 0, rejected: 0, failed: 0 },
    v2: { received: 0, valid: 0, committed: 0, duplicate: 0, rejected: 0, failed: 0 },
    droppedQueueFull: 0,
    availabilityRpcFailed: 0,
    availabilityReadFailed: 0,
    lastIngestAt: null as string | null,
    lastErrorAt: null as string | null,
  };

  private readonly messageQueue: QueuedMqttMessage[] = [];
  private readonly activeDeviceWorkers = new Set<string>();
  private activeWorkers = 0;
  private readonly persistedSamples = new Set<string>();
  private readonly persistedOrder: string[] = [];
  private readonly liveProcessedSamples = new Set<string>();
  private readonly liveProcessedOrder: string[] = [];
  private readonly inFlightSamples = new Set<string>();
  private readonly pendingOtherBootTelemetryByDevice = new Map<string, {
    bootId: string;
    telemetry: CreateTelemetryDto;
    observedMs: number;
    sensorOk: boolean;
    dhtFault: boolean;
  }>();
  private readonly v2LogHashes = new Map<string, string>();
  private readonly v2DedupFile?: string;
  private readonly availabilityByDevice = new Map<string, {
    bootId?: string;
    bootCounter?: number;
    statusSeq: number;
    lastSeenMs: number;
    statusObservedMs?: number;
    status: 'online' | 'offline';
    sensorOk?: boolean;
    dhtFault?: boolean;
  }>();
  private readonly latestObservedMsByDevice = new Map<string, number>();
  private readonly latestV2ObservedMsByDevice = new Map<string, number>();
  private readonly latestTelemetrySeqByDevice = new Map<string, { bootId: string; sequence: number }>();

  constructor(
    private readonly config: ConfigService,
    private readonly supabaseService: SupabaseService,
    private readonly telemetryGateway: TelemetryGateway,
    private readonly notificationsService: NotificationsService,
    @Optional() private readonly liveLeaseService?: LiveLeaseService,
  ) {
    this.v2DedupFile = this.config?.get?.<string>('auth.v2DedupFile');
    this.loadV2DedupJournal();
    this.liveLeaseService?.setPublishHandler((deviceId, payload) =>
      this.publishLiveLease(deviceId, payload));
  }

  onModuleInit() {
    this.client = connect({
      protocol: this.config.getOrThrow<boolean>('mqtt.useTls') ? 'mqtts' : 'mqtt',
      host: this.config.getOrThrow<string>('mqtt.host'),
      port: this.config.getOrThrow<number>('mqtt.port'),
      username: this.config.getOrThrow<string>('mqtt.username'),
      password: this.config.get<string>('mqtt.password'),
      clientId: this.config.getOrThrow<string>('mqtt.clientId'),
      rejectUnauthorized: true,
      reconnectPeriod: 5000,
      connectTimeout: 30000,
      clean: false,
      resubscribe: true,
    });

    this.client.on('connect', () => {
      this.isConnected = true;
      this.logger.log('Connected to MQTT broker');
      this.client.subscribe(
        [
          'adht/weather/+/telemetry',
          'adht/weather/+/telemetry/log',
          'adht/weather/+/ack',
          'adht/weather/+/status',
          'adht/weather/+/events',
          'adht/weather/status',
        ],
        { qos: 1 },
        (error, granted) => {
          if (error || !granted?.length || granted.some((subscription) => subscription.qos === 128)) {
            this.isSubscribed = false;
            this.logger.error('MQTT subscribe failed; check broker permissions');
            return;
          }
          this.isSubscribed = true;
          this.logger.log('Subscribed to telemetry (v1/v2), ACK, and status topics');
          this.brokerConnectHandler?.();
          void this.liveLeaseService?.republishActiveLeases();
        },
      );
    });

    this.client.on('message', (topic, payload) => {
      this.enqueueMessage(topic, payload);
    });
    this.client.on('error', (error) => {
      this.metrics.lastErrorAt = new Date().toISOString();
      this.logger.error(`MQTT error: ${error.message}`);
    });
    this.client.on('offline', () => {
      this.isConnected = false;
      this.isSubscribed = false;
    });
    this.client.on('close', () => {
      this.isConnected = false;
      this.isSubscribed = false;
    });
    this.client.on('reconnect', () => {
      this.logger.log('Reconnecting to MQTT broker');
    });
  }

  async onModuleDestroy(): Promise<void> {
    this.isConnected = false;
    this.isSubscribed = false;
    if (this.client) {
      await this.client.endAsync(true);
    }
  }

  enqueueMessage(topic: string, payload: Buffer): boolean {
    if (this.messageQueue.length >= MqttService.MAX_QUEUE_SIZE) {
      this.metrics.droppedQueueFull++;
      this.logger.warn('MQTT ingestion queue full; dropping incoming message');
      return false;
    }
    this.messageQueue.push({ topic, payload });
    this.drainQueue();
    return true;
  }

  getObservabilitySnapshot() {
    return {
      mqtt_connected: this.isConnected,
      mqtt_subscribed: this.isSubscribed,
      queue_depth: this.messageQueue.length,
      active_workers: this.activeWorkers,
      active_devices: this.activeDeviceWorkers.size,
      ingest: {
        v1: { ...this.metrics.v1 },
        v2: { ...this.metrics.v2 },
        dropped_queue_full: this.metrics.droppedQueueFull,
        availability_rpc_failed: this.metrics.availabilityRpcFailed,
        availability_read_failed: this.metrics.availabilityReadFailed,
        last_ingest_at: this.metrics.lastIngestAt,
        last_error_at: this.metrics.lastErrorAt,
      },
      stations: Object.fromEntries(
        [...new Set([
          ...this.availabilityByDevice.keys(),
          ...this.latestObservedMsByDevice.keys(),
          ...this.latestV2ObservedMsByDevice.keys(),
        ])].map((id) => {
          const a = this.availabilityByDevice.get(id);
          const liveMs = this.latestObservedMsByDevice.get(id) ?? 0;
          const v2Ms = this.latestV2ObservedMsByDevice.get(id) ?? 0;
          const maxMs = Math.max(liveMs, v2Ms);
          return [
            id,
            {
              status: a?.status ?? 'unknown',
              sensor_ok: a?.sensorOk ?? true,
              dht_fault: a?.dhtFault ?? false,
              last_seen_at: a?.lastSeenMs ? new Date(a.lastSeenMs).toISOString() : null,
              latest_observed_at: maxMs > 0 ? new Date(maxMs).toISOString() : null,
              latest_live_observed_at: liveMs > 0 ? new Date(liveMs).toISOString() : null,
              latest_history_observed_at: v2Ms > 0 ? new Date(v2Ms).toISOString() : null,
            },
          ];
        }),
      ),
    };
  }

  private extractDeviceQueueKey(topic: string): string {
    const match = /^adht\/weather\/([^/]+)\/(?:telemetry|status|events|ack)(?:\/log)?$/.exec(topic);
    return match ? `dev:${match[1]}` : `topic:${topic}`;
  }

  private drainQueue(): void {
    while (this.activeWorkers < MqttService.MAX_CONCURRENCY && this.messageQueue.length > 0) {
      const idx = this.messageQueue.findIndex(
        (item) => !this.activeDeviceWorkers.has(this.extractDeviceQueueKey(item.topic)),
      );
      if (idx === -1) break;
      const [next] = this.messageQueue.splice(idx, 1);
      const deviceKey = this.extractDeviceQueueKey(next.topic);
      this.activeDeviceWorkers.add(deviceKey);
      this.activeWorkers++;
      void this.handleMessage(next.topic, next.payload)
        .catch(() => {
          this.logger.error('Failed to process MQTT message');
        })
        .finally(() => {
          this.activeDeviceWorkers.delete(deviceKey);
          this.activeWorkers--;
          this.drainQueue();
        });
    }
  }

  private getDedupKey(telemetry: CreateTelemetryDto): string | null {
    if (telemetry.sample_id?.trim()) {
      return `sample:${telemetry.device_id}:${telemetry.sample_id.trim()}`;
    }
    if (telemetry.boot_id?.trim() && telemetry.sequence !== undefined) {
      return `seq:${telemetry.device_id}:${telemetry.boot_id.trim()}:${telemetry.sequence}`;
    }
    if (telemetry.timestamp !== undefined) {
      return `ts:${telemetry.device_id}:${telemetry.timestamp}`;
    }
    return null;
  }

  private hasProcessedOrInFlightSample(key: string): boolean {
    return this.inFlightSamples.has(key) ||
      this.liveProcessedSamples.has(key);
  }

  private recordBoundedKey(set: Set<string>, order: string[], key: string): void {
    if (set.has(key)) {
      return;
    }
    set.add(key);
    order.push(key);
    if (order.length > MqttService.MAX_DEDUP_KEYS) {
      const oldest = order.shift();
      if (oldest) {
        set.delete(oldest);
      }
    }
  }

  private loadV2DedupJournal(): void {
    if (!this.v2DedupFile || !existsSync(this.v2DedupFile)) return;
    try {
      const lines = readFileSync(this.v2DedupFile, 'utf8').split('\n');
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        const parsed = JSON.parse(trimmed) as { key?: string; hash?: string };
        if (parsed.key && parsed.hash) {
          this.setV2HashInMemory(parsed.key, parsed.hash);
        }
      }
    } catch {
      this.logger.warn('Failed to load v2 dedup journal; starting with empty in-memory map');
    }
  }

  private setV2HashInMemory(identityKey: string, payloadHash: string): void {
    this.v2LogHashes.set(identityKey, payloadHash);
    if (this.v2LogHashes.size > MqttService.MAX_V2_DEDUP_KEYS) {
      const oldestKey = this.v2LogHashes.keys().next().value;
      if (oldestKey) {
        this.v2LogHashes.delete(oldestKey);
      }
    }
  }

  private recordV2Hash(identityKey: string, payloadHash: string): void {
    this.setV2HashInMemory(identityKey, payloadHash);
    if (this.v2DedupFile) {
      try {
        mkdirSync(dirname(this.v2DedupFile), { recursive: true });
        appendFileSync(
          this.v2DedupFile,
          `${JSON.stringify({ key: identityKey, hash: payloadHash })}\n`,
        );
      } catch {
        this.logger.warn('Failed to append to v2 dedup journal');
      }
    }
  }

  async processMinuteLogV2(topicDeviceId: string, raw: unknown): Promise<V2IngestResult> {
    this.metrics.v2.received++;
    const deployments = this.config?.get?.<Record<string, string>>('auth.deviceDeployments');
    const nodeEnv = this.config?.get?.<string>('nodeEnv') || process.env.NODE_ENV || 'development';
    const expectedDeploymentId = deployments?.[topicDeviceId];

    if (nodeEnv === 'production' && !expectedDeploymentId) {
      this.metrics.v2.rejected++;
      this.logger.warn(
        `Rejected MQTT v2 minute_log (identity_mismatch): no DEVICE_DEPLOYMENTS binding for ${topicDeviceId}`,
      );
      return {
        status: 'rejected',
        errorCode: 'identity_mismatch',
        retryable: false,
      };
    }

    const validated = validateAndDeriveMinuteLogV2(
      raw,
      topicDeviceId,
      new Date(),
      expectedDeploymentId,
    );
    if ('error' in validated) {
      this.metrics.v2.rejected++;
      this.logger.warn(
        `Rejected MQTT v2 minute_log (${validated.error.code}): ${validated.error.message}`,
      );
      return {
        status: 'rejected',
        errorCode: validated.error.code,
        retryable: validated.error.retryable,
      };
    }

    this.metrics.v2.valid++;
    const { record } = validated;
    const hasDbV2Persistence = typeof this.supabaseService.saveMinuteLogV2 === 'function';

    if (hasDbV2Persistence) {
      // Database unique constraint (weather_logs_v2) is the single source of truth.
      let dbResult: 'persisted' | 'duplicate' | 'conflict' | 'error';
      try {
        dbResult = await this.supabaseService.saveMinuteLogV2(record);
      } catch {
        this.metrics.v2.failed++;
        this.metrics.lastErrorAt = new Date().toISOString();
        this.logger.warn(`Failed to persist v2 minute_log ${record.identityKey}`);
        return { status: 'rejected', errorCode: 'storage_unavailable', retryable: true };
      }
      if (dbResult === 'duplicate') {
        this.metrics.v2.duplicate++;
        return { status: 'duplicate' };
      }
      if (dbResult === 'conflict') {
        this.metrics.v2.rejected++;
        this.logger.warn(
          `Conflict in DB on v2 minute_log identity ${record.identityKey}; keeping original record`,
        );
        return { status: 'rejected', errorCode: 'conflict', retryable: false };
      }
      if (dbResult === 'error') {
        this.metrics.v2.failed++;
        this.metrics.lastErrorAt = new Date().toISOString();
        this.logger.warn(`Failed to persist v2 minute_log ${record.identityKey}`);
        return { status: 'rejected', errorCode: 'storage_unavailable', retryable: true };
      }
    } else {
      const existingHash = this.v2LogHashes.get(record.identityKey);
      if (existingHash !== undefined) {
        if (existingHash === record.payloadHash) {
          this.metrics.v2.duplicate++;
          this.logger.debug(`Ignored duplicate v2 minute_log: ${record.identityKey}`);
          return { status: 'duplicate' };
        }
        this.metrics.v2.rejected++;
        this.logger.warn(
          `Conflict on v2 minute_log identity ${record.identityKey}; keeping original record`,
        );
        return { status: 'rejected', errorCode: 'conflict', retryable: false };
      }

      let saved = false;
      try {
        saved = await this.supabaseService.saveTelemetry({
          device_id: record.device_id,
          temp: record.temp,
          humi: record.humi,
          rain_rate: record.rain_rate,
          wind_speed: record.wind_speed,
          recorded_at: record.recorded_at,
        });
      } catch {
        saved = false;
      }

      if (!saved) {
        this.metrics.v2.failed++;
        this.metrics.lastErrorAt = new Date().toISOString();
        this.logger.warn(`Failed to persist v2 minute_log ${record.identityKey}`);
        return { status: 'rejected', errorCode: 'storage_unavailable', retryable: true };
      }
      this.recordV2Hash(record.identityKey, record.payloadHash);
    }

    this.metrics.v2.committed++;
    this.metrics.lastIngestAt = new Date().toISOString();
    const v2ObservedMs = Date.parse(record.recorded_at);
    const nowMs = Date.now();
    const prevV2ObservedMs = this.latestV2ObservedMsByDevice.get(record.device_id) ?? 0;
    if (Number.isFinite(v2ObservedMs) && v2ObservedMs > prevV2ObservedMs) {
      this.latestV2ObservedMsByDevice.set(record.device_id, v2ObservedMs);
    }

    let availability: Awaited<ReturnType<MqttService['ensureAvailabilityLoaded']>>;
    let availabilityReadFailed = false;
    try {
      availability = await this.ensureAvailabilityLoaded(record.device_id);
    } catch {
      availabilityReadFailed = true;
      this.metrics.availabilityReadFailed++;
      this.metrics.lastErrorAt = new Date().toISOString();
    }
    const isOtherBootV2 = Boolean(
      availability?.bootId && record.boot_id && availability.bootId !== record.boot_id,
    );
    const isOfflineBootV2 = availability?.status === 'offline' &&
      (!availability.bootId || !record.boot_id || availability.bootId === record.boot_id);
    const isBeforeOnlineStatusV2 = availability?.status === 'online' &&
      availability.statusObservedMs !== undefined &&
      (!availability.bootId || !record.boot_id || availability.bootId === record.boot_id) &&
      Math.floor(v2ObservedMs / 1000) < Math.floor(availability.statusObservedMs / 1000);

    const prevLiveObservedMs = this.latestObservedMsByDevice.get(record.device_id) ?? 0;
    const isFreshSyncedV2 =
      record.clock_quality === 'synchronized' &&
      Number.isFinite(v2ObservedMs) &&
      nowMs - v2ObservedMs <= MqttService.MAX_TELEMETRY_ALERT_AGE_MS &&
      v2ObservedMs - nowMs <= MqttService.MAX_TELEMETRY_FUTURE_SKEW_MS &&
      v2ObservedMs >= prevV2ObservedMs &&
      v2ObservedMs >= prevLiveObservedMs &&
      !availabilityReadFailed &&
      !isOtherBootV2 &&
      !isOfflineBootV2 &&
      !isBeforeOnlineStatusV2;
    if (isFreshSyncedV2) {
      const stationDhtFault = availability?.dhtFault === true || availability?.sensorOk === false;
      const dhtWindowHealthy = record.dht_valid_count > 0 && record.temp_count > 0 && record.humi_count > 0;
      const dhtHealthy = !stationDhtFault && dhtWindowHealthy;
      await this.notificationsService.checkAndAlert(
        {
          device_id: record.device_id,
          temp: record.temp,
          humi: record.humi,
          rain_rate: record.rain_rate,
          wind_speed: record.wind_speed,
        },
        { sensorOk: dhtHealthy, dhtFault: !dhtHealthy, manageSensorFault: false, source: 'v2',
          observedAt: record.recorded_at, intervalStart: record.interval_start },
      );
    }

    return { status: 'persisted' };
  }

  async handleMessage(topic: string, payload: Buffer): Promise<void> {
    const v1TelemetryTopic = /^adht\/weather\/([^/]+)\/telemetry$/.exec(topic);
    const v2MinuteLogTopic = /^adht\/weather\/([^/]+)\/telemetry\/log$/.exec(topic);
    const ackTopic = /^adht\/weather\/([^/]+)\/ack$/.exec(topic);
    const deviceStatusTopic = /^adht\/weather\/([^/]+)\/status$/.exec(topic);
    const deviceEventsTopic = /^adht\/weather\/([^/]+)\/events$/.exec(topic);
    if (!v1TelemetryTopic && !v2MinuteLogTopic && !ackTopic && !deviceStatusTopic && !deviceEventsTopic && topic !== 'adht/weather/status') return;

    if (payload.length > MAX_V2_PAYLOAD_BYTES) {
      if (v1TelemetryTopic) {
        this.metrics.v1.received++;
        this.metrics.v1.rejected++;
        this.metrics.lastErrorAt = new Date().toISOString();
      } else if (v2MinuteLogTopic) {
        this.metrics.v2.received++;
        this.metrics.v2.rejected++;
        this.metrics.lastErrorAt = new Date().toISOString();
      }
      this.logger.warn(`Ignored oversized MQTT payload (${payload.length} bytes) on ${topic}`);
      return;
    }

    let data: unknown;
    try {
      data = JSON.parse(payload.toString());
    } catch {
      if (v1TelemetryTopic) {
        this.metrics.v1.received++;
        this.metrics.v1.rejected++;
        this.metrics.lastErrorAt = new Date().toISOString();
      } else if (v2MinuteLogTopic) {
        this.metrics.v2.received++;
        this.metrics.v2.rejected++;
        this.metrics.lastErrorAt = new Date().toISOString();
      }
      this.logger.warn('Ignored MQTT message: invalid JSON');
      return;
    }
    if (typeof data !== 'object' || data === null || Array.isArray(data)) {
      if (v1TelemetryTopic) {
        this.metrics.v1.received++;
        this.metrics.v1.rejected++;
        this.metrics.lastErrorAt = new Date().toISOString();
      } else if (v2MinuteLogTopic) {
        this.metrics.v2.received++;
        this.metrics.v2.rejected++;
        this.metrics.lastErrorAt = new Date().toISOString();
      }
      this.logger.warn('Ignored MQTT message: expected a JSON object');
      return;
    }

    if (deviceStatusTopic || topic === 'adht/weather/status') {
      await this.processDeviceStatus(deviceStatusTopic?.[1], data as Record<string, unknown>);
      return;
    }

    if (deviceEventsTopic) {
      await this.processDeviceEvent(deviceEventsTopic[1], data as Record<string, unknown>);
      return;
    }

    if (v2MinuteLogTopic) {
      await this.processMinuteLogV2(v2MinuteLogTopic[1], data);
      return;
    }

    if (ackTopic) {
      this.deviceAckHandler?.(ackTopic[1], data as Record<string, unknown>);
      return;
    }

    const rawRecord = data as Record<string, unknown>;
    const sensorOk = rawRecord.sensor_ok !== false && rawRecord.dht_ok !== false;
    const dhtFault = rawRecord.dht_fault === true || rawRecord.dht_ok === false;
    const sanitizedInput = { ...rawRecord };
    delete sanitizedInput.sensor_ok;
    delete sanitizedInput.dht_ok;
    delete sanitizedInput.dht_fault;

    this.metrics.v1.received++;
    const telemetry = plainToInstance(CreateTelemetryDto, sanitizedInput);
    const errors = await validate(telemetry, { whitelist: true, forbidUnknownValues: true });
    if (errors.length || telemetry.device_id !== v1TelemetryTopic![1]) {
      this.metrics.v1.rejected++;
      this.logger.warn('Ignored MQTT telemetry: invalid fields or device ID mismatch');
      return;
    }

    await this.ingestTelemetryRecord(telemetry, sensorOk, dhtFault);
  }

  private async ingestTelemetryRecord(
    telemetry: CreateTelemetryDto,
    sensorOk: boolean,
    dhtFault: boolean,
  ): Promise<void> {
    const dedupKey = this.getDedupKey(telemetry);
    if (dedupKey && this.hasProcessedOrInFlightSample(dedupKey)) {
      this.metrics.v1.duplicate++;
      this.logger.debug(`Ignored duplicate MQTT telemetry: ${dedupKey}`);
      return;
    }
    const nowMs = Date.now();
    const hasTimestamp = typeof telemetry.timestamp === 'number' && Number.isFinite(telemetry.timestamp);
    const observedMs = hasTimestamp ? telemetry.timestamp! * 1000 : nowMs;
    const isWallClockTimestamp = hasTimestamp && telemetry.timestamp! >= 1_700_000_000;
    const isInvalidTimestamp = hasTimestamp && !isWallClockTimestamp;
    const isTooFarInFuture = isWallClockTimestamp && observedMs - nowMs > MqttService.MAX_TELEMETRY_FUTURE_SKEW_MS;
    if (isInvalidTimestamp || isTooFarInFuture) {
      this.metrics.v1.rejected++;
      return;
    }
    this.metrics.v1.valid++;
    if (dedupKey) {
      this.inFlightSamples.add(dedupKey);
    }

    try {
      this.logger.debug('Received valid MQTT telemetry');
      const prevObservedMs = this.latestObservedMsByDevice.get(telemetry.device_id) ?? 0;
      const isTooOld = isWallClockTimestamp && nowMs - observedMs > MqttService.MAX_TELEMETRY_ALERT_AGE_MS;

      const bootId = telemetry.boot_id?.trim();
      const hasSeq = typeof telemetry.sequence === 'number' && Number.isFinite(telemetry.sequence);
      const prevSeq = this.latestTelemetrySeqByDevice.get(telemetry.device_id);
      const isStaleSameBootSeq = Boolean(bootId && hasSeq && prevSeq && prevSeq.bootId === bootId && telemetry.sequence! <= prevSeq.sequence);

      const availability = await this.ensureAvailabilityLoaded(telemetry.device_id);
      const isOtherBootTelemetry = Boolean(
        availability?.bootId && bootId && availability.bootId !== bootId,
      );
      const isOfflineBootTelemetry = availability?.status === 'offline' &&
        (!availability.bootId || !bootId || availability.bootId === bootId);
      // Firmware timestamps have one-second precision. A sample from an earlier second than
      // the accepted online status is backlog, even when it is less than 120 seconds old.
      const isBeforeOnlineStatus = isWallClockTimestamp && availability?.status === 'online' &&
        availability.statusObservedMs !== undefined &&
        (!availability.bootId || !bootId || availability.bootId === bootId) &&
        Math.floor(observedMs / 1000) < Math.floor(availability.statusObservedMs / 1000);

      const isCurrentTelemetry =
        !isInvalidTimestamp &&
        !isTooOld &&
        !isTooFarInFuture &&
        !isStaleSameBootSeq &&
        !isOtherBootTelemetry &&
        !isOfflineBootTelemetry &&
        !isBeforeOnlineStatus &&
        observedMs >= prevObservedMs;
      const isHistoricalTelemetry =
        isWallClockTimestamp &&
        !isTooFarInFuture &&
        (isTooOld || isStaleSameBootSeq || isOtherBootTelemetry || isOfflineBootTelemetry || isBeforeOnlineStatus || observedMs < prevObservedMs);

      const v2CutoverEnabled = this.config?.get?.<boolean>('auth.v2CutoverEnabled') ?? false;
      const alreadyPersisted = Boolean(dedupKey && this.persistedSamples.has(dedupKey));
      if (!v2CutoverEnabled && !alreadyPersisted && (isCurrentTelemetry || isHistoricalTelemetry)) {
        const saved = await this.supabaseService.saveTelemetry({
          ...telemetry,
          ...(isWallClockTimestamp ? { recorded_at: new Date(observedMs).toISOString() } : {}),
        });
        if (!saved) {
          this.metrics.v1.failed++;
          this.metrics.lastErrorAt = new Date().toISOString();
          this.logger.warn(`Skipped broadcast/alert because persistence failed for ${telemetry.device_id}`);
          return;
        }
        this.metrics.v1.committed++;
        this.metrics.lastIngestAt = new Date().toISOString();
        if (dedupKey) {
          this.recordBoundedKey(this.persistedSamples, this.persistedOrder, dedupKey);
        }
      } else if (isInvalidTimestamp || isTooFarInFuture) {
        this.metrics.v1.rejected++;
      }

      if (isCurrentTelemetry) {
        if (dedupKey) {
          this.recordBoundedKey(this.liveProcessedSamples, this.liveProcessedOrder, dedupKey);
        }
        this.latestObservedMsByDevice.set(telemetry.device_id, observedMs);
        if (bootId && hasSeq) {
          this.latestTelemetrySeqByDevice.set(telemetry.device_id, { bootId, sequence: telemetry.sequence! });
        }
        this.telemetryGateway.broadcastTelemetry(telemetry);
        await this.notificationsService.checkAndAlert(telemetry, {
          sensorOk, dhtFault, source: 'live',
          observedAt: isWallClockTimestamp ? new Date(observedMs).toISOString() : undefined,
        });
      } else if (isOtherBootTelemetry && bootId && !isInvalidTimestamp && !isTooOld && !isTooFarInFuture) {
        // Telemetry for a new boot may arrive before its online status; hold the newest sample by sequence/observedMs.
        const existing = this.pendingOtherBootTelemetryByDevice.get(telemetry.device_id);
        const shouldReplace =
          !existing ||
          (existing.bootId === bootId
            ? (hasSeq && typeof existing.telemetry.sequence === 'number'
                ? telemetry.sequence! > existing.telemetry.sequence
                : observedMs >= existing.observedMs)
            : observedMs >= existing.observedMs);
        if (shouldReplace) {
          this.pendingOtherBootTelemetryByDevice.set(telemetry.device_id, {
            bootId,
            telemetry,
            observedMs,
            sensorOk,
            dhtFault,
          });
        }
      }
    } catch (err) {
      this.metrics.v1.failed++;
      this.metrics.lastErrorAt = new Date().toISOString();
      throw err;
    } finally {
      if (dedupKey) {
        this.inFlightSamples.delete(dedupKey);
      }
    }
  }

  private async ensureAvailabilityLoaded(deviceId: string) {
    const cached = this.availabilityByDevice.get(deviceId);
    if (cached) return cached;
    if (typeof this.supabaseService?.getStationAvailability !== 'function') return undefined;
    const row = await this.supabaseService.getStationAvailability(deviceId);
    if (!row) return undefined;
    const lastSeenMs = row.last_seen_at ? (Date.parse(row.last_seen_at) || 0) : 0;
    const hydrated = {
      bootId: typeof row.boot_id === 'string' && row.boot_id.trim() ? row.boot_id.trim() : undefined,
      bootCounter: typeof row.boot_counter === 'number' ? row.boot_counter : undefined,
      statusSeq: typeof row.status_seq === 'number' ? row.status_seq : 0,
      lastSeenMs,
      statusObservedMs: row.status === 'online' && row.online_status_observed_at
        ? (Date.parse(row.online_status_observed_at) || undefined) : undefined,
      status: row.status,
      sensorOk: row.sensor_ok,
      dhtFault: row.dht_fault,
    };
    this.availabilityByDevice.set(deviceId, hydrated);
    return hydrated;
  }

  private async processDeviceStatus(
    topicDeviceId: string | undefined,
    data: Record<string, unknown>,
  ): Promise<void> {
    const payloadDeviceId =
      typeof data.device_id === 'string'
        ? data.device_id.trim()
        : typeof data.device === 'string'
          ? data.device.trim()
          : '';
    const deviceId = topicDeviceId ?? payloadDeviceId;
    if (!deviceId || (topicDeviceId && payloadDeviceId && topicDeviceId !== payloadDeviceId)) {
      return;
    }

    const status = data.status === 'online' ? 'online' : data.status === 'offline' ? 'offline' : null;
    if (!status) return;

    const bootId = typeof data.boot_id === 'string' ? data.boot_id.trim() : undefined;
    const bootCounter = typeof data.boot_counter === 'number' && Number.isSafeInteger(data.boot_counter) && data.boot_counter > 0
      ? data.boot_counter : undefined;
    const hasStatusSeq = typeof data.status_seq === 'number' && Number.isInteger(data.status_seq);
    const statusSeq = hasStatusSeq ? (data.status_seq as number) : undefined;
    const hasObservedAt = typeof data.observed_at === 'string' && data.observed_at.trim().length > 0;
    const observedAt = hasObservedAt ? (data.observed_at as string) : undefined;
    const observedMs = observedAt ? (Date.parse(observedAt) || Date.now()) : Date.now();
    const prev = await this.ensureAvailabilityLoaded(deviceId);
    if (prev) {
      if (prev.bootCounter !== undefined && bootCounter !== undefined && bootCounter < prev.bootCounter) return;
      if (hasStatusSeq && prev.bootId && bootId && prev.bootId === bootId && statusSeq! < prev.statusSeq) return;
      if (prev.bootId && bootId && prev.bootId !== bootId) {
        const newerBoot = prev.bootCounter !== undefined && bootCounter !== undefined && bootCounter > prev.bootCounter;
        // Never use backend arrival time to let an un-timestamped status from another boot overwrite an active online boot.
        if (!newerBoot && !hasObservedAt && prev.status === 'online') return;
        if (!newerBoot && hasObservedAt && observedMs < prev.lastSeenMs) return;
        if (!newerBoot && hasObservedAt && observedMs === prev.lastSeenMs && status === prev.status) return;
      }
    }

    const hasSensorOk = typeof data.sensor_ok === 'boolean';
    const hasDhtFault = typeof data.dht_fault === 'boolean';
    const incomingSensorOk = hasSensorOk ? (data.sensor_ok as boolean) : undefined;
    const incomingDhtFault = hasDhtFault ? (data.dht_fault as boolean) : undefined;
    let effectiveSensorOk = incomingSensorOk ?? prev?.sensorOk ?? true;
    let effectiveDhtFault = incomingDhtFault ?? prev?.dhtFault ?? false;

    if (typeof this.supabaseService?.upsertStationAvailability === 'function') {
      let res: { applied: boolean; reason?: string; availability?: { sensor_ok?: boolean; dht_fault?: boolean } };
      try {
        res = await this.supabaseService.upsertStationAvailability({
          deviceId,
          deploymentId: typeof data.deployment_id === 'string' ? data.deployment_id : undefined,
          bootId,
          bootCounter,
          statusSeq,
          status,
          sensorOk: incomingSensorOk,
          dhtFault: incomingDhtFault,
          observedAt,
        });
      } catch (err) {
        this.metrics.availabilityRpcFailed++;
        this.metrics.lastErrorAt = new Date().toISOString();
        this.logger.warn(`Availability upsert threw for ${deviceId}: ${err instanceof Error ? err.message : String(err)}`);
        return;
      }
      if (!res.applied) {
        if (res.reason === 'rpc_error') {
          this.metrics.availabilityRpcFailed++;
          this.metrics.lastErrorAt = new Date().toISOString();
        }
        return;
      }
      if (typeof res.availability?.sensor_ok === 'boolean') {
        effectiveSensorOk = res.availability.sensor_ok;
      }
      if (typeof res.availability?.dht_fault === 'boolean') {
        effectiveDhtFault = res.availability.dht_fault;
      }
    }

    const parsedObservedMs = observedAt ? Date.parse(observedAt) : NaN;
    const sameBoot = !prev?.bootId || !bootId || prev.bootId === bootId;
    const statusObservedMs = Number.isFinite(parsedObservedMs)
      ? (sameBoot ? Math.max(prev?.statusObservedMs ?? 0, parsedObservedMs) : parsedObservedMs)
      : (sameBoot ? prev?.statusObservedMs : undefined);
    this.availabilityByDevice.set(deviceId, {
      bootId: bootId ?? prev?.bootId,
      bootCounter: bootCounter ?? prev?.bootCounter,
      statusSeq: statusSeq ?? prev?.statusSeq ?? 0,
      lastSeenMs: Math.max(prev?.lastSeenMs ?? 0, observedMs),
      statusObservedMs,
      status,
      sensorOk: effectiveSensorOk,
      dhtFault: effectiveDhtFault,
    });
    this.telemetryGateway.broadcastStatus(
      { ...data, device_id: deviceId, status, sensor_ok: effectiveSensorOk, dht_fault: effectiveDhtFault },
      deviceId,
    );

    if (status === 'online' && bootId) {
      const pending = this.pendingOtherBootTelemetryByDevice.get(deviceId);
      if (pending && pending.bootId === bootId) {
        this.pendingOtherBootTelemetryByDevice.delete(deviceId);
        await this.ingestTelemetryRecord(pending.telemetry, pending.sensorOk, pending.dhtFault);
      }
    }
  }

  private async processDeviceEvent(deviceId: string, data: Record<string, unknown>): Promise<void> {
    if (typeof data.device_id === 'string' && data.device_id.trim() && data.device_id.trim() !== deviceId) {
      return;
    }
    const currentAvailability = this.availabilityByDevice.get(deviceId);
    await this.notificationsService?.handleDeviceEvent?.(deviceId, data, { currentAvailability });
    (this.telemetryGateway as unknown as { broadcastEvent?: (id: string, payload: Record<string, unknown>) => void })
      ?.broadcastEvent?.(deviceId, data);
  }

  publishLiveLease(deviceId: string, payload: LiveLeasePayload): Promise<boolean> {
    return this.publishToDevice(deviceId, 'live', payload as unknown as Record<string, unknown>);
  }

  private deviceAckHandler?: (deviceId: string, payload: Record<string, unknown>) => void;
  private brokerConnectHandler?: () => void;

  setDeviceAckHandler(handler: (deviceId: string, payload: Record<string, unknown>) => void): void {
    this.deviceAckHandler = handler;
  }

  setBrokerConnectHandler(handler: () => void): void {
    this.brokerConnectHandler = handler;
  }

  publishCommand(deviceId: string, command: SendCommandDto | Record<string, unknown>): Promise<boolean> {
    return this.publishToDevice(deviceId, 'command', command);
  }

  publishConfig(deviceId: string, config: UpdateConfigDto | Record<string, unknown>): Promise<boolean> {
    return this.publishToDevice(deviceId, 'config', config);
  }

  private async publishToDevice(
    deviceId: string,
    action: 'command' | 'config' | 'live',
    payload: SendCommandDto | UpdateConfigDto | Record<string, unknown>,
  ): Promise<boolean> {
    if (!deviceId.trim() || /[/+#\u0000]/.test(deviceId)) {
      this.logger.warn('Cannot publish MQTT message: invalid device ID');
      return false;
    }

    const client = this.client;
    if (!this.isConnected || !client?.connected) {
      this.logger.warn('Cannot publish MQTT message: broker disconnected');
      return false;
    }

    try {
      // ACK confirms broker receipt, not execution by the device.
      await client.publishAsync(
        `adht/weather/${deviceId}/${action}`,
        JSON.stringify(payload),
        { qos: 1, retain: false },
      );
      this.logger.log(`MQTT ${action} acknowledged by broker`);
      return true;
    } catch {
      this.logger.error(`Failed to publish MQTT ${action}`);
      return false;
    }
  }
}
