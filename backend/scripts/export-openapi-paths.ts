/**
 * Writes the "paths + methods" skeleton of the OpenAPI document (what
 * GET /docs-json serves) to mobile/test/contract/openapi.snapshot.json, the
 * file the mobile contract test checks every app endpoint against.
 *
 *   npm run openapi:snapshot   (from backend/)
 *
 * Runs compiled by tsc (into the git-ignored .openapi-build/): Nest DI needs
 * emitDecoratorMetadata, which tsx/esbuild does not emit.
 * Boots the real AppModule (needs the dev PostgreSQL + Valkey from
 * backend/.env, like `npm run dev`), builds the Swagger document, keeps only
 * the route + method keys (no schemas: they would churn on every DTO
 * comment) and exits. No secrets are written.
 */
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadEnvFile } from '../src/config/load-env.js';

const OUT = join(
  process.cwd(),
  '..',
  'mobile',
  'test',
  'contract',
  'openapi.snapshot.json',
);

async function main(): Promise<void> {
  loadEnvFile();
  // Imported after loadEnvFile(): AppModule validates the env when loaded.
  const { AppModule } = await import('../src/app.module.js');
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    logger: false,
  });
  try {
    const document = SwaggerModule.createDocument(
      app,
      new DocumentBuilder()
        .setTitle('Correm OneAuth API')
        .setVersion('0.1.0')
        .build(),
    );
    const paths: Record<string, Record<string, object>> = {};
    for (const [path, item] of Object.entries(document.paths)) {
      paths[path] = Object.fromEntries(
        Object.keys(item).map((method) => [method, {}]),
      );
    }
    const snapshot = {
      openapi: document.openapi,
      info: { title: document.info.title, version: document.info.version },
      paths,
    };
    writeFileSync(OUT, `${JSON.stringify(snapshot, null, 2)}\n`, 'utf8');
    process.stdout.write(
      `wrote ${Object.keys(paths).length} paths to ${OUT}\n`,
    );
  } finally {
    await app.close();
  }
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
