import { createClient } from 'npm:@supabase/supabase-js@2';

type CryptoChargeRow = {
  id: string;
  tenant_id: string;
  asset: string;
  network: string;
  crypto_amount: string;
  status: string;
  expires_at: string;
  provider: string;
  external_charge_id: string | null;
};

type Supabase = ReturnType<typeof createClient>;

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function requiredEnv(name: string) {
  const value = Deno.env.get(name);
  if (!value) {
    throw new Error(`Missing environment variable: ${name}`);
  }
  return value;
}

async function hmacSha256(secret: string, body: string) {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const signature = await crypto.subtle.sign('HMAC', key, encoder.encode(body));
  return Array.from(new Uint8Array(signature))
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');
}

function safeEqual(left: string, right: string) {
  if (left.length !== right.length) {
    return false;
  }
  let difference = 0;
  for (let index = 0; index < left.length; index += 1) {
    difference |= left.charCodeAt(index) ^ right.charCodeAt(index);
  }
  return difference === 0;
}

function isServiceRoleRequest(request: Request) {
  try {
    const authorization = request.headers.get('Authorization') ?? '';
    const token = authorization.replace(/^Bearer /, '');
    const payload = JSON.parse(atob(token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))) as { role?: string };
    return payload.role === 'service_role';
  } catch {
    return false;
  }
}

async function confirmCharge(supabase: Supabase, charge: CryptoChargeRow, txHash: string) {
  if (charge.status === 'confirmed') {
    return false;
  }
  if (new Date(charge.expires_at).getTime() < Date.now()) {
    await supabase.from('crypto_charges').update({ status: 'expired' }).eq('id', charge.id);
    throw new Error('Charge expired');
  }

  const { error: updateError } = await supabase
    .from('crypto_charges')
    .update({
      status: 'confirmed',
      payment_tx_id: txHash,
      confirmed_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    })
    .eq('id', charge.id)
    .eq('status', 'pending');
  if (updateError) {
    throw updateError;
  }

  const { data: existingEntry } = await supabase
    .from('ledger_entries')
    .select('id')
    .eq('account', `@crypto:${charge.id}:clearing`)
    .limit(1);
  if (!existingEntry || existingEntry.length === 0) {
    const assetLabel = `${charge.asset}/${charge.network}`;
    const { error: ledgerError } = await supabase.from('ledger_entries').insert([
      {
        tenant_id: charge.tenant_id,
        entry_type: 'debit',
        account: `@crypto:${charge.id}:clearing`,
        amount: charge.crypto_amount,
        asset: assetLabel,
        description: `crypto charge ${charge.id}`,
      },
      {
        tenant_id: charge.tenant_id,
        entry_type: 'credit',
        account: `@crypto-merchant:${charge.tenant_id}:available`,
        amount: charge.crypto_amount,
        asset: assetLabel,
        description: 'merchant crypto credit',
      },
    ]);
    if (ledgerError) {
      throw ledgerError;
    }
  }
  return true;
}

async function fireStoreWebhook(supabase: Supabase, charge: CryptoChargeRow, txHash: string) {
  const { data: tenant, error } = await supabase
    .from('tenants')
    .select('crypto_webhook_secret,crypto_webhook_url')
    .eq('id', charge.tenant_id)
    .single();
  if (error) {
    throw error;
  }
  if (!tenant.crypto_webhook_url || !tenant.crypto_webhook_secret) {
    return;
  }

  try {
    const payload = JSON.stringify({
      event: 'charge.confirmed',
      charge_id: charge.id,
      status: 'confirmed',
      asset: charge.asset,
      network: charge.network,
      crypto_amount: charge.crypto_amount,
      tx_hash: txHash,
    });
    const signature = await hmacSha256(tenant.crypto_webhook_secret, payload);
    const response = await fetch(tenant.crypto_webhook_url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-mediarpay-signature': signature,
        'x-mediarpay-event': 'charge.confirmed',
      },
      body: payload,
    });
    if (!response.ok) {
      throw new Error(`Store webhook failed: ${response.status}`);
    }
  } catch (error) {
    await supabase.from('dead_letter_queue').insert({
      tenant_id: charge.tenant_id,
      transaction_id: null,
      source_table: 'crypto-webhook',
      payload: { charge_id: charge.id, tx_hash: txHash },
      error: error instanceof Error ? error.message : 'Store webhook failed',
    });
  }
}

