import { INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import cookieParser from 'cookie-parser';
import express from 'express';
import { existsSync } from 'fs';
import { resolve } from 'path';

const SEED_IMAGES_DIR = resolve(process.cwd(), 'seed', 'images');

/**
 * Shared HTTP configuration used by both main.ts and the e2e test harness so
 * tests run with the exact same prefix, cookies, CORS, static mounts and Swagger
 * document as the live server.
 */
export function configureApp(app: INestApplication): void {
  const config = app.get(ConfigService);

  app.setGlobalPrefix('api');
  app.use(cookieParser());
  app.enableCors({
    origin: (config.get<string>('CORS_ORIGIN') ?? 'http://localhost:3000')
      .split(',')
      .map((origin) => origin.trim())
      .filter(Boolean),
    credentials: true,
  });

  if (existsSync(SEED_IMAGES_DIR)) {
    app.use('/uploads/seed', express.static(SEED_IMAGES_DIR));
  }

  const swaggerConfig = new DocumentBuilder()
    .setTitle('Travel Planning & Booking Platform API')
    .setDescription(
      'Milestone 1 contract: docs/api-conventions.md. Auth is two httpOnly cookies; log in from this page and the browser sends them.',
    )
    .setVersion('1.0')
    .addCookieAuth('access', { type: 'apiKey', in: 'cookie', name: 'access' }, 'access')
    .addTag('Auth')
    .addTag('Users')
    .addTag('Admin')
    .addTag('Reference')
    .addTag('Flights')
    .addTag('Hotels')
    .build();
  SwaggerModule.setup('api/docs', app, SwaggerModule.createDocument(app, swaggerConfig));

  app.enableShutdownHooks();
}
