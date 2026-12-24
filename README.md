# API de Envio de E-mails (`project-email`)

API HTTP REST assíncrona para envio unitário e em lote, agendamento, cancelamento e consulta de status/auditoria de e-mails (v1).

## Stack Definida (v1)

Arquitetura enxuta (monólito modular em um único processo, sem *overengineering*):

- **Runtime / Linguagem:** Node.js (LTS) + TypeScript (`strict`)
- **Framework HTTP:** Fastify
- **Banco, Fila, Agendamento e Payloads:** PostgreSQL 16 (`email_payloads` + fila/outbox via `pg-boss` ou `FOR UPDATE SKIP LOCKED`)
- **SMTP:** Nodemailer (com Mailpit em desenvolvimento)
- **Validação e Segurança:** Zod, `sanitize-html` e `file-type`
- **Observabilidade:** Pino (logs JSON estruturados)
- **Testes e Qualidade:** Vitest (TDD + cobertura LCOV), ESLint, Prettier, EditorConfig e SonarQube
- **CI:** GitHub Actions (`.github/workflows/ci.yml`)

## Documentação

- [Requisitos](docs/01-Planejamento/Requisitos.md) — requisitos funcionais, não funcionais e regras de negócio.
- [Arquitetura](docs/02-Arquitetura/Arquitetura.md) — decisões técnicas, modelo de dados, diagrama de sequência e máquina de estados.
- [Contrato OpenAPI](docs/02-Arquitetura/openapi.yaml) — especificação OpenAPI 3.1.0 dos endpoints.

## Endpoints (v1)

- `POST /v1/emails` — enfileira ou agenda um e-mail (`202 Accepted`)
- `POST /v1/emails/batch` — enfileira ou agenda de 1 a 5 e-mails (`202 Accepted`)
- `GET /v1/emails/{tracking_id}` — consulta status e metadados (sem expor `bcc`)
- `POST /v1/emails/{tracking_id}/cancel` — cancela atomicamente e-mail `PENDENTE` ou `AGENDADO`
- `GET /v1/batches/{batch_id}` — consulta status consolidado do lote
- `GET /health` e `GET /ready` — probes de saúde e prontidão

## Ambiente Local

```bash
cp .env.example .env
docker compose up -d
```

Serviços iniciados pelo `docker-compose.yml`:
- **PostgreSQL 16:** `localhost:5432`
- **Mailpit (SMTP):** `localhost:1025`
- **Mailpit (Interface Web):** `http://localhost:8025`

## Desenvolvimento e Scripts

```bash
npm install
npm run lint           # Verifica padronização e nomenclatura (ESLint)
npm run format:check   # Verifica formatação (Prettier)
npm run typecheck      # Verificação de tipos (TypeScript)
npm run test           # Testes em modo watch (TDD com Vitest)
npm run test:coverage  # Testes + relatório LCOV para o SonarQube
npm run build          # Compilação para dist/
```

## CI e SonarQube

O workflow em [.github/workflows/ci.yml](.github/workflows/ci.yml) executa `lint`, `typecheck`, `test:coverage` e `build`. O step do SonarQube é ativado automaticamente quando os secrets `SONAR_TOKEN` e `SONAR_HOST_URL` estiverem configurados no repositório.
