# Mediarpay

Plataforma SaaS B2B white-label para intermediação e roteamento de pagamentos, split contábil em tempo real, contas digitais e liquidação bancária Pix/CNAB no Brasil e ACH internacional.

## Arquitetura

O Mediarpay usa GitHub Pages para o painel white-label em React/Vite e Supabase para PostgreSQL com RLS, Edge Functions, Vault e automações. Os motores financeiros especializados podem ser hospedados visualmente em Coolify, Easypanel ou Koyeb.

### Repositórios de referência

- [Supabase](https://github.com/supabase/supabase)
- [Hyperswitch](https://github.com/juspay/hyperswitch)
- [Formance Ledger](https://github.com/formancehq/ledger)
- [Apache Fineract](https://github.com/apache/fineract)
- [Moov ACH](https://github.com/moov-io/ach)
- [Efí](https://github.com/efipag) e [Asaas](https://github.com/asaas) como referências para conexões Pix/CNAB.

```mermaid
flowchart LR
  P[Painel React no GitHub Pages] --> S[Supabase Auth + PostgreSQL RLS]
  H[Webhook Hyperswitch] --> O[Edge Function payment-orchestrator]
  O --> L[Formance Ledger]
  O --> F[Apache Fineract]
  O --> Q[(payout_queue)]
  Q --> V[Edge Function payout-worker]
  V --> B[Pix/CNAB]
  V --> A[Moov ACH]
  O -. falhas .-> D[(dead_letter_queue)]
```

## Deploy 100% pelo navegador

1. No GitHub, configure as secrets de Actions e Pages com os valores de `.env.example`.
2. No Supabase, execute `supabase/migrations/20260101000000_init_mediarpay.sql` no SQL Editor.
3. Cadastre as secrets das Edge Functions no dashboard do Supabase.
4. Cada push para `main` executa [deploy-pages.yml](.github/workflows/deploy-pages.yml) para o frontend e [deploy-supabase.yml](.github/workflows/deploy-supabase.yml) para migrations e Functions.
5. Importe [infra/docker-compose.yml](infra/docker-compose.yml) no Coolify, Easypanel ou Koyeb e preencha as variáveis de `.env.example`.

Nenhuma credencial real deve ser versionada.

## Estrutura

- `frontend/` — painel white-label React, Vite, TypeScript e Tailwind.
- `supabase/migrations/` — schema, RLS e trigger de tenant no Auth.
- `supabase/functions/` — webhook, orquestração e worker de liquidação.
- `infra/docker-compose.yml` — stack visual dos motores.
- `docs/` — OpenAPI e checklist de segurança.
