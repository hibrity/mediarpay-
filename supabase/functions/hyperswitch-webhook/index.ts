import { createClient } from 'npm:@supabase/supabase-js@2';

type WebhookObject = {
  payment_id?: unknown;
  amount?: unknown;
  currency?: unknown;
  merchant_id?: unknown;
  metadata?: unknown;
};

type WebhookBody = {
  event?: unknown;
  content?: { object?: WebhookObject };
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

function readSignature(headers: Headers) {
  return headers.get('x-signature') ??
    headers.get('x-hub-signature-256') ??
    headers.get('x-hyperswitch-signature');
}

Deno.serve(async (request) => {
  try {
    if (request.method !== 'POST') {
      return jsonResponse({ error: 'Method not allowed' }, 405);
    }

    const secret = requiredEnv('HYPERSWITCH_WEBHOOK_SECRET');
    const rawBody = await request.text();
    const signature = readSignature(request.headers);
    if (!signature) {
      return jsonResponse({ error: 'Missing signature' }, 401);
    }

    const normalizedSignature = signature.replace(/^sha256=/, '');
    const expectedSignature = await hmacSha256(secret, rawBody);
    if (!safeEqual(normalizedSignature, expectedSignature)) {
      return jsonResponse({ error: 'Invalid signature' }, 401);
    }

    const body = JSON.parse(rawBody) as WebhookBody;
    if (body.event !== 'payment_succeeded') {
      return jsonResponse({ received: true });
    }

    const object = body.content?.object;
    if (!object) {
      return jsonResponse({ error: 'Invalid payload' }, 400);
    }

    const paymentId = String(object.payment_id ?? '');
    const merchantId = String(object.merchant_id ?? '');
    const amount = Number(object.amount);
    const currency = String(object.currency ?? '').toUpperCase();
    if (!paymentId || !merchantId || !Number.isFinite(amount) || amount <= 0 || !/^[A-Z]{3}$/.test(currency)) {
      return jsonResponse({ error: 'Invalid payment object' }, 400);
    }

    const serviceRoleKey = requiredEnv('SUPABASE_SERVICE_ROLE_KEY');
    const supabase = createClient(requiredEnv('SUPABASE_URL'), serviceRoleKey, {
      auth: { persistSession: false },
    });

    const { data: gateway, error: gatewayError } = await supabase
      .from('tenant_gateways')
      .select('tenant_id')
      .eq('provider', 'hyperswitch')
      .eq('external_merchant_id', merchantId)
      .maybeSingle();
    if (gatewayError) {
      throw gatewayError;
    }
    if (!gateway) {
      await supabase.from('dead_letter_queue').insert({
        source_table: 'hyperswitch-webhook',
        payload: body,
        error: `Tenant not found for merchant ${merchantId}`,
      });
      return jsonResponse({ error: 'Tenant not found' }, 404);
    }

    const { data: existing, error: existingError } = await supabase
      .from('transactions')
      .select('id,status')
      .eq('idempotency_key', paymentId)
      .maybeSingle();
    if (existingError) {
      throw existingError;
    }
    if (existing) {
      return jsonResponse({ duplicate: true, transaction_id: existing.id, status: existing.status });
    }

    const metadata = object.metadata && typeof object.metadata === 'object'
      ? object.metadata as Record<string, unknown>
      : {};
    const { data: transaction, error: insertError } = await supabase
      .from('transactions')
      .insert({
        tenant_id: gateway.tenant_id,
        idempotency_key: paymentId,
        external_payment_id: paymentId,
        merchant_id: merchantId,
        amount,
        currency,
        status: 'pending',
        metadata,
      })
      .select('id')
      .single();
    if (insertError) {
      if (insertError.code === '23505') {
        return jsonResponse({ duplicate: true });
      }
      throw insertError;
    }

    const orchestratorResponse = await fetch(
      `${requiredEnv('SUPABASE_URL')}/functions/v1/payment-orchestrator`,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          apikey: serviceRoleKey,
          Authorization: `Bearer ${serviceRoleKey}`,
        },
        body: JSON.stringify({ transactionId: transaction.id }),
      },
    );
    if (!orchestratorResponse.ok) {
      const detail = await orchestratorResponse.text();
      await supabase.from('dead_letter_queue').insert({
        tenant_id: gateway.tenant_id,
        transaction_id: transaction.id,
        source_table: 'payment-orchestrator',
        payload: { status: orchestratorResponse.status, detail },
        error: 'Orchestrator invocation failed',
      });
    }

    return jsonResponse({ accepted: true, transaction_id: transaction.id }, 202);
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown error';
    return jsonResponse({ error: message }, 500);
  }
});
