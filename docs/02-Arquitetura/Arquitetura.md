# Arquitetura do Sistema de Envio de E-mails (v1)

Arquitetura enxuta (sem *overengineering*) definida para atender aos requisitos de [Requisitos.md](../01-Planejamento/Requisitos.md) e ao contrato em [openapi.yaml](./openapi.yaml), mantendo um único banco de dados e um único processo modular na v1.

---

## 1. Stack Definida (v1)

| Camada | Escolha | Justificativa |
|---|---|---|
| **Runtime / Linguagem** | Node.js (LTS) + TypeScript | Tipagem forte, ecossistema maduro para e-mail e baixo overhead de I/O (alinha com p95 < 500 ms em **RNF10**). |
| **Framework HTTP** | Fastify | Baixa latência, validação nativa com JSON Schema / Zod, limite de body (`10 MB`) nativo e plugin OpenAPI/Swagger. |
| **Banco, Fila e Agendamento** | PostgreSQL (+ `pg-boss` ou tabela de jobs com `FOR UPDATE SKIP LOCKED`) | Um único serviço resolve ACID, *Transactional Outbox* (**RNF02**), cancelamento atômico (**RN05**), filas priorizadas por categoria (**RF08**), retry com backoff (**RNF03**) e agendamentos de até 90 dias (**RF05**). |
| **Armazenamento Temporário** | Tabela dedicada `email_payloads` no PostgreSQL | Mantém corpo e anexos (até 7,5 MB decodificados) separados da tabela de auditoria sem exigir S3/MinIO na v1, facilitando o expurgo LGPD (**RNF07**). |
| **Cliente SMTP** | Nodemailer | Pool de conexões, TLS obrigatório e timeouts explícitos (**RNF08**). Interface `MailProvider` permite trocar por SES/Resend/Postmark no futuro. |
| **Sanitização e Validação** | Zod + `sanitize-html` + `file-type` | Validação `addr-spec` e limites (**RNF04/RNF05**), sanitização HTML compatível com e-mail e verificação real de *magic bytes* dos anexos. |
| **Observabilidade** | Pino (logs JSON) | Logs estruturados com *redaction* automático de `X-API-Key`, `bcc`, corpo e anexos (**RNF09**). |
| **Ambiente Local (Dev)** | PostgreSQL + Mailpit | `docker-compose.yml` mínimo para banco e inspeção visual de e-mails SMTP sem envio real. |

> **Evolução futura (se o volume exigir):** caso o tráfego cresça além da capacidade de um único Postgres/processo, o desenho modular permite extrair o worker para um container separado, migrar filas para Redis/BullMQ e mover `email_payloads` para S3 sem alterar o contrato HTTP.

---

## 2. Visão Geral da Arquitetura

Na v1, a aplicação roda como um **monólito modular** em um único processo Node.js (API HTTP + Worker de envio + Scheduler/Cleaner).

```mermaid
flowchart LR
    Client["Cliente HTTP"] -->|HTTPS + X-API-Key| App["Serviço Node.js (Fastify)"]

    subgraph AppProc["Monólito Modular (1 processo)"]
        App --> API["Módulo HTTP / API"]
        Worker["Worker de Envio"]
        Cleaner["Job de Retenção (LGPD)"]
    end

    API -->|Transação: emails + email_payloads + jobs/outbox| PG["PostgreSQL"]
    Worker -->|Lock atômico / SKIP LOCKED| PG
    Worker -->|SMTP TLS + Timeout| SMTP["Servidor / Relay SMTP (Mailpit em dev)"]
    Cleaner -->|Expurga payloads e anonimiza >= 90d| PG
```

### Decisões-chave do desenho

