export interface AppConfig {
  port: number;
  databaseUrl: string;
  apiKeyPepper: string;
  smtp: {
    host: string;
    port: number;
    secure: boolean;
    user?: string;
    pass?: string;
  };
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const databaseUrl = env['DATABASE_URL'];
  if (!databaseUrl) {
    throw new Error('Variável de ambiente obrigatória ausente: DATABASE_URL');
  }

  const apiKeyPepper = env['API_KEY_PEPPER'];
  if (!apiKeyPepper) {
    throw new Error('Variável de ambiente obrigatória ausente: API_KEY_PEPPER');
  }

  const port = Number(env['PORT'] ?? '3000');
  const smtpPort = Number(env['SMTP_PORT'] ?? '1025');

  return {
    port: Number.isFinite(port) ? port : 3000,
    databaseUrl,
    apiKeyPepper,
    smtp: {
      host: env['SMTP_HOST'] ?? 'localhost',
      port: Number.isFinite(smtpPort) ? smtpPort : 1025,
      secure: env['SMTP_SECURE'] === 'true',
      user: env['SMTP_USER'] || undefined,
      pass: env['SMTP_PASS'] || undefined,
    },
  };
}
