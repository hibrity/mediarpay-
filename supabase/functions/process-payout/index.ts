import { createClient } from 'npm:@supabase/supabase-js@2';

type PayoutRow = {
  id: string;
  tenant_id: string;
  destination: string | null;
  amount: number | string;
  currency: string;
  attempts: number;
};

type GatewayRow = {
  id: string;
  provider: string;
  role: string;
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

async function pixTransfer(provider: string, apiKey: string, payout: PayoutRow): Promise<string> {
  if (!payout.destination) {
    throw new Error('Payout destination is required');
  }
  if (provider === 'asaas') {
    const baseUrl = Deno.env.get('ASAAS_BASE_URL') ?? 'https://api.asaas.com/v1';
    const response = await fetch(`${baseUrl}/pix/transfers`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        access_token: apiKey,
      },
      body: JSON.stringify({
        value: Number(payout.amount),
        pixKey: payout.destination,
        description: `Mediarpay payout ${payout.id}`,
      }),
    });
    if (!response.ok) {
      throw new Error(`Asaas Pix failed: ${response.status} ${await response.text()}`);
    }
    const data = await response.json().catch(() => ({})) as { id?: string };
    return data.id ?? payout.id;
  }

  if (provider === 'efi') {
    const baseUrl = requiredEnv('EFI_BASE_URL');
    const response = await fetch(`${baseUrl}/pix/send`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        value: Number(payout.amount),
        pixKey: payout.destination,
        endToEndId: payout.id,
        description: `Mediarpay payout ${payout.id}`,
      }),
    });
    if (!response.ok) {
      throw new Error(`Efí Pix failed: ${response.status} ${await response.text()}`);
    }
    const data = await response.json().catch(() => ({})) as { id?: string; endToEndId?: string };
    return data.endToEndId ?? data.id ?? payout.id;
  }

  throw new Error(`Unsupported Pix provider: ${provider}`);
}

Deno.serve(async (request) => {
  try {
    if (request.method !== 'POST') {
      return jsonResponse({ error: 'Method not allowed' }, 405);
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
      return jsonResponse({ error: 'Forbidden' }, 403);
    }

    const supabase = createClient(
      requiredEnv('SUPABASE_URL'),
      requiredEnv('SUPABASE_SERVICE_ROLE_KEY'),
      { auth: { persistSession: false } },
    );
    const { data: payoutRows, error: payoutError } = await supabase
      .from('payout_queue')
      .select('*')
      .eq('status', 'pending')
      .order('created_at', { ascending: true })
      .limit(10);
    if (payoutError) {
      throw payoutError;
    }

    const results: unknown[] = [];
    for (const payout of (payoutRows ?? []) as PayoutRow[]) {
      if (payout.currency !== 'BRL') {
        const message = `Unsupported payout currency for Pix route: ${payout.currency}`;
        await supabase.from('payout_queue').update({ status: 'failed', last_error: message }).eq('id', payout.id);
        await supabase.from('dead_letter_queue').insert({
          tenant_id: payout.tenant_id,
          transaction_id: null,
          source_table: 'process-payout',
          payload: payout,
          error: message,
        });
        results.push({ id: payout.id, status: 'failed', error: message });
        continue;
      }

      try {
        const attempts = payout.attempts + 1;
        const { data: claimed, error: claimError } = await supabase
          .from('payout_queue')
          .update({ status: 'processing', attempts })
          .eq('id', payout.id)
          .eq('status', 'pending')
          .select('id')
          .maybeSingle();
        if (claimError) {
          throw claimError;
        }
        if (!claimed) {
          continue;
        }

        const { data: gatewayRows, error: gatewayError } = await supabase
          .from('tenant_gateways')
          .select('id,provider,role')
          .eq('tenant_id', payout.tenant_id)
          .in('provider', ['asaas', 'efi'])
          .eq('active', true)
          .order('role', { ascending: true });
        if (gatewayError) {
          throw gatewayError;
        }
        const gateways = (gatewayRows ?? []) as GatewayRow[];
        if (gateways.length === 0) {
          throw new Error('No active Pix gateway configured for tenant');
        }

        let reference: string | null = null;
        let lastError = 'All Pix gateways failed';
        for (const gateway of gateways) {
          try {
            const { data: apiKey, error: secretError } = await supabase.rpc('get_tenant_gateway_secret', {
              p_gateway_id: gateway.id,
            });
            if (secretError) {
              throw secretError;
            }
            reference = await pixTransfer(gateway.provider, apiKey as string, payout);
            lastError = '';
            break;
          } catch (error) {
            lastError = error instanceof Error ? error.message : 'Pix gateway failed';
          }
        }
        if (!reference) {
          throw new Error(lastError);
        }

        const { error: settleError } = await supabase.rpc('settle_payout', {
          p_payout_id: payout.id,
          p_reference: reference,
        });
        if (settleError) {
          await supabase.from('payout_queue').update({ status: 'failed', attempts, last_error: settleError.message }).eq('id', payout.id);
          await supabase.from('dead_letter_queue').insert({
            tenant_id: payout.tenant_id,
            transaction_id: null,
            source_table: 'process-payout',
            payload: payout,
            error: settleError.message,
          });
          results.push({ id: payout.id, status: 'failed', error: settleError.message });
          continue;
        }
        results.push({ id: payout.id, status: 'paid', reference });
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Unknown error';
        const attempts = payout.attempts + 1;
        if (attempts >= 5) {
          await supabase.from('payout_queue').update({ status: 'failed', attempts, last_error: message }).eq('id', payout.id);
          await supabase.from('dead_letter_queue').insert({
            tenant_id: payout.tenant_id,
            transaction_id: null,
            source_table: 'process-payout',
            payload: payout,
            error: message,
          });
          results.push({ id: payout.id, status: 'failed', error: message });
        } else {
          await supabase.from('payout_queue').update({ status: 'pending', attempts, last_error: message }).eq('id', payout.id);
          results.push({ id: payout.id, status: 'pending', attempts, error: message });
        }
      }
    }

    return jsonResponse({ processed: results.length, results });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown error';
    return jsonResponse({ error: message }, 500);
  }
});
