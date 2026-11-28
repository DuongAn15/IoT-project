import { Global, Module } from '@nestjs/common';
import { TelemetryGateway } from './telemetry.gateway';
import { LiveLeaseService } from './live-lease.service';

@Global()
@Module({
  providers: [TelemetryGateway, LiveLeaseService],
  exports: [TelemetryGateway, LiveLeaseService],
})
export class WebsocketModule {}

