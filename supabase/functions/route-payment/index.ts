import { createClient } from 'npm:@supabase/supabase-js@2';

type TransactionRow = {
  id: string;
  tenant_id: string;
  idempotency_key: string;
  amount: number | string;
  currency: string;
  status: string;
  metadata: Record<string, unknown>;
  external_payment_id: string | null;
};

type GatewayRow = {
  id: string;
  provider: string;
  role: string;
};

type GatewayResult = {
  paymentId: string;
  provider: string;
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

function minorUnits(value: number | string) {
  return Math.round(Number(value) * 100);
}

async function chargeGateway(gateway: GatewayRow, apiKey: string, transaction: TransactionRow): Promise<GatewayResult> {
  const metadata = transaction.metadata ?? {};
  if (gateway.provider === 'stripe') {
    const baseUrl = Deno.env.get('STRIPE_BASE_URL') ?? 'https://api.stripe.com/v1';
    const params = new URLSearchParams();
    params.set('amount', String(minorUnits(transaction.amount)));
    params.set('currency', transaction.currency.toLowerCase());
    params.set('metadata[transaction_id]', transaction.id);
    params.set('metadata[tenant_id]', transaction.tenant_id);
    if (metadata.customer_id) {
      params.set('customer', String(metadata.customer_id));
    }
    const response = await fetch(`${baseUrl}/payment_intents`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'content-type': 'application/x-www-form-urlencoded',
      },
      body: params.toString(),
    });
    if (!response.ok) {
      throw new Error(`Stripe failed: ${response.status} ${await response.text()}`);
    }
    const data = await response.json() as { id?: string };
    if (!data.id) {
      throw new Error('Stripe did not return a payment id');
    }
    return { paymentId: data.id, provider: 'stripe' };
  }

  if (gateway.provider === 'asaas') {
    const baseUrl = Deno.env.get('ASAAS_BASE_URL') ?? 'https://api.asaas.com/v1';
    if (!metadata.customer_id) {
      throw new Error('Asaas customer_id is required in transaction metadata');
    }
    const response = await fetch(`${baseUrl}/payments`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        access_token: apiKey,
      },
      body: JSON.stringify({
        customer: String(metadata.customer_id),
        value: Number(transaction.amount),
        dueDate: new Date().toISOString().slice(0, 10),
        description: `Mediarpay ${transaction.id}`,
        externalReference: transaction.id,
      }),
    });
    if (!response.ok) {
      throw new Error(`Asaas failed: ${response.status} ${await response.text()}`);
    }
    const data = await response.json() as { id?: string };
    if (!data.id) {
      throw new Error('Asaas did not return a payment id');
    }
    return { paymentId: data.id, provider: 'asaas' };
  }

  throw new Error(`Unsupported gateway provider: ${gateway.provider}`);
}

