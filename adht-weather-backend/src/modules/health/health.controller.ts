import { Controller, Get, HttpStatus, Optional, Res, UseGuards } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiSecurity, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { ApiAuthGuard } from '../../common/guards/api-auth.guard';
import { SupabaseService } from '../database/supabase.service';
import { MqttService } from '../mqtt/mqtt.service';
import { NotificationsService } from '../notifications/notifications.service';

/**
 * Endpoint nhẹ cho Render health check và UptimeRobot ping (giữ instance free không ngủ).
 * Không gọi Supabase/Firebase để mỗi lần ping không tốn tài nguyên bên ngoài.
 * Luôn trả 200 kể cả khi MQTT đang mất kết nối: MQTT tự reconnect, nếu trả lỗi
 * thì Render sẽ restart service liên tục. Trạng thái MQTT chỉ để quan sát.
 */
@ApiTags('Health')
@Controller('health')
export class HealthController {
  constructor(
    private readonly mqttService: MqttService,
    @Optional() private readonly notificationsService?: NotificationsService,
    @Optional() private readonly configService?: ConfigService,
    @Optional() private readonly supabaseService?: SupabaseService,
  ) {}

  @Get()
  @ApiOperation({ summary: 'Kiểm tra backend còn sống (health check / uptime ping)' })
  @ApiResponse({ status: 200, description: 'Backend đang chạy; kèm trạng thái kết nối MQTT' })
  check() {
    return {
      status: 'ok',
      mqtt_connected: this.mqttService.isConnected,
      uptime_sec: Math.round(process.uptime()),
    };
  }

  @Get('ready')
  @UseGuards(ApiAuthGuard)
  @ApiBearerAuth()
  @ApiSecurity('x-api-key')
  @ApiOperation({ summary: 'Kiểm tra readiness (MQTT connected + SUBACK + DB config/ping cache)' })
  @ApiResponse({ status: 200, description: 'Backend sẵn sàng nhận dữ liệu MQTT và ghi DB' })
  @ApiResponse({ status: 503, description: 'MQTT chưa kết nối/SUBACK hoặc DB không khả dụng' })
  async ready(@Res({ passthrough: true }) res: Response) {
    const snapshot = this.mqttService.getObservabilitySnapshot();
    const dbConfigured = this.configService
      ? Boolean(this.configService.get<string>('supabase.url') && this.configService.get<string>('supabase.serviceRoleKey'))
      : true;
    const dbReachable = dbConfigured && typeof this.supabaseService?.checkReadiness === 'function'
      ? await this.supabaseService.checkReadiness()
      : dbConfigured;
    const isReady = snapshot.mqtt_connected && snapshot.mqtt_subscribed && dbConfigured && dbReachable;
    res.status(isReady ? HttpStatus.OK : HttpStatus.SERVICE_UNAVAILABLE);
    return {
      status: isReady ? 'ready' : 'degraded',
      mqtt_connected: snapshot.mqtt_connected,
      mqtt_subscribed: snapshot.mqtt_subscribed,
      db_configured: dbConfigured,
      db_reachable: dbReachable,
      queue_depth: snapshot.queue_depth,
      active_workers: snapshot.active_workers,
      uptime_sec: Math.round(process.uptime()),
    };
  }

  @Get('metrics')
  @UseGuards(ApiAuthGuard)
  @ApiBearerAuth()
  @ApiSecurity('x-api-key')
  @ApiOperation({ summary: 'Số liệu vận hành ingest v1/v2, queue, lỗi và freshness theo trạm' })
  @ApiResponse({ status: 200, description: 'Snapshot metrics in-memory hiện tại' })
  metrics() {
    const snapshot = this.mqttService.getObservabilitySnapshot();
    return {
      uptime_sec: Math.round(process.uptime()),
      ...snapshot,
      notifications: this.notificationsService?.getMetrics() ?? {
        fcm_sent: 0,
        fcm_failed: 0,
        last_fcm_error_at: null,
        alert_evaluation_failed: 0,
        last_alert_evaluation_error_at: null,
      },
    };
  }
}