1. **Zero infraestrutura extra na v1:** sem Redis/BullMQ e sem MinIO/S3. Tudo fica no PostgreSQL, eliminando pontos de falha adicionais e o problema de *dual-write* entre banco e broker (**RNF02**).
2. **Segregação de payload:** corpo e anexos ficam em `email_payloads`, fora da tabela `emails`, mantendo consultas de auditoria rápidas e permitindo limpeza simples por `DELETE` (**RNF07**).
3. **Agendamento confiável até 90 dias (RF05 / RN02):** e-mails `AGENDADO` ficam no próprio Postgres. O worker consulta registros com `status = 'AGENDADO' AND scheduled_at <= NOW()` (ou agenda via `pg-boss`) e move atomicamente para `PENDENTE`.
4. **Priorização por categoria (RF08):** o polling/fila prioriza `transacional` > `alerta` > `marketing` (ou usa filas lógicas distintas no `pg-boss`) para evitar que campanhas atrasem e-mails críticos.
5. **Cancelamento atômico sem condição de corrida (RF06 / RN05):**
   - Cancelar executa:
     ```sql
     UPDATE emails
     SET status = 'CANCELADO', cancelled_at = NOW(), updated_at = NOW()
     WHERE tracking_id = $1 AND api_key_id = $2
       AND status IN ('AGENDADO', 'PENDENTE')
     RETURNING id;
     ```
   - O worker, antes de falar com o SMTP, executa:
     ```sql
     UPDATE emails
     SET status = 'PROCESSANDO', attempt_count = attempt_count + 1, updated_at = NOW()
     WHERE tracking_id = $1 AND status = 'PENDENTE'
     RETURNING *;
     ```
   - Apenas um dos dois vence; se o cancelamento vencer, o worker descarta o job silenciosamente.
6. **Segurança e isolamento (RNF01 / RN03 / RN07):**
   - `X-API-Key` armazenada como hash SHA-256 (com pepper) ou Argon2/HMAC; comparação em tempo constante.
   - Todas as consultas/cancelamentos filtram por `api_key_id`; ausência ou pertencimento a outra chave retorna `404 Not Found`.
   - `bcc` nunca é retornado em respostas de consulta nem logado.

### Fluxo de Sequência (Envio e Processamento)

```mermaid
sequenceDiagram
    participant C as Cliente HTTP
    participant A as API (Fastify)
    participant PG as PostgreSQL
    participant W as Worker de Envio
    participant S as SMTP / Mailpit

    C->>A: POST /v1/emails (X-API-Key)
    A->>A: Autentica, valida e sanitiza
    A->>PG: Transação (emails + email_payloads)
    PG-->>A: OK (tracking_id)
    A-->>C: 202 Accepted (tracking_id)

    loop Polling (prioridade por categoria)
        W->>PG: Lock atômico (PENDENTE / AGENDADO vencido)
        PG-->>W: E-mail + payload
        W->>S: Envia via SMTP (TLS + timeout)
        alt Sucesso
            S-->>W: 250 OK
            W->>PG: status = ENVIADO, sent_at = NOW()
        else Erro transitório (4xx / timeout)
            S-->>W: Erro temporário
            W->>PG: status = PENDENTE, next_retry_at (backoff)
        else Erro permanente (5xx / tentativas esgotadas)
            S-->>W: Erro definitivo
            W->>PG: status = FALHA, error_code / error_message
        end
    end
```

### Máquina de Estados do E-mail (RN05)

```mermaid
stateDiagram-v2
    [*] --> PENDENTE: envio imediato
    [*] --> AGENDADO: scheduled_at futuro
    AGENDADO --> PENDENTE: horário atingido
    AGENDADO --> PROCESSANDO: worker assume direto
    AGENDADO --> CANCELADO: cancelamento atômico
    PENDENTE --> PROCESSANDO: worker assume
    PENDENTE --> CANCELADO: cancelamento atômico
    PROCESSANDO --> ENVIADO: SMTP 250 OK
    PROCESSANDO --> PENDENTE: retry (erro transitório)
    PROCESSANDO --> FALHA: erro permanente ou max_attempts
    ENVIADO --> [*]
    FALHA --> [*]
    CANCELADO --> [*]
```

---

