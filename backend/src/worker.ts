import { NestFactory } from '@nestjs/core';
import { Logger } from 'nestjs-pino';
import { EnvValidationError, validateEnv } from './config/env.schema.js';
import { loadEnvFile } from './config/load-env.js';

// Same fail-fast env handling as main.ts (names + reasons only, never values).
loadEnvFile();
try {
  validateEnv(process.env);
} catch (error) {
  if (error instanceof EnvValidationError) {
    console.error(`\n[OneAuth worker] ${error.message}\n`);
    process.exit(1);
  }
  throw error;
}

const { WorkerModule } = await import('./worker.module.js');

try {
  const app = await NestFactory.createApplicationContext(WorkerModule, {
    bufferLogs: true,
  });
  const logger = app.get(Logger);
  app.useLogger(logger);
  app.enableShutdownHooks();
  logger.log(
    'OneAuth worker started (queues: email, maintenance)',
    'Bootstrap',
  );
} catch (error) {
  console.error(
    '[OneAuth worker] Failed to start:',
    error instanceof Error ? error.message : String(error),
  );
  process.exit(1);
}
