# Viese

Plataforma SaaS B2B white-label para orquestração de pagamentos, split contábil, contas digitais e liquidação bancária, com Supabase como backend central.

## Arquitetura

O Viese combina Supabase PostgreSQL com RLS, Edge Functions em Deno/TypeScript, Supabase Vault, pg_cron e webhooks para orquestrar os motores de pagamento, ledger, core banking e liquidação.

### Repositórios de referência

- [Supabase](https://github.com/supabase/supabase) — PostgreSQL, RLS, Vault, Edge Functions e automações.
- [OwnPay](https://github.com/own-pay/OwnPay) — painel white-label e gestão multi-tenant.
- [Hyperswitch](https://github.com/juspay/hyperswitch) — roteamento de pagamentos e cofre PCI.
- [Formance Ledger](https://github.com/formancehq/ledger) — partidas dobradas e splits.
- [Apache Fineract](https://github.com/apache/fineract) — core banking e carteiras digitais.
- [Moov ACH](https://github.com/moov-io/ach) — lotes de liquidação ACH.
- [Cobrança API](https://github.com/Maxwbh/cobranca-api) — referência para Pix, boleto e CNAB no Brasil.

### Fluxo

```mermaid
flowchart LR
  C[Cliente] --> S[Supabase PostgreSQL + RLS]
  C --> W[Edge Function hyperswitch-webhook]
  W --> O[Edge Function payment-orchestrator]
  O --> H[Hyperswitch]
  O --> L[Formance Ledger]
  O --> F[Apache Fineract]
  O --> Q[(payout_queue)]
  O --> P[OwnPay]
  Q --> V[Edge Function payout-worker]
  V --> M[Moov ACH]
  V --> X[Conector Pix/CNAB]
  W -. falhas .-> D[(dead_letter_queue)]
```

## Regras de split

Para cada pagamento aprovado, o orquestrador divide o valor em partidas dobradas:

- 85% para a conta disponível do lojista.
- 10% para a conta de taxa do marketplace.
- 5% para a receita da Viese.

Os valores são convertidos para unidades menores e os assets usam a forma `XXX/2`. O split é registrado no Formance Ledger e no Supabase, e o valor líquido é creditado na carteira do lojista no Fineract antes da entrada na fila de payout.

## Deploy 100% pelo navegador

1. Crie um projeto no Supabase e anote `Project Ref`, `Project URL`, `service_role key` e a senha do banco.
2. No GitHub, abra **Settings → Secrets and variables → Actions** e configure:
   - `SUPABASE_PROJECT_REF`
   - `SUPABASE_ACCESS_TOKEN`
   - `SUPABASE_DB_PASSWORD`
   - `SUPABASE_URL`
   - `SUPABASE_SERVICE_ROLE_KEY`
   - as variáveis dos motores listadas em `.env.example`.
3. No Supabase, abra **SQL Editor** e execute `supabase/migrations/20260101000000_init_veltro_core.sql` se quiser aplicar a migration manualmente.
4. No Supabase, abra **Edge Functions → Secrets** e cadastre as mesmas variáveis de runtime dos motores.
5. Faça push para `main`. A action [deploy-supabase.yml](.github/workflows/deploy-supabase.yml) vincula o projeto, publica as migrations e implanta as três Edge Functions.
6. Para a stack de motores, importe [infra/docker-compose.yml](infra/docker-compose.yml) no Coolify, Railway ou Portainer e preencha as variáveis de `.env.example` na interface do provedor.

Nenhuma credencial real deve ser versionada. O arquivo `.env.example` contém apenas nomes de variáveis vazios.

## Estrutura

- `supabase/migrations/` — schema, constraints e políticas RLS.
- `supabase/functions/hyperswitch-webhook/` — Recebe e valida webhooks de pagamento.
- `supabase/functions/payment-orchestrator/` — Executa split, depósito e enqueue de payout.
- `supabase/functions/payout-worker/` — Processa liquidações ACH e Pix/CNAB.
- `infra/docker-compose.yml` — Stack visual dos motores.
- `docs/openapi.yaml` — Contrato OpenAPI unificado.
- `docs/SECURITY_CHECKLIST.md` — Checklist de RLS, Vault e operação non-custodial.
