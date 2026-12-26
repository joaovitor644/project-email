import { loadConfig } from './config/env.js';
import { PostgresEmailRepository } from './db/email-repository.js';
import { createKnexClient } from './db/knexfile.js';
import { buildApp } from './http/app.js';
import { NodemailerProvider } from './providers/mail-provider.js';
import { startEmailWorker } from './workers/email-worker.js';

async function main(): Promise<void> {
  const config = loadConfig();
  const db = createKnexClient(config.databaseUrl);

  await db.migrate.latest();

  const repository = new PostgresEmailRepository(db, config.apiKeyPepper);
  const mailer = new NodemailerProvider(config.smtp);
  const app = buildApp(repository);

  const stopWorker = startEmailWorker(repository, mailer);

  const shutdown = async (): Promise<void> => {
    stopWorker();
    await app.close();
    await db.destroy();
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());

  await app.listen({ port: config.port, host: '0.0.0.0' });
  console.log(`API de e-mails escutando na porta ${config.port}`);
}

void main().catch((error: unknown) => {
  console.error('Falha ao iniciar a aplicação:', error);
  process.exit(1);
});
