# Checklist de segurança Mediarpay

## Row Level Security

- [ ] Confirmar que RLS está habilitado em `tenants`, `tenant_gateways`, `transactions`, `ledger_splits`, `payout_queue` e `dead_letter_queue`.
- [ ] Validar que `public.current_tenant_id()` é `security definer` e resolve o tenant pelo `owner_id = auth.uid()`.
- [ ] Testar com dois tenants diferentes e confirmar isolamento completo por `tenant_id`.
- [ ] Confirmar que `anon` não tem acesso às tabelas.
- [ ] Confirmar que usuários autenticados não podem alterar status de pagamento, splits ou payouts.
- [ ] Usar `service_role` somente nas Edge Functions e nunca no frontend.

## Supabase Vault e secrets

- [ ] Confirmar que `create_tenant_gateway_secret` grava a chave do lojista em `vault.secrets`.
- [ ] Confirmar que `tenant_gateways` armazena somente `vault_secret_id`, nunca a chave em texto.
- [ ] Não versionar credenciais reais no repositório, no Docker Compose ou nas migrations.
- [ ] Configurar secrets das Edge Functions no dashboard do Supabase ou via GitHub Actions.
- [ ] Rotacionar `HYPERSWITCH_WEBHOOK_SECRET`, chaves de API e tokens periodicamente.

## Webhooks e idempotência

- [ ] Validar HMAC-SHA256 do corpo bruto antes de processar eventos.
- [ ] Garantir unicidade de `transactions.idempotency_key`.
- [ ] Tratar eventos duplicados sem repetir split, depósito ou payout.
- [ ] Registrar falhas em `dead_letter_queue` com payload e erro.
- [ ] Limitar retries de payout a cinco tentativas antes de dead letter.

## Non-custodial no Brasil

- [ ] Confirmar que o lojista mantém custódia das próprias keys de API.
- [ ] Confirmar que keys de cofre PCI ficam no Hyperswitch ou no Vault.
- [ ] Documentar responsável pela custódia de fundos e liquidação Pix/CNAB/ACH.
- [ ] Revisar KYC/AML, residência fiscal e licenças antes de operar com dinheiro real.
- [ ] Manter auditoria de acesso administrativo e alertas de movimento anômalo.

## Deploy

- [ ] Revisar o diff antes de publicar migrations em produção.
- [ ] Fazer backup do PostgreSQL antes de aplicar schema novo.
- [ ] Validar que os workflows não expõem segredos nos logs.
- [ ] Testar Pages, Supabase e contêineres em staging antes de produção.
