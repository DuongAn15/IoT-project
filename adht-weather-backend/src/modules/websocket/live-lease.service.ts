import { Injectable, Logger, OnModuleDestroy, Optional } from '@nestjs/common';
import { SupabaseService } from '../database/supabase.service';

export interface LiveLeasePayload {
  active: boolean;
  lease_ttl_sec: number;
  interval_ms: number;
  lease_version: number;
}

@Injectable()
export class LiveLeaseService implements OnModuleDestroy {
  private static readonly DEFAULT_TTL_SEC = 45;
  private static readonly SWEEP_INTERVAL_MS = 10_000;
  private static readonly LIVE_INTERVAL_MS = 5000;

  private readonly logger = new Logger(LiveLeaseService.name);
  private readonly leasesByDevice = new Map<string, Map<string, number>>();
  private readonly viewerDevices = new Map<string, Set<string>>();
  private localVersion = 0;
  private readonly sweepTimer: ReturnType<typeof setInterval>;
  private publishHandler?: (deviceId: string, payload: LiveLeasePayload) => Promise<boolean> | boolean;

  constructor(@Optional() private readonly supabaseService?: SupabaseService) {
    this.sweepTimer = setInterval(() => {
      void this.sweepExpiredLeases();
    }, LiveLeaseService.SWEEP_INTERVAL_MS);
    this.sweepTimer.unref?.();
  }

  setPublishHandler(
    handler: (deviceId: string, payload: LiveLeasePayload) => Promise<boolean> | boolean,
  ): void {
    this.publishHandler = handler;
  }

  async acquireLease(deviceId: string, viewerId: string, ttlSec = LiveLeaseService.DEFAULT_TTL_SEC): Promise<number> {
    const id = deviceId.trim();
    if (!id || !viewerId) return 0;

    const now = Date.now();
    this.pruneDeviceInMemory(id, now);
    const map = this.leasesByDevice.get(id) ?? new Map<string, number>();
    const prevCount = map.size;
    const isRenewal = map.has(viewerId);
    map.set(viewerId, now + ttlSec * 1000);
    this.leasesByDevice.set(id, map);

    const viewerSet = this.viewerDevices.get(viewerId) ?? new Set<string>();
    viewerSet.add(id);
    this.viewerDevices.set(viewerId, viewerSet);

    let activeCount = map.size;
    let shouldNotify = prevCount === 0 || isRenewal;
    if (!this.supabaseService && shouldNotify) {
      await this.notifyDevice(id, true, ttlSec, ++this.localVersion);
    }
    if (typeof this.supabaseService?.acquireLiveLease === 'function') {
      try {
        const result = await this.supabaseService.acquireLiveLease(id, viewerId, ttlSec);
        const leaseVersion = typeof result === 'number' ? undefined : result.leaseVersion;
        activeCount = typeof result === 'number' ? result : result.activeCount;
        shouldNotify = activeCount > 0 && (activeCount === 1 || isRenewal);
        if (shouldNotify && leaseVersion !== undefined) await this.notifyDevice(id, true, ttlSec, leaseVersion);
        return activeCount;
      } catch (error) {
        this.logger.warn(`Failed to persist live lease for ${id}: ${String(error)}`);
      }
    }

    return activeCount;
  }

  async renewLease(deviceId: string, viewerId: string, ttlSec = LiveLeaseService.DEFAULT_TTL_SEC): Promise<number> {
    return this.acquireLease(deviceId, viewerId, ttlSec);
  }

  async releaseLease(deviceId: string, viewerId: string): Promise<number> {
    const id = deviceId.trim();
    if (!id || !viewerId) return 0;

    const now = Date.now();
    this.pruneDeviceInMemory(id, now);
    const map = this.leasesByDevice.get(id);
    const prevCount = map?.size ?? 0;
    if (map) {
      map.delete(viewerId);
      if (map.size === 0) this.leasesByDevice.delete(id);
    }

    const viewerSet = this.viewerDevices.get(viewerId);
    if (viewerSet) {
      viewerSet.delete(id);
      if (viewerSet.size === 0) this.viewerDevices.delete(viewerId);
    }

    let remaining = this.leasesByDevice.get(id)?.size ?? 0;
    if (typeof this.supabaseService?.releaseLiveLease === 'function') {
      try {
        const result = await this.supabaseService.releaseLiveLease(id, viewerId);
        const leaseVersion = typeof result === 'number' ? undefined : result.leaseVersion;
        remaining = typeof result === 'number' ? result : result.activeCount;
        if (prevCount > 0 && remaining === 0 && leaseVersion !== undefined) {
          await this.notifyDevice(id, false, 0, leaseVersion);
        }
        return remaining;
      } catch (error) {
        this.logger.warn(`Failed to release live lease for ${id}: ${String(error)}`);
      }
    }

    if (!this.supabaseService && prevCount > 0 && remaining === 0) {
      await this.notifyDevice(id, false, 0, ++this.localVersion);
    }
    return remaining;
  }

