# Mediarpay Serverless

Plataforma SaaS B2B white-label para roteamento de pagamentos, split contábil, carteiras digitais e liquidación Pix, usando somente **GitHub Pages + Supabase**. Não há contêineres Docker no fluxo principal.

## Arquitetura

- **GitHub Pages**: painel white-label React/Vite.
- **Supabase PostgreSQL**: tenants, gateways, transactions, ledger_entries, wallets, payout_queue e dead_letter_queue com RLS.
- **Supabase Edge Functions**: `route-payment` e `process-payout`.
- **Supabase Vault**: chaves de API de cada lojista.
- **RPCs atômicos**: split de pagamento, solicitação de saque e settlement de payout.

```mermaid
flowchart LR
  P[Painel no GitHub Pages] --> S[Supabase Auth + RLS]
  R[Edge Function route-payment] --> G[Gateway primário]
  R --> F[Gateway secundário]
  R --> L[RPC split_payment]
  L --> E[(ledger_entries)]
  E --> W[(wallets)]
  W --> Q[(payout_queue)]
  Q --> V[Edge Function process-payout]
  V --> X[Pix Asaas/Efí]
  V --> S2[RPC settle_payout]
```

## Regras financeiras

- `route-payment` tenta o gateway primário e faz fallback automático para o secundario.
- `split_payment` registra partidas dobradas em `ledger_entries` com **85% lojista, 10% marketplace e 5% Mediarpay**.
- O trigger de `ledger_entries` atualiza `wallets.available_balance` e `wallets.pending_balance`.
- `request_payout` move valor de disponível para pendente de forma atômica.
- `process-payout` executa Pix via Asaas/Efí e `settle_payout` fecha a liquidação.

## Módulo Cripto

- `/crypto`: landing page para lojistas aceitarem USDT TRC-20/Polygon, USDC e Bitcoin.
- `/checkout/crypto/:chargeId`: checkout público com QR Code, endereço copiável, cotação de 15 minutos e atualização via Supabase Realtime.
- Dashboard → **Módulo Cripto (Plug & Play)**: cadastro de carteiras, geração de links, API Key e snippet de integração.
- Modos de operação: **Direto (Non-Custodial On-Chain)** e **Motor Dedicado (BTCPay Server/Bitcart)** com Greenfield API, Store ID e Lightning.
- Backend: `crypto-create-charge` e `crypto-verify-worker`, com webhooks `InvoiceSettled` e `invoice_paid`, HMAC e registro em `ledger_entries`.

## Deploy 100% pelo navegador

1. No Supabase, execute `supabase/migrations/20260101000000_init_mediarpay.sql` no SQL Editor.
2. No GitHub, configure as secrets de Actions com os valores de `.env.example`.
3. No Supabase, cadastre as secrets das Edge Functions.
4. Cada push para `main` executa [deploy-pages.yml](.github/workflows/deploy-pages.yml) para publicar a pasta `demo` e [deploy-supabase.yml](.github/workflows/deploy-supabase.yml) para migrations e Functions.
5. Para Pix real, cadastre as chaves de Asaas ou Efí no painel do lojista; elas ficam no Vault.

Nenhuma credencial real deve ser versionada.
