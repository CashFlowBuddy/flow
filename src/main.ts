import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { ValidationPipe } from '@nestjs/common';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { join } from 'path';
import helmet from 'helmet';
import { AppModule } from './app.module';

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    bodyParser: false,
    cors: {
      // Never fall back to '*': credentials cannot be combined with a
      // wildcard origin anyway, and an unset CORS_ORIGIN should deny
      // cross-origin requests rather than allow all of them.
      origin: process.env.CORS_ORIGIN?.split(',').map((o) => o.trim()) ?? [],
      methods: 'GET,HEAD,PUT,PATCH,POST,DELETE,OPTIONS',
      credentials: true,
    },
  });
  // CSP is disabled: the API serves Swagger UI and static uploads consumed
  // cross-origin by the web app; the remaining headers still protect the API.
  app.use(
    helmet({
      contentSecurityPolicy: false,
      crossOriginResourcePolicy: false,
    }),
  );
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      transform: true,
    }),
  );

  // Rate limiting keys on the client IP. When running behind a reverse
  // proxy, set TRUST_PROXY (number of hops, e.g. "1", or a comma-separated
  // subnet list) so req.ip reflects the real client — otherwise every
  // client shares the proxy's single IP bucket.
  const trustProxy = process.env.TRUST_PROXY;
  if (trustProxy) {
    const asNumber = Number(trustProxy);
    app.set(
      'trust proxy',
      Number.isFinite(asNumber) ? asNumber : trustProxy.split(','),
    );
  }

  app.setGlobalPrefix('api');
  app.useStaticAssets(join(process.cwd(), 'uploads'), {
    prefix: '/uploads',
  });

  // Swagger is a development convenience; it exposes the full API surface
  // unauthenticated, so it is not mounted in production.
  if (process.env.NODE_ENV !== 'production') {
    const config = new DocumentBuilder()
      .setTitle('CashFlowBuddy API')
      .setVersion('1.0')
      .setDescription('API documentation for the CashFlowBuddy backend')
      .setExternalDoc('Authentication Reference', '/api/auth/reference')
      .build();
    const document = SwaggerModule.createDocument(app, config);
    SwaggerModule.setup('api/docs', app, document);
  }

  await app.listen(process.env.PORT ?? 3000);
}
bootstrap();
