import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Logger } from 'nestjs-pino';
import { configureApp } from './app.setup.js';
import {
  EnvValidationError,
  validateEnv,
  type Env,
} from './config/env.schema.js';
import { loadEnvFile } from './config/load-env.js';

// 1) Load backend/.env and validate BEFORE anything else: fail fast with a
//    readable list of problems (names + reasons only, never values).
loadEnvFile();
let env: Env;
try {
  env = validateEnv(process.env);
} catch (error) {
  if (error instanceof EnvValidationError) {
    console.error(`\n[OneAuth] ${error.message}\n`);
    process.exit(1);
  }
  throw error;
}

// 2) Import the app only after the environment is known to be valid.
const { AppModule } = await import('./app.module.js');

async function bootstrap(config: Env): Promise<void> {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    bufferLogs: true,
  });
  const logger = app.get(Logger);
  app.useLogger(logger);
  configureApp(app, config);
  await app.listen(config.PORT);
  logger.log(
    `OneAuth API listening on port ${config.PORT} (${config.NODE_ENV})`,
    'Bootstrap',
  );
}

try {
  await bootstrap(env);
} catch (error) {
  console.error(
    '[OneAuth] Failed to start:',
    error instanceof Error ? error.message : String(error),
  );
  process.exit(1);
}
