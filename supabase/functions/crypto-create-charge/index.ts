import { createClient } from 'npm:@supabase/supabase-js@2';

type ChargeInput = {
  asset?: string;
  network?: string;
  amount_brl?: number;
  amount_usd?: number;
  metadata?: Record<string, unknown>;
};

type TenantRow = {
  id: string;
  crypto_mode: string;
};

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

async function sha256Hex(value: string) {
  const data = new TextEncoder().encode(value);
  const hash = await crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(hash))
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');
}

function defaultNetwork(asset: string) {
  if (asset.includes('TRC20')) return 'TRON';
  if (asset.includes('Polygon')) return 'Polygon';
  if (asset === 'USDC') return 'Polygon';
  if (asset === 'BTC') return 'Bitcoin';
  return '';
}

function coinId(asset: string) {
  if (asset.startsWith('USDT')) return 'tether';
  if (asset === 'USDC') return 'usd-coin';
  if (asset === 'BTC') return 'bitcoin';
  return '';
}

Deno.serve(async (request) => {
  try {
    if (request.method !== 'POST') {
      return jsonResponse({ error: 'Method not allowed' }, 405);
    }

    const body = await request.json() as ChargeInput;
    let amount: number;
    let quoteCurrency: 'brl' | 'usd';
    if (body.amount_brl !== undefined) {
      amount = Number(body.amount_brl);
      quoteCurrency = 'brl';
    } else if (body.amount_usd !== undefined) {
      amount = Number(body.amount_usd);
      quoteCurrency = 'usd';
    } else {
      return jsonResponse({ error: 'amount_brl or amount_usd is required' }, 400);
    }
    if (!Number.isFinite(amount) || amount <= 0) {
      return jsonResponse({ error: 'Invalid amount' }, 400);
    }

    const serviceRoleKey = requiredEnv('SUPABASE_SERVICE_ROLE_KEY');
    const supabase = createClient(requiredEnv('SUPABASE_URL'), serviceRoleKey, {
      auth: { persistSession: false },
    });

    const apiKey = request.headers.get('x-api-key');
    let tenantId: string | null = null;
    if (apiKey) {
      const keyHash = await sha256Hex(apiKey);
      const { data: tenant, error } = await supabase
        .from('tenants')
        .select('id')
        .eq('crypto_api_key_hash', keyHash)
        .maybeSingle();
      if (error) {
        throw error;
      }
      tenantId = tenant?.id ?? null;
    } else {
      const authorization = request.headers.get('Authorization') ?? '';
      const userClient = createClient(requiredEnv('SUPABASE_URL'), requiredEnv('SUPABASE_ANON_KEY'), {
        global: { headers: { Authorization: authorization } },
      });
      const { data: callerTenant, error } = await userClient.rpc('current_tenant_id');
      if (error) {
        throw error;
      }
      tenantId = callerTenant as string | null;
    }
    if (!tenantId) {
      return jsonResponse({ error: 'Unauthorized' }, 401);
    }

    const { data: tenant, error: tenantError } = await supabase
      .from('tenants')
      .select('id,crypto_mode')
      .eq('id', tenantId)
      .single();
    if (tenantError || !tenant) {
      throw tenantError ?? new Error('Tenant not found');
    }
    const tenantRow = tenant as TenantRow;
    const now = new Date();
    const expiresAt = new Date(now.getTime() + 15 * 60 * 1000).toISOString();

    if (tenantRow.crypto_mode === 'dedicated') {
      const { data: gateway, error: gatewayError } = await supabase
        .from('tenant_gateways')
        .select('id,provider,config')
        .eq('tenant_id', tenantId)
        .in('provider', ['btcpay', 'bitcart'])
        .eq('role', 'primary')
        .eq('active', true)
        .maybeSingle();
      if (gatewayError) {
        throw gatewayError;
      }
      if (!gateway) {
        return jsonResponse({ error: 'Dedicated engine not configured' }, 400);
      }
      const config = gateway.config as { engine_url?: string; store_id?: string };
      if (!config.engine_url || !config.store_id) {
        return jsonResponse({ error: 'Engine URL or Store ID missing' }, 400);
      }
      const { data: engineApiKey, error: secretError } = await supabase.rpc('get_tenant_gateway_secret', {
        p_gateway_id: gateway.id,
      });
      if (secretError) {
        throw secretError;
      }
      const engineUrl = config.engine_url.replace(/\/$/, '');
      const invoiceResponse = await fetch(
        `${engineUrl}/api/v1/stores/${encodeURIComponent(config.store_id)}/invoices`,
        {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            Authorization: `token ${engineApiKey as string}`,
          },
          body: JSON.stringify({
            amount,
            currency: quoteCurrency.toUpperCase(),
            checkout: { paymentMethods: ['BTC-Lightning', 'BTC-Onchain'] },
            metadata: {
              mediarpay_tenant_id: tenantId,
              ...body.metadata,
            },
          }),
        },
      );
      if (!invoiceResponse.ok) {
        throw new Error(`Dedicated engine failed: ${invoiceResponse.status} ${await invoiceResponse.text()}`);
      }
      const invoice = await invoiceResponse.json() as { id?: string; checkoutLink?: string; checkout_url?: string };
      if (!invoice.id) {
        throw new Error('Dedicated engine did not return an invoice id');
      }
      const { data: charge, error: chargeError } = await supabase
        .from('crypto_charges')
        .insert({
          tenant_id: tenantId,
          crypto_wallet_id: null,
          provider: gateway.provider,
          external_charge_id: invoice.id,
          amount,
          currency: quoteCurrency.toUpperCase(),
          asset: 'BTC',
          network: 'Lightning',
          crypto_amount: String(amount),
          quote_rate: '1',
          quote_at: now.toISOString(),
          expires_at: expiresAt,
          status: 'pending',
          metadata: {
            ...body.metadata,
            engine: gateway.provider,
            engine_invoice_id: invoice.id,
          },
        })
        .select('id,expires_at')
        .single();
      if (chargeError) {
        throw chargeError;
      }
      return jsonResponse({
        chargeId: charge.id,
        checkoutUrl: invoice.checkoutLink ?? invoice.checkout_url ?? `${engineUrl}/i/${invoice.id}`,
        provider: gateway.provider,
        externalChargeId: invoice.id,
        asset: 'BTC',
        network: 'Lightning',
        cryptoAmount: String(amount),
        quoteRate: '1',
        expiresAt: charge.expires_at,
      }, 201);
    }

    const asset = body.asset ?? '';
    const network = body.network || defaultNetwork(asset);
    if (!coinId(asset) || !network) {
      return jsonResponse({ error: 'Asset or network invalid' }, 400);
    }

    const { data: wallet, error: walletError } = await supabase
      .from('crypto_wallets')
      .select('id,address')
      .eq('tenant_id', tenantId)
      .eq('asset', asset)
      .eq('network', network)
      .eq('active', true)
      .maybeSingle();
    if (walletError) {
      throw walletError;
    }
    if (!wallet) {
      return jsonResponse({ error: 'Crypto wallet not configured for this tenant' }, 400);
    }

    const priceResponse = await fetch(
      `https://api.coingecko.com/api/v3/simple/price?ids=${coinId(asset)}&vs_currencies=brl,usd`,
    );
    if (!priceResponse.ok) {
      throw new Error(`Quote provider failed: ${priceResponse.status}`);
    }
    const prices = await priceResponse.json() as Record<string, Record<string, number>>;
    const quoteRate = prices[coinId(asset)]?.[quoteCurrency];
    if (!quoteRate || quoteRate <= 0) {
      throw new Error('Quote not available');
    }

    const cryptoAmount = (amount / quoteRate).toFixed(18);
    const quotedRate = quoteRate.toFixed(18);
    const { data: charge, error: chargeError } = await supabase
      .from('crypto_charges')
      .insert({
        tenant_id: tenantId,
        crypto_wallet_id: wallet.id,
        provider: 'native',
        amount,
        currency: quoteCurrency.toUpperCase(),
        asset,
        network,
        crypto_amount: cryptoAmount,
        quote_rate: quotedRate,
        quote_at: now.toISOString(),
        expires_at: expiresAt,
        status: 'pending',
        metadata: body.metadata ?? {},
      })
      .select('id,crypto_amount,quote_rate,expires_at')
      .single();
    if (chargeError) {
      throw chargeError;
    }

    return jsonResponse({
      chargeId: charge.id,
      checkoutUrl: `${requiredEnv('APP_BASE_URL')}/#/checkout/crypto/${charge.id}`,
      walletAddress: wallet.address,
      asset,
      network,
      cryptoAmount: charge.crypto_amount,
      quoteRate: charge.quote_rate,
      expiresAt: charge.expires_at,
    }, 201);
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown error';
    return jsonResponse({ error: message }, 500);
  }
});
