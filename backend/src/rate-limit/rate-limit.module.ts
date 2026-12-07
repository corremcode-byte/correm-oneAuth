import { Global, Module } from '@nestjs/common';
import { AuthRateLimitInterceptor } from './auth-rate-limit.interceptor.js';
import { RedisThrottlerStorage } from './redis-throttler.storage.js';

@Global()
@Module({
  providers: [RedisThrottlerStorage, AuthRateLimitInterceptor],
  exports: [RedisThrottlerStorage, AuthRateLimitInterceptor],
})
export class RateLimitModule {}