  async releaseViewer(viewerId: string): Promise<void> {
    const devices = [...(this.viewerDevices.get(viewerId) ?? [])];
    for (const deviceId of devices) {
      await this.releaseLease(deviceId, viewerId);
    }
  }

  getActiveViewerCount(deviceId: string): number {
    this.pruneDeviceInMemory(deviceId, Date.now());
    return this.leasesByDevice.get(deviceId)?.size ?? 0;
  }

  async sweepExpiredLeases(now = Date.now()): Promise<string[]> {
    const deactivated: string[] = [];
    for (const [deviceId, viewers] of [...this.leasesByDevice.entries()]) {
      const prevSize = viewers.size;
      this.pruneDeviceInMemory(deviceId, now);
      const afterSize = this.leasesByDevice.get(deviceId)?.size ?? 0;
      if (prevSize > 0 && afterSize === 0) {
        let sharedActive = 0;
        let sharedLeaseVersion: number | undefined;
        let countConfirmed = true;
        if (typeof this.supabaseService?.countActiveLiveLeases === 'function') {
          try {
            const result = await this.supabaseService.countActiveLiveLeases(deviceId);
            sharedActive = typeof result === 'number' ? result : result.activeCount;
            sharedLeaseVersion = typeof result === 'number' ? undefined : result.leaseVersion;
          } catch (error) {
            countConfirmed = false;
            this.logger.warn(`Failed to check shared live leases for ${deviceId}: ${String(error)}`);
          }
        }
        if (sharedActive === 0 && countConfirmed && (sharedLeaseVersion !== undefined || !this.supabaseService)) {
          deactivated.push(deviceId);
          await this.notifyDevice(deviceId, false, 0, sharedLeaseVersion ?? ++this.localVersion);
        }
      }
    }
    return deactivated;
  }

  async republishActiveLeases(): Promise<void> {
    for (const [deviceId, viewers] of [...this.leasesByDevice]) {
      this.pruneDeviceInMemory(deviceId, Date.now());
      if (viewers.size > 0) {
        if (typeof this.supabaseService?.countActiveLiveLeases !== 'function') continue;
        try {
          const result = await this.supabaseService.countActiveLiveLeases(deviceId);
          if (typeof result !== 'number' && result.activeCount > 0 && result.leaseVersion !== undefined) {
            await this.notifyDevice(deviceId, true, LiveLeaseService.DEFAULT_TTL_SEC, result.leaseVersion);
          }
        } catch (error) {
          this.logger.warn(`Failed to republish live lease for ${deviceId}: ${String(error)}`);
        }
      }
    }
  }

  private pruneDeviceInMemory(deviceId: string, now: number): void {
    const map = this.leasesByDevice.get(deviceId);
    if (!map) return;
    for (const [viewerId, expiresAt] of map.entries()) {
      if (expiresAt <= now) {
        map.delete(viewerId);
        const set = this.viewerDevices.get(viewerId);
        set?.delete(deviceId);
        if (set && set.size === 0) this.viewerDevices.delete(viewerId);
      }
    }
    if (map.size === 0) {
      this.leasesByDevice.delete(deviceId);
    }
  }

  private async notifyDevice(deviceId: string, active: boolean, ttlSec: number, leaseVersion: number): Promise<void> {
    if (!this.publishHandler || !Number.isSafeInteger(leaseVersion) || leaseVersion <= 0) return;
    try {
      await this.publishHandler(deviceId, {
        active,
        lease_ttl_sec: ttlSec,
        interval_ms: LiveLeaseService.LIVE_INTERVAL_MS,
        lease_version: leaseVersion,
      });
    } catch (error) {
      this.logger.warn(`Failed to publish live lease (${active}) for ${deviceId}: ${String(error)}`);
    }
  }

  onModuleDestroy(): void {
    clearInterval(this.sweepTimer);
    this.leasesByDevice.clear();
    this.viewerDevices.clear();
  }
}
