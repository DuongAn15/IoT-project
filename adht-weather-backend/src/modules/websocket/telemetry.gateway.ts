import {
  WebSocketGateway,
  WebSocketServer,
  OnGatewayInit,
  OnGatewayConnection,
  OnGatewayDisconnect,
  SubscribeMessage,
} from '@nestjs/websockets';
import { Logger, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Server, Socket } from 'socket.io';
import type { CreateTelemetryDto } from '../telemetry/dto/create-telemetry.dto';
import { extractBearerOrApiKey, safeTokenMatch } from '../../common/guards/api-auth.guard';
import { LiveLeaseService } from './live-lease.service';

@WebSocketGateway({
  cors: {
    origin: process.env.CORS_ORIGINS
      ? process.env.CORS_ORIGINS.split(',').map((o) => o.trim()).filter((o) => o && o !== '*')
      : process.env.NODE_ENV === 'production'
        ? false
        : true,
    credentials: Boolean(process.env.CORS_ORIGINS),
  },
  path: '/ws/telemetry',
})
export class TelemetryGateway implements OnGatewayInit, OnGatewayConnection, OnGatewayDisconnect {
  @WebSocketServer()
  server?: Server;

  private readonly logger = new Logger(TelemetryGateway.name);

  constructor(
    @Optional() private readonly configService?: ConfigService,
    @Optional() private readonly liveLeaseService?: LiveLeaseService,
  ) {}

  afterInit(server: Server): void {
    this.server = server;
    this.logger.log('WebSocket Gateway đã sẵn sàng tại path: /ws/telemetry');
  }

  handleConnection(client: Socket): void {
    const expectedToken =
      this.configService?.get<string>('auth.apiToken') || process.env.API_AUTH_TOKEN?.trim();
    const nodeEnv =
      this.configService?.get<string>('nodeEnv') || process.env.NODE_ENV || 'development';

    if (expectedToken || nodeEnv === 'production') {
      const authToken =
        typeof client.handshake.auth?.token === 'string'
          ? client.handshake.auth.token.trim()
          : undefined;
      const headerToken = extractBearerOrApiKey(
        client.handshake.headers as Record<string, string | string[] | undefined>,
      );
      if (!safeTokenMatch(authToken || headerToken, expectedToken)) {
        this.logger.warn(`[WS] Rejected unauthorized client: ${client.id}`);
        client.disconnect(true);
        return;
      }
    }

    this.logger.log(`[WS] Client kết nối: ${client.id}`);
  }

  handleDisconnect(client: Socket): void {
    void this.liveLeaseService?.releaseViewer(client.id);
    this.logger.log(`[WS] Client ngắt kết nối: ${client.id}`);
  }

  private isDeviceAllowed(deviceId: string): boolean {
    const allowedDevices = this.configService?.get<string[]>('auth.allowedDevices') || [];
    return allowedDevices.length === 0 || allowedDevices.includes(deviceId);
  }

  @SubscribeMessage('ping')
  handlePing(_client: Socket): string {
    return 'pong';
  }

  @SubscribeMessage('subscribe_station')
  async handleSubscribeStation(
    client: Socket,
    deviceId: unknown,
  ): Promise<{ subscribed: string } | { error: string }> {
    const trimmed = typeof deviceId === 'string' ? deviceId.trim() : '';
    if (!trimmed || /[/+#\u0000\s]/.test(trimmed)) {
      return { error: 'device_id is required' };
    }
    if (!this.isDeviceAllowed(trimmed)) {
      return { error: 'forbidden' };
    }

    const target = `station:${trimmed}`;
    for (const room of client.rooms) {
      if (room.startsWith('station:') && room !== target) {
        const oldDevice = room.slice('station:'.length);
        await client.leave(room);
        await this.liveLeaseService?.releaseLease(oldDevice, client.id);
      }
    }
    await client.join(target);
    await this.liveLeaseService?.acquireLease(trimmed, client.id);
    return { subscribed: trimmed };
  }

  @SubscribeMessage('unsubscribe_station')
  async handleUnsubscribeStation(
    client: Socket,
    deviceId?: unknown,
  ): Promise<{ unsubscribed: string[] }> {
    const requested = typeof deviceId === 'string' ? deviceId.trim() : '';
    const unsubscribed: string[] = [];
    for (const room of [...client.rooms]) {
      if (!room.startsWith('station:')) continue;
      const roomDevice = room.slice('station:'.length);
      if (!requested || roomDevice === requested) {
        await client.leave(room);
        await this.liveLeaseService?.releaseLease(roomDevice, client.id);
        unsubscribed.push(roomDevice);
      }
    }
    return { unsubscribed };
  }

  @SubscribeMessage('renew_live_lease')
  async handleRenewLiveLease(
    client: Socket,
    deviceId: unknown,
  ): Promise<{ renewed: string } | { error: string }> {
    const trimmed = typeof deviceId === 'string' ? deviceId.trim() : '';
    if (!trimmed || !client.rooms.has(`station:${trimmed}`)) {
      return { error: 'not_subscribed' };
    }
    await this.liveLeaseService?.renewLease(trimmed, client.id);
    return { renewed: trimmed };
  }

  broadcastTelemetry(data: CreateTelemetryDto): void {
    if (!this.server) return;
    const deviceId = typeof data?.device_id === 'string' ? data.device_id.trim() : '';
    if (!deviceId) return;
    this.server.to(`station:${deviceId}`).emit('telemetry', data);
  }

  broadcastStatus(data: Record<string, unknown>, explicitDeviceId?: string): void {
    if (!this.server) return;
    const rawId =
      explicitDeviceId ??
      (typeof data?.device_id === 'string'
        ? data.device_id
        : typeof data?.device === 'string'
          ? data.device
          : '');
    const deviceId = rawId.trim();
    if (!deviceId) return;
    this.server.to(`station:${deviceId}`).emit('status', data);
  }

  broadcastEvent(deviceId: string, data: Record<string, unknown>): void {
    if (!this.server) return;
    const id = deviceId.trim();
    if (!id) return;
    this.server.to(`station:${id}`).emit('event', data);
  }
}