Deno.serve(async (request) => {
  try {
    if (request.method !== 'POST') {
      return jsonResponse({ error: 'Method not allowed' }, 405);
    }

    const rawBody = await request.text();
    const body = JSON.parse(rawBody) as Record<string, unknown> & {
      chargeId?: string;
      txHash?: string;
      signature?: string;
      event?: string;
      invoiceId?: string;
      invoice_id?: string;
      invoice?: { id?: string };
    };
    const serviceRoleCall = isServiceRoleRequest(request);
    const supabase = createClient(
      requiredEnv('SUPABASE_URL'),
      requiredEnv('SUPABASE_SERVICE_ROLE_KEY'),
      { auth: { persistSession: false } },
    );

    const event = String(body.event ?? body.type ?? '');
    const invoice = body.invoice;
    const invoiceId = String(body.invoiceId ?? body.invoice_id ?? invoice?.id ?? body.id ?? '');
    const isDedicatedWebhook = event === 'InvoiceSettled' || event === 'invoice_paid' || Boolean(invoiceId);
    const signature = request.headers.get('x-crypto-signature') ??
      request.headers.get('x-btcpay-signature') ??
      request.headers.get('x-bitcart-signature') ??
      body.signature;

    if (isDedicatedWebhook) {
      if (!invoiceId) {
        return jsonResponse({ error: 'Invoice id is required' }, 400);
      }
      const { data: charge, error: chargeError } = await supabase
        .from('crypto_charges')
        .select('*')
        .eq('external_charge_id', invoiceId)
        .limit(1)
        .maybeSingle();
      if (chargeError) {
        throw chargeError;
      }
      if (!charge) {
        return jsonResponse({ error: 'Charge not found' }, 404);
      }
      const cryptoCharge = charge as CryptoChargeRow;

      const { data: tenant, error: tenantError } = await supabase
        .from('tenants')
        .select('crypto_webhook_secret')
        .eq('id', cryptoCharge.tenant_id)
        .single();
      if (tenantError) {
        throw tenantError;
      }
      if (signature) {
        if (!tenant.crypto_webhook_secret) {
          return jsonResponse({ error: 'Forbidden' }, 403);
        }
        const expected = await hmacSha256(tenant.crypto_webhook_secret, rawBody);
        if (!safeEqual(signature.replace(/^sha256=/, ''), expected)) {
          return jsonResponse({ error: 'Invalid signature' }, 403);
        }
      } else if (!serviceRoleCall) {
        return jsonResponse({ error: 'Forbidden' }, 403);
      }

      const confirmed = await confirmCharge(supabase, cryptoCharge, invoiceId);
      if (confirmed) {
        await fireStoreWebhook(supabase, cryptoCharge, invoiceId);
      }
      return jsonResponse({ confirmed: true, chargeId: cryptoCharge.id, invoiceId });
    }

    if (!serviceRoleCall) {
      if (!signature) {
        return jsonResponse({ error: 'Forbidden' }, 403);
      }
      const callbackSecret = requiredEnv('CRYPTO_CALLBACK_SECRET');
      const expected = await hmacSha256(callbackSecret, rawBody);
      if (!safeEqual(signature.replace(/^sha256=/, ''), expected)) {
        return jsonResponse({ error: 'Invalid signature' }, 403);
      }
    }

    if (!body.chargeId || !body.txHash) {
      return jsonResponse({ error: 'chargeId and txHash are required' }, 400);
    }
    const { data: charge, error: chargeError } = await supabase
      .from('crypto_charges')
      .select('*')
      .eq('id', body.chargeId)
      .single();
    if (chargeError || !charge) {
      return jsonResponse({ error: 'Charge not found' }, 404);
    }
    const cryptoCharge = charge as CryptoChargeRow;

    const evmRpcUrl = Deno.env.get('CRYPTO_EVM_RPC_URL');
    if (evmRpcUrl && cryptoCharge.asset.includes('Polygon')) {
      const rpcResponse = await fetch(evmRpcUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'eth_getTransactionReceipt',
          params: [body.txHash],
        }),
      });
      if (!rpcResponse.ok) {
        throw new Error(`EVM RPC failed: ${rpcResponse.status}`);
      }
      const rpcResult = await rpcResponse.json() as { result?: { status?: string } };
      if (rpcResult.result?.status !== '0x1') {
        throw new Error('On-chain transaction is not confirmed');
      }
    }

    const confirmed = await confirmCharge(supabase, cryptoCharge, body.txHash);
    if (confirmed) {
      await fireStoreWebhook(supabase, cryptoCharge, body.txHash);
    }
    return jsonResponse({ confirmed: true, chargeId: cryptoCharge.id, txHash: body.txHash });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown error';
    return jsonResponse({ error: message }, 500);
  }
});