## 3. Modelo de Dados (PostgreSQL)

### Tabelas principais

1. **`api_keys`** *(gestão via CLI/seed/admin interno — RF11)*
   - `id` (UUID PK), `name`, `key_prefix` (para auditoria sem expor chave), `key_hash` (UNIQUE), `rate_limit_rpm` (default `60`), `daily_recipient_quota`, `is_active`, `created_at`, `revoked_at`.
2. **`authorized_domains`** *(RN03)*
   - `id` (UUID PK), `api_key_id` (FK), `domain` (lowercase), `is_active`, `created_at`.
   - Índice único `(api_key_id, domain)`.
3. **`batches`** *(RF07)*
   - `batch_id` (UUID PK), `api_key_id` (FK), `total_count` (1–5), `created_at`.
4. **`emails`** *(auditoria — RF09)*
   - `tracking_id` (UUID PK)
   - `batch_id` (UUID nullable FK → `batches`)
   - `api_key_id` (UUID FK → `api_keys`)
   - `from_address` (TEXT)
   - `to_addresses` (JSONB array)
   - `cc_addresses` (JSONB array)
   - `bcc_count` (INT) — somente contagem para consulta/auditoria
   - `subject` (VARCHAR 255)
   - `category` (ENUM: `transacional`, `alerta`, `marketing`)
   - `status` (ENUM: `PENDENTE`, `AGENDADO`, `PROCESSANDO`, `ENVIADO`, `FALHA`, `CANCELADO`)
   - `attempt_count` (INT default 0)
   - `max_attempts` (INT default 3)
   - `next_retry_at` (TIMESTAMPTZ nullable)
   - `scheduled_at` (TIMESTAMPTZ nullable)
   - `payload_ref` (TEXT nullable — chave S3 ou FK lógica para `email_payloads`; limpo após expurgo LGPD)
   - `error_code` (VARCHAR nullable)
   - `error_message` (TEXT nullable — sanitizado)
   - `created_at`, `updated_at`, `sent_at`, `cancelled_at` (TIMESTAMPTZ)
   - `anonymized_at` (TIMESTAMPTZ nullable)
5. **`email_payloads`** *(caso não use S3/MinIO)*
   - `tracking_id` (UUID PK FK → `emails` ON DELETE CASCADE)
   - `body_text` (TEXT nullable), `body_html` (TEXT nullable)
   - `bcc_addresses` (JSONB array — preferencialmente cifrado em repouso)
   - `attachments` (JSONB/BYTEA ou referência por arquivo)
   - `expires_at` (TIMESTAMPTZ — usado pelo job de limpeza)
6. **`outbox_events`** *(consistência banco ↔ fila — RNF02)*
   - `id` (BIGSERIAL PK), `tracking_id` (UUID FK), `category`, `event_type` (`ENQUEUE_SEND`), `available_at`, `published_at` (nullable), `created_at`.
7. **`idempotency_keys`** *(RF12)*
   - `api_key_id` (UUID), `idempotency_key` (VARCHAR), `request_hash` (CHAR 64), `response_status` (INT), `response_body` (JSONB), `expires_at` (TIMESTAMPTZ — `created_at + 24h`).
   - PK composta `(api_key_id, idempotency_key)`.
   - Se a mesma chave for reenviada com **hash de corpo diferente**, retornar `409 Conflict`.

### Índices recomendados
- `emails (status, scheduled_at) WHERE status = 'AGENDADO'` (scheduler rápido)
- `emails (api_key_id, batch_id) WHERE batch_id IS NOT NULL` (consulta de lote)
- `emails (created_at) WHERE anonymized_at IS NULL` (job LGPD de 90 dias)
- `outbox_events (available_at) WHERE published_at IS NULL` (dispatcher rápido)

---

## 4. Pipeline de Processamento

