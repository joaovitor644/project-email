# Especificação de Requisitos do Sistema de Envio de E-mails

Este documento define os requisitos funcionais, requisitos não funcionais, regras de negócio e limites de escopo para a v1 da API de envio, agendamento, cancelamento, consulta e auditoria de e-mails.

> **Padrão de nomenclatura:** Os nomes de campos do contrato JSON e cabeçalhos seguem `snake_case` em inglês (ex.: `tracking_id`, `scheduled_at`). Os estados do ciclo de vida permanecem em português em caixa alta (`PENDENTE`, `AGENDADO`, etc.).

---

## 1. Requisitos Funcionais (RF)

| ID | Nome | Descrição |
|---|---|---|
| **RF01** | **Recepção de Requisição JSON** | O sistema deve expor endpoints HTTP REST que aceitem payloads em JSON (`Content-Type: application/json`), com contrato documentado em OpenAPI/Swagger. |
| **RF02** | **Estrutura de Dados do E-mail** | Cada e-mail deve conter obrigatoriamente `from` (remetente), `to` (lista de destinatários principais) e `subject` (assunto). Campos opcionais suportados: `cc` (lista), `bcc` (lista), `body_text`, `body_html`, `attachments` (lista), `category` e `scheduled_at`. |
| **RF03** | **Validação de Conteúdo Mínimo** | O sistema deve exigir que pelo menos um dos formatos de mensagem (`body_text` ou `body_html`) seja fornecido e não esteja vazio. |
| **RF04** | **Suporte a Anexos** | O sistema deve permitir o envio de arquivos anexos codificados em Base64, contendo obrigatoriamente `filename`, `content_type` (MIME) e `content_base64` válido. |
| **RF05** | **Agendamento de Envio** | O sistema deve permitir programar o envio futuro através do campo `scheduled_at` no padrão ISO 8601 com timezone explícito (ex.: `2026-12-24T12:00:00Z` ou com offset), normalizado e armazenado em UTC. |
| **RF06** | **Cancelamento de Agendamento** | O sistema deve disponibilizar um endpoint para cancelar o envio de um e-mail via `tracking_id` enquanto ele estiver em `AGENDADO` (ou `PENDENTE`, caso ainda não tenha sido iniciado por um worker). Tentativas de cancelar e-mails em `PROCESSANDO`, `ENVIADO`, `FALHA` ou `CANCELADO` devem retornar `409 Conflict`. |
| **RF07** | **Envio em Lote (Batch)** | O sistema deve permitir o envio de 1 a 5 e-mails em uma única requisição. A requisição de lote deve gerar um `batch_id` identificador do lote e um `tracking_id` independente para cada e-mail. |
| **RF08** | **Categorização e Priorização** | O sistema deve aceitar o campo opcional `category` com valores fechados: `transacional`, `alerta` ou `marketing` (valor padrão: `transacional`). As filas devem priorizar/isolar categorias para impedir que picos de `marketing` atrasem envios `transacional` e `alerta`. |
| **RF09** | **Armazenamento para Auditoria** | O sistema deve persistir em banco de dados o histórico das solicitações contendo: `tracking_id`, `batch_id` (quando aplicável), identificador da API Key proprietária, `from`, `to`, `cc`, quantidade de destinatários em `bcc` (sem expor seus endereços nas respostas de consulta), `subject`, `category`, `status`, `attempt_count`, `next_retry_at`, `scheduled_at`, timestamps (`created_at`, `updated_at`, `sent_at`, `cancelled_at`) e detalhes sanitizados do erro (`error_code`, `error_message`), quando houver. |
| **RF10** | **Consulta de Status de Processamento** | O sistema deve disponibilizar endpoints autenticados distintos para consultar o status atual de um e-mail individual (por `tracking_id`) e de um lote (por `batch_id`), retornando o estado de processamento/envio (e não a confirmação de entrega na caixa de entrada final). |
| **RF11** | **Gestão de Chaves de API e Domínios** | O sistema deve permitir provisionar, associar domínios autorizados, rotacionar e revogar chaves de API. Na v1, essa gestão pode ocorrer via CLI, seed seguro ou endpoint administrativo restrito e separado da API pública de envio. |
| **RF12** | **Idempotência de Requisição** | Os endpoints de envio devem suportar opcionalmente o cabeçalho `Idempotency-Key` (com janela de deduplicação de 24 horas por API Key), garantindo que retentativas de rede do cliente não gerem envios duplicados. |

---

