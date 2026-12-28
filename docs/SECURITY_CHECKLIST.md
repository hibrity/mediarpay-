# Checklist de segurança Mediarpay Serverless

## RLS e tenants

- [ ] Confirmar RLS em todas as tabelas do Supabase.
- [ ] Validar `current_tenant_id()` como `security definer` baseado em `owner_id = auth.uid()`.
- [ ] Testar isolamento entre dois tenants.
- [ ] Confirmar que `route-payment` só processa transactions do tenant do caller.
- [ ] Confirmar que `process-payout` aceita somente calls `service_role`.

## Vault e gateways

- [ ] Confirmar que `create_tenant_gateway_secret` grava keys em `vault.secrets`.
- [ ] Confirmar que `tenant_gateways` guarda somente `vault_secret_id`.
- [ ] Confirmar que `get_tenant_gateway_secret` aceita somente `service_role`.
- [ ] Não versionar credenciais reais no repositório.

## Ledger e wallets

- [ ] Confirmar que `split_payment` é atômico e usa 85/10/5.
- [ ] Confirmar que o trigger de `ledger_entries` atualiza available e pending balances.
- [ ] Confirmar que `request_payout` valida saldo disponível antes de mover valores.
- [ ] Confirmar que `settle_payout` só executa com payout em `processing`.

## Liquidação Pix

- [ ] Confirmar que `process-payout` usa Asaas ou Efí via REST.
- [ ] Confirmar retries limitados e dead letter após cinco falhas.
- [ ] Confirmar que settlement evita duplicação de transferência.

## Non-custodial

- [ ] Lojista mantém custódia das próprias keys.
- [ ] Revisar KYC/AML e residência fiscal antes de operar com dinheiro real.
- [ ] Manter auditoria e alertas de movimento anômalo.