### Entrada (`POST /v1/emails` e `POST /v1/emails/batch`)
1. Limite de tamanho do body HTTP (`10 MB` → `413 Payload Too Large`).
2. Autenticação via `X-API-Key` (`401 Unauthorized` se ausente/inválida/revogada).
3. *Rate limit* no Redis (`429 Too Many Requests` + `Retry-After` + `X-RateLimit-*`).
4. Verificação de `Idempotency-Key` (retorna resposta salva se já processada com mesmo hash; `409` se hash divergir).
5. Validação *all-or-nothing* (**RN04**): schema, `body_text`/`body_html`, `addr-spec` sem CRLF, limite de 50 destinatários, deduplicação entre `to`/`cc`/`bcc`, `scheduled_at` entre +1 min e +90 dias, anexos Base64 válidos ≤ 7,5 MB decodificados + extensões bloqueadas + allowlist MIME + *magic bytes*, autorização de domínio `from` (**RN03** → `403`).
6. Sanitização de `body_html`.
7. Persistência de payload temporário (S3 ou `email_payloads`) e transação PostgreSQL (`batches`, `emails`, `outbox_events` se imediato, `idempotency_keys`).
8. Retorno `202 Accepted` com `tracking_id` (e `batch_id` no lote).

### Retentativa e DLQ (RNF03 / RN06)
- **Backoff sugerido:** tentativa 1 imediata → tentativa 2 após ~30 s + jitter → tentativa 3 após ~2 min + jitter → tentativa 4 (se configurado) após ~10 min + jitter.
- **Erro transitório** (timeout, queda de rede, DNS temporário, SMTP `4xx`): volta para `PENDENTE` com `next_retry_at` preenchido.
- **Erro permanente** (SMTP `5xx`, auth inválida, payload ausente/corrompido): transiciona direto para `FALHA` sem retry e registra `error_code`/`error_message` sanitizados.
- **Esgotamento de tentativas:** marca `FALHA`, envia metadados mínimos (sem `bcc`, corpo ou anexos) para a fila/registro DLQ e dispara alerta.

### Retenção e LGPD (RNF07)
Job agendado diário/horário:
- Remove `email_payloads` / objetos S3 (incluindo `bcc_addresses` e anexos):
  - **24 h** após `ENVIADO` ou `CANCELADO`.
  - **7 dias** após `FALHA`.
- Após **90 dias** de `created_at`: exclui fisicamente ou anonimiza `from_address`, `to_addresses`, `cc_addresses`, `subject` e `error_message`, preenchendo `anonymized_at`.
- Remove registros expirados de `idempotency_keys` (> 24 h) e `outbox_events` já publicados (> 7 dias).

---

## 5. Estrutura Sugerida de Projeto

```text
src/
├── config/           # Variáveis de ambiente validadas (Zod)
├── http/             # Fastify, plugins (auth, rate-limit, idempotency, openapi), rotas /v1, /health, /ready
├── modules/
│   ├── emails/       # Casos de uso (enviar, lote, cancelar, consultar), validação e sanitização
│   ├── attachments/  # Decode Base64, allowlist MIME, magic bytes, storage adapter
│   └── api-keys/     # Verificação de hash e domínios autorizados
├── workers/          # Consumer BullMQ, outbox dispatcher, scheduler, cleaner LGPD
├── providers/        # Interface MailProvider + implementação SMTP (Nodemailer)
├── db/               # Migrations, client PostgreSQL, repositórios
└── observability/    # Logger estruturado com redaction + métricas
scripts/
└── manage-keys.ts    # CLI para criar/rotacionar/revogar API Keys e domínios (RF11)
```

---

## 6. Próximos Passos Sugeridos
1. Validar o contrato [openapi.yaml](./openapi.yaml) e ajustar eventuais campos/códigos.
2. Criar o `docker-compose.yml` de desenvolvimento (PostgreSQL, Redis, MinIO e Mailpit para testar SMTP localmente).
3. Implementar migrations do banco + CLI de chaves (`RF11`).
4. Implementar API de ingestão, dispatcher/scheduler, worker SMTP e job LGPD com testes automatizados (unitários e integração).