## 2. Requisitos Não Funcionais (RNF)

| ID | Nome | Descrição |
|---|---|---|
| **RNF01** | **Autenticação e Autorização via Cabeçalho** | Na v1, a autenticação deve ser feita obrigatoriamente pelo cabeçalho `X-API-Key` (nunca no corpo ou na query string). As chaves devem ser armazenadas apenas como hash seguro. Endpoints de consulta e cancelamento devem validar que o recurso pertence à API Key autenticada (isolamento multi-tenant), retornando `404 Not Found` para recursos de terceiros a fim de evitar enumeração de IDs. |
| **RNF02** | **Processamento Assíncrono e Consistência** | O envio deve ser desacoplado do ciclo HTTP via mensageria (ex.: Redis/BullMQ, RabbitMQ), retornando `202 Accepted` com `tracking_id` (e `batch_id` em lote). Para evitar perda ou inconsistência entre banco e fila (*dual-write*), o sistema deve adotar *Transactional Outbox* ou rotina de reconciliação. Corpo e anexos não devem trafegar como payloads grandes no broker: devem ser armazenados temporariamente em armazenamento separado (tabela dedicada ou object storage) e referenciados por ID na mensagem. |
| **RNF03** | **Resiliência, Retentativa e DLQ** | O sistema deve realizar no mínimo 3 tentativas automáticas com backoff exponencial e *jitter* exclusivamente para **falhas transitórias** (conforme RN06). Falhas permanentes não devem sofrer retry. Ao esgotar as tentativas, o evento deve ser marcado como `FALHA` e encaminhado para uma *Dead Letter Queue* (DLQ) com emissão de alerta operacional. |
| **RNF04** | **Validação e Sanitização** | Endereços de e-mail (`from`, `to`, `cc`, `bcc`) devem ser validados contra um subconjunto estrito da RFC 5322 (`addr-spec`). Deve haver proteção contra injeção de cabeçalhos (CRLF `\r` / `\n`) em `from`, destinatários, `subject` e `filename`. Destinatários duplicados entre `to`, `cc` e `bcc` devem ser deduplicados antes do envio. O `body_html` deve ser sanitizado com allowlist compatível com HTML de e-mail (preservando layout/tabelas e CSS inline seguro, removendo scripts e vetores ativos). |
| **RNF05** | **Limites de Payload, Destinatários e Anexos** | Limites máximos obrigatórios: **(a)** 10 MB para o payload total da requisição HTTP; **(b)** 7,5 MB somando todos os anexos decodificados por e-mail (considerando overhead de ~33% do Base64); **(c)** 50 destinatários somados (`to` + `cc` + `bcc`) por e-mail; **(d)** 255 caracteres para `subject` e 1 MB por campo de corpo (`body_text`/`body_html`). Extensões executáveis ou perigosas (`.exe`, `.bat`, `.sh`, `.cmd`, `.ps1`, `.msi`, `.vbs`, `.scr`, `.jar`, `.js`) devem ser bloqueadas em conjunto com allowlist de MIME types e verificação de assinatura (*magic bytes*). |
| **RNF06** | **Controle de Vazão (Rate Limiting)** | A API deve limitar requisições por API Key (padrão inicial: 60 requisições/minuto), além de suportar cota configurável por volume de destinatários/dia. Requisições excedentes devem retornar `429 Too Many Requests` com cabeçalhos `Retry-After` e `X-RateLimit-*`. |
| **RNF07** | **Privacidade e Retenção de Dados (LGPD)** | Corpo e anexos armazenados temporariamente devem ser expurgados após o término do ciclo de vida (ex.: até 24 horas após `ENVIADO` ou `CANCELADO`, e até 7 dias após `FALHA` para análise). Logs de auditoria de metadados devem expirar em até 90 dias, mediante exclusão física ou anonimização de dados pessoais (incluindo endereços, `subject` e trechos identificáveis em `error_message`). |
| **RNF08** | **Segurança de Transporte e Entregabilidade** | A API deve operar sob HTTPS/TLS em produção e a comunicação com o provedor/servidor SMTP deve exigir TLS e timeouts explícitos de conexão e leitura. Domínios autorizados (RN03) devem possuir configuração adequada de SPF, DKIM e DMARC. |
| **RNF09** | **Observabilidade e Saúde da Aplicação** | O sistema deve emitir logs estruturados (sem registrar chaves de API, corpo, anexos ou endereços `bcc`), expor métricas operacionais (tamanho de fila, latência, taxa de erro, retries e DLQ) e disponibilizar endpoints `/health` e `/ready`. |
| **RNF10** | **Metas de Desempenho (v1)** | Como referência inicial para dimensionamento, requisições válidas sem anexos grandes devem ter tempo de resposta p95 inferior a 500 ms até o retorno `202 Accepted`. |

