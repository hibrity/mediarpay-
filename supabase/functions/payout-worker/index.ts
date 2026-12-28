import { createClient } from 'npm:@supabase/supabase-js@2';

type PayoutRow = {
  id: string;
  tenant_id: string;
  transaction_id: string;
  merchant_id: string | null;
  destination: string | null;
  amount: number | string;
  currency: string;
  provider: string;
  status: string;
  attempts: number;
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

Deno.serve(async (request) => {
  try {
    if (request.method !== 'POST') {
      return jsonResponse({ error: 'Method not allowed' }, 405);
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

        let reference: string | null = null;
        if (payout.currency === 'USD') {
          const headers: Record<string, string> = { 'content-type': 'application/json' };
          const apiKey = Deno.env.get('MOOV_ACH_API_KEY');
          if (apiKey) {
            headers.Authorization = `Bearer ${apiKey}`;
          }
          const response = await fetch(`${requiredEnv('MOOV_ACH_URL')}/files/create`, {
            method: 'POST',
            headers,
            body: JSON.stringify({
              payout_id: payout.id,
              amount: payout.amount,
              currency: payout.currency,
              destination: payout.destination,
              merchant_id: payout.merchant_id,
              file_format: 'ach',
            }),
          });
          if (!response.ok) {
            throw new Error(`Moov ACH failed: ${response.status} ${await response.text()}`);
          }
          const result = await response.json().catch(() => ({})) as { id?: string };
          reference = result.id ?? null;
        } else if (payout.currency === 'BRL') {
          const headers: Record<string, string> = { 'content-type': 'application/json' };
          const apiKey = Deno.env.get('PIX_CNAB_API_KEY');
          if (apiKey) {
            headers.Authorization = `Bearer ${apiKey}`;
          }
          const response = await fetch(`${requiredEnv('PIX_CNAB_CONNECTOR_URL')}/payouts`, {
            method: 'POST',
            headers,
            body: JSON.stringify({
              payout_id: payout.id,
              amount: payout.amount,
              currency: 'BRL',
              pix_key: payout.destination,
              merchant_id: payout.merchant_id,
            }),
          });
          if (!response.ok) {
            throw new Error(`Pix/CNAB connector failed: ${response.status} ${await response.text()}`);
          }
          const result = await response.json().catch(() => ({})) as { id?: string };
          reference = result.id ?? null;
        } else {
          throw new Error(`Unsupported payout currency: ${payout.currency}`);
        }

        await supabase
          .from('payout_queue')
          .update({
            status: 'paid',
            reference,
            processed_at: new Date().toISOString(),
            last_error: null,
          })
          .eq('id', payout.id);
        results.push({ id: payout.id, status: 'paid', reference });
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Unknown error';
        const attempts = payout.attempts + 1;
        if (attempts >= 5) {
          await supabase
            .from('payout_queue')
            .update({ status: 'failed', attempts, last_error: message })
            .eq('id', payout.id);
          await supabase.from('dead_letter_queue').insert({
            tenant_id: payout.tenant_id,
            transaction_id: payout.transaction_id,
            source_table: 'payout_queue',
            payload: payout,
            error: message,
          });
          results.push({ id: payout.id, status: 'failed', error: message });
        } else {
          await supabase
            .from('payout_queue')
            .update({ status: 'pending', attempts, last_error: message })
            .eq('id', payout.id);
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
