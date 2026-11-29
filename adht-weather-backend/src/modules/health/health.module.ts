import { Module } from '@nestjs/common';
import { NotificationsModule } from '../notifications/notifications.module';
import { HealthController } from './health.controller';

// MqttService đến từ MqttModule (@Global) nên không cần import thêm.
@Module({
  imports: [NotificationsModule],
  controllers: [HealthController],
})
export class HealthModule {}