---

## 3. Regras de Negócio (RN)

- **RN01 - Limite e Estrutura do Lote**: Nenhuma requisição de lote pode estar vazia (`[]`) ou conter mais de 5 e-mails. Violações devem ser rejeitadas com HTTP `400 Bad Request`.
- **RN02 - Janela Válida de Agendamento**: O campo `scheduled_at`, quando informado, deve estar estritamente no futuro, com **antecedência mínima de 1 minuto** e **máxima de 90 dias** em relação ao horário atual do servidor (UTC). Valores fora dessa janela devem retornar `400 Bad Request`.
- **RN03 - Autorização de Domínio do Remetente**: O domínio do endereço `from` deve estar previamente cadastrado, ativo e vinculado à API Key utilizada na requisição. Caso contrário, a requisição deve ser rejeitada com `403 Forbidden`.
- **RN04 - Atomicidade na Validação vs Isolamento no Processamento**: A validação de entrada de um lote é *all-or-nothing*: se qualquer item falhar em validação estrutural (formato, tamanho, anexos, agendamento) ou de autorização de domínio (RN03), toda a requisição é rejeitada (`400` ou `403`) e nenhum e-mail é enfileirado. Uma vez aceita a requisição (`202 Accepted`), o processamento de cada e-mail é individualizado, garantindo que a falha de envio de um item não bloqueie os demais.
- **RN05 - Ciclo de Vida e Transições Permitidas**: O status do e-mail na auditoria deve seguir estritamente os estados e transições abaixo. O cancelamento deve ser executado de forma atômica (ex.: atualização condicional no banco) para evitar condição de corrida com workers:
  - `PENDENTE`: Recebido e aguardando processamento imediato na fila.
  - `AGENDADO`: Aguardando o horário `scheduled_at` para ser liberado à fila de envio.
  - `PROCESSANDO`: Em tentativa ativa de comunicação com o servidor SMTP.
  - `ENVIADO`: Aceito/transmitido com sucesso pelo servidor SMTP de destino/relay (não garante leitura ou ausência de bounce posterior).
  - `FALHA`: Encerrado por erro permanente ou após esgotar todas as tentativas de envio.
  - `CANCELADO`: Cancelado antes do início do envio pelo worker.

  | Estado atual | Transições permitidas |
  |---|---|
  | `PENDENTE` | `PROCESSANDO`, `CANCELADO` |
  | `AGENDADO` | `PENDENTE`, `PROCESSANDO`, `CANCELADO` |
  | `PROCESSANDO` | `ENVIADO`, `PENDENTE` (retry), `FALHA` |
  | `ENVIADO` | *(estado terminal)* |
  | `FALHA` | *(estado terminal)* |
  | `CANCELADO` | *(estado terminal)* |

- **RN06 - Classificação de Erros para Retry**:
  - **Transitórios (elegíveis para retry):** timeouts, quedas de conexão, erros temporários de rede/DNS e respostas SMTP `4xx` (ex.: `421`, `450`, `451`, `452`).
  - **Permanentes (sem retry, falha imediata):** respostas SMTP `5xx` (ex.: `550` caixa inexistente, rejeição de política/autenticação), erro de autenticação SMTP por credencial inválida ou payload inválido após validação.
- **RN07 - Privacidade de Cópia Oculta (`bcc`)**: Endereços informados em `bcc` devem ser utilizados exclusivamente no envelope SMTP do disparo e **nunca** retornados em texto claro em endpoints de consulta nem registrados em logs da aplicação.

---

## 4. Fora de Escopo (v1)

Os itens abaixo não fazem parte da v1 e devem ser especificados separadamente caso passem a ser necessários:

- Webhooks ou notificações ativas de entrega real, *bounces*, reclamações de spam ou abertura/clique.
- Armazenamento e renderização de templates dinâmicos de e-mail pela API.
- Suporte a `reply_to` e cabeçalhos SMTP customizados.
- Gestão automática de descadastro (`List-Unsubscribe`) e lista de supressão para envios de `marketing` *(recomenda-se implementar antes de habilitar `marketing` em produção)*.
- Autenticação via OAuth2/JWT (`Authorization: Bearer <token>`).