Deno.serve(async (request) => {
  let supabase: ReturnType<typeof createClient> | null = null;
  let transaction: TransactionRow | null = null;
  try {
    if (request.method !== 'POST') {
      return jsonResponse({ error: 'Method not allowed' }, 405);
    }

    const body = await request.json() as {
      transactionId?: string;
      tenant_id?: string;
      idempotency_key?: string;
      amount?: number;
      currency?: string;
      metadata?: Record<string, unknown>;
    };

    const serviceRoleKey = requiredEnv('SUPABASE_SERVICE_ROLE_KEY');
    supabase = createClient(requiredEnv('SUPABASE_URL'), serviceRoleKey, {
      auth: { persistSession: false },
    });

    if (body.transactionId) {
      const { data, error } = await supabase.from('transactions').select('*').eq('id', body.transactionId).single();
      if (error || !data) {
        return jsonResponse({ error: 'Transaction not found' }, 404);
      }
      transaction = data as TransactionRow;
    } else {
      if (!body.tenant_id || !body.idempotency_key || !body.amount || !body.currency) {
        return jsonResponse({ error: 'tenant_id, idempotency_key, amount and currency are required' }, 400);
      }
      const currency = body.currency.toUpperCase();
      if (!/^[A-Z]{3}$/.test(currency) || Number(body.amount) <= 0) {
        return jsonResponse({ error: 'Invalid amount or currency' }, 400);
      }
      const { data: existing, error: existingError } = await supabase
        .from('transactions')
        .select('*')
        .eq('idempotency_key', body.idempotency_key)
        .maybeSingle();
      if (existingError) {
        throw existingError;
      }
      if (existing) {
        transaction = existing as TransactionRow;
      } else {
        const { data: inserted, error: insertError } = await supabase
          .from('transactions')
          .insert({
            tenant_id: body.tenant_id,
            idempotency_key: body.idempotency_key,
            amount: body.amount,
            currency,
            status: 'pending',
            metadata: body.metadata ?? {},
          })
          .select('*')
          .single();
        if (insertError) {
          if (insertError.code !== '23505') {
            throw insertError;
          }
          const { data: concurrent, error: concurrentError } = await supabase
            .from('transactions')
            .select('*')
            .eq('idempotency_key', body.idempotency_key)
            .single();
          if (concurrentError || !concurrent) {
            throw concurrentError;
          }
          transaction = concurrent as TransactionRow;
        } else {
          transaction = inserted as TransactionRow;
        }
      }
    }

    const authorization = request.headers.get('Authorization') ?? '';
    let serviceRoleCall = false;
    try {
      const token = authorization.replace(/^Bearer /, '');
      const payload = JSON.parse(atob(token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))) as { role?: string };
      serviceRoleCall = payload.role === 'service_role';
    } catch {
      serviceRoleCall = false;
    }
    if (!serviceRoleCall) {
      const userClient = createClient(requiredEnv('SUPABASE_URL'), requiredEnv('SUPABASE_ANON_KEY'), {
        global: { headers: { Authorization: authorization } },
      });
      const { data: callerTenant, error: callerError } = await userClient.rpc('current_tenant_id');
      if (callerError || !callerTenant || callerTenant !== transaction.tenant_id) {
        return jsonResponse({ error: 'Forbidden' }, 403);
      }
    }

    if (transaction.status === 'succeeded') {
      return jsonResponse({ duplicate: true, transaction_id: transaction.id });
    }
    if (transaction.status === 'processing') {
      return jsonResponse({ processing: true, transaction_id: transaction.id }, 202);
    }

    if (transaction.status === 'approved') {
      const { data: split, error: splitError } = await supabase.rpc('split_payment', {
        p_transaction_id: transaction.id,
      });
      if (splitError) {
        throw splitError;
      }
      return jsonResponse({ success: true, transaction_id: transaction.id, split });
    }

    const { data: claimed, error: claimError } = await supabase
      .from('transactions')
      .update({ status: 'processing' })
      .eq('id', transaction.id)
      .in('status', ['pending', 'failed'])
      .select('id')
      .maybeSingle();
    if (claimError) {
      throw claimError;
    }
    if (!claimed) {
      return jsonResponse({ duplicate: true, transaction_id: transaction.id }, 202);
    }

    const { data: gatewayRows, error: gatewayError } = await supabase
      .from('tenant_gateways')
      .select('id,provider,role')
      .eq('tenant_id', transaction.tenant_id)
      .eq('active', true)
      .order('role', { ascending: true });
    if (gatewayError) {
      throw gatewayError;
    }
    const gateways = (gatewayRows ?? []) as GatewayRow[];
    if (gateways.length === 0) {
      throw new Error('No active gateway configured for tenant');
    }

    let lastError = 'All gateways failed';
    for (const gateway of gateways) {
      try {
        const { data: apiKey, error: secretError } = await supabase.rpc('get_tenant_gateway_secret', {
          p_gateway_id: gateway.id,
        });
        if (secretError) {
          throw secretError;
        }
        const result = await chargeGateway(gateway, apiKey as string, transaction);
        const metadata = {
          ...transaction.metadata,
          gateway: result.provider,
          gateway_payment_id: result.paymentId,
        };
        const { error: approvalError } = await supabase
          .from('transactions')
          .update({
            status: 'approved',
            external_payment_id: result.paymentId,
            metadata,
          })
          .eq('id', transaction.id);
        if (approvalError) {
          throw approvalError;
        }
        const { data: split, error: splitError } = await supabase.rpc('split_payment', {
          p_transaction_id: transaction.id,
        });
        if (splitError) {
          throw splitError;
        }
        return jsonResponse({
          success: true,
          transaction_id: transaction.id,
          gateway: result.provider,
          split,
        });
      } catch (error) {
        lastError = error instanceof Error ? error.message : 'Gateway failed';
      }
    }

    await supabase.from('transactions').update({ status: 'failed' }).eq('id', transaction.id);
    await supabase.from('dead_letter_queue').insert({
      tenant_id: transaction.tenant_id,
      transaction_id: transaction.id,
      source_table: 'route-payment',
      payload: { transaction_id: transaction.id },
      error: lastError,
    });
    return jsonResponse({ error: lastError }, 500);
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown error';
    if (supabase && transaction) {
      await supabase.from('transactions').update({ status: 'failed' }).eq('id', transaction.id);
      await supabase.from('dead_letter_queue').insert({
        tenant_id: transaction.tenant_id,
        transaction_id: transaction.id,
        source_table: 'route-payment',
        payload: { transaction_id: transaction.id },
        error: message,
      });
    }
    return jsonResponse({ error: message }, 500);
  }
});
