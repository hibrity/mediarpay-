# Checklist de segurança

## Row Level Security

- [ ] Confirmar que RLS está habilitado em `tenants`, `tenant_gateways`, `transactions`, `ledger_splits`, `payout_queue` e `dead_letter_queue`.
- [ ] Validar que todas as policies usam `public.current_tenant_id()` derivado do claim `tenant_id` do JWT.
- [ ] Testar com dois tenants diferentes e confirmar que nenhum acessa dados do outro.
- [ ] Confirmar que `anon` não tem acesso às tabelas.
- [ ] Confirmar que `authenticated` não pode alterar status de pagamento, splits ou payouts.
- [ ] Usar `service_role` somente nas Edge Functions e nunca no frontend.

## Supabase Vault e secrets

- [ ] Armazenar chaves dos tenants no Supabase Vault e referenciá-las por `vault_secret_id` em `tenant_gateways`.
- [ ] Não versionar credenciais reais no repositório, no Docker Compose ou nas migrations.
- [ ] Configurar secrets das Edge Functions no dashboard do Supabase ou via GitHub Actions.
- [ ] Rotacionar `HYPERSWITCH_WEBHOOK_SECRET`, chaves de API e tokens de autenticação periodicamente.
- [ ] Restringir o access token do GitHub e o service role key com as menores permissões possíveis.

## Webhooks e idempotência

- [ ] Validar HMAC-SHA256 do corpo bruto antes de processar qualquer evento.
- [ ] Garantir unicidade de `transactions.idempotency_key`.
- [ ] Tratar eventos duplicados sem repetir split, depósito ou payout.
- [ ] Registrar falhas em `dead_letter_queue` com payload e mensagem de erro.
- [ ] Limitar retries de payout a cinco tentativas antes de mover para dead letter.

## Operação non-custodial

- [ ] Confirmar que a Viese não custodia keys privadas dos lojistas.
- [ ] Confirmar que keys de cofre PCI ficam no Hyperswitch ou no Vault, nunca no banco de dados.
- [ ] Documentar responsável pela custódia de fundos e pelas chaves de liquidação.
- [ ] Revisar requisitos de KYC/AML, residente fiscal e licença antes de operar com dinheiro real.
- [ ] Manter auditoria de acesso administrativo e alertas para movimento anômalo.

## Deploy

- [ ] Revisar o diff antes de publicar migrations em produção.
- [ ] Fazer backup do PostgreSQL antes de aplicar schema novo.
- [ ] Validar que o workflow não expõe segredos nos logs.
- [ ] Testar deploy em staging antes de liberar para produção.
