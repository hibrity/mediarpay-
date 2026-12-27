import { createClient } from 'npm:@supabase/supabase-js@2';

type TransactionRow = {
  id: string;
  tenant_id: string;
  amount: number | string;
  currency: string;
  merchant_id: string | null;
  status: string;
  metadata: Record<string, unknown>;
};

type GatewayRow = {
  provider: string;
  ledger_id: string | null;
  external_account_id: string | null;
};

type Posting = {
  source: string;
  destination: string;
  amount: number;
  asset: string;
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

function majorUnits(value: number) {
  return Number((value / 100).toFixed(2));
}

function fineractDate(date: Date) {
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const day = String(date.getUTCDate()).padStart(2, '0');
  return `${day} ${months[date.getUTCMonth()]} ${date.getUTCFullYear()}`;
}

function fineractHeaders() {
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    'Fineract-Platform-TenantId': requiredEnv('FINERACT_PLATFORM_TENANT_ID'),
  };
  const bearer = Deno.env.get('FINERACT_BEARER_TOKEN');
  const basic = Deno.env.get('FINERACT_BASIC_AUTH');
  if (bearer) {
    headers.Authorization = `Bearer ${bearer}`;
  } else if (basic) {
    headers.Authorization = `Basic ${basic}`;
  } else {
    throw new Error('Missing Fineract credentials');
  }
  return headers;
}

Deno.serve(async (request) => {
  let supabase: ReturnType<typeof createClient> | null = null;
  let transaction: TransactionRow | null = null;
  try {
    if (request.method !== 'POST') {
      return jsonResponse({ error: 'Method not allowed' }, 405);
    }

    const body = await request.json() as { transactionId?: string };
    if (!body.transactionId) {
      return jsonResponse({ error: 'transactionId is required' }, 400);
    }

    const serviceRoleKey = requiredEnv('SUPABASE_SERVICE_ROLE_KEY');
    supabase = createClient(requiredEnv('SUPABASE_URL'), serviceRoleKey, {
      auth: { persistSession: false },
    });

    const { data: transactionRow, error: transactionError } = await supabase
      .from('transactions')
      .select('*')
      .eq('id', body.transactionId)
      .single();
    if (transactionError || !transactionRow) {
      return jsonResponse({ error: 'Transaction not found' }, 404);
    }
    transaction = transactionRow as TransactionRow;

    if (transaction.status === 'succeeded') {
      return jsonResponse({ duplicate: true, transaction_id: transaction.id });
    }
    if (transaction.status === 'processing') {
      return jsonResponse({ processing: true, transaction_id: transaction.id }, 202);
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
      .select('provider,ledger_id,external_account_id')
      .eq('tenant_id', transaction.tenant_id);
    if (gatewayError) {
      throw gatewayError;
    }
    const gateways = (gatewayRows ?? []) as GatewayRow[];
    const metadata = { ...(transaction.metadata ?? {}) };

    const totalCents = minorUnits(transaction.amount);
    const merchantCents = Math.round(totalCents * 85 / 100);
    const marketplaceCents = Math.round(totalCents * 10 / 100);
    const veltroCents = totalCents - merchantCents - marketplaceCents;
    if (merchantCents < 0 || marketplaceCents < 0 || veltroCents < 0) {
      throw new Error('Invalid split calculation');
    }

    const asset = `${transaction.currency}/2`;
    const postings: Posting[] = [
      {
        source: '@world',
        destination: `@merchant:${transaction.tenant_id}:available`,
        amount: merchantCents,
        asset,
      },
      {
        source: '@world',
        destination: `@marketplace:${transaction.tenant_id}:fee`,
        amount: marketplaceCents,
        asset,
      },
      {
        source: '@world',
        destination: '@veltro:revenue',
        amount: veltroCents,
        asset,
      },
    ];

    if (!metadata.split_posted) {
      const ledgerGateway = gateways.find((gateway) => gateway.provider === 'formance');
      const ledgerId = ledgerGateway?.ledger_id || requiredEnv('FORMANCE_LEDGER_ID');
      const headers: Record<string, string> = { 'content-type': 'application/json' };
      const ledgerApiKey = Deno.env.get('FORMANCE_LEDGER_API_KEY');
      if (ledgerApiKey) {
        headers.Authorization = `Bearer ${ledgerApiKey}`;
      }
      const ledgerResponse = await fetch(
        `${requiredEnv('FORMANCE_LEDGER_URL')}/v2/${encodeURIComponent(ledgerId)}/transactions`,
        {
          method: 'POST',
          headers,
          body: JSON.stringify({
            postings,
            description: `viese-split:${transaction.id}`,
            metadata: {
              transaction_id: transaction.id,
              tenant_id: transaction.tenant_id,
            },
          }),
        },
      );
      if (!ledgerResponse.ok) {
        throw new Error(`Formance Ledger failed: ${ledgerResponse.status} ${await ledgerResponse.text()}`);
      }
      const ledgerResult = await ledgerResponse.json().catch(() => ({})) as { id?: string };
      metadata.split_posted = true;
      metadata.ledger_transaction_id = ledgerResult.id ?? null;
      await supabase.from('transactions').update({ metadata }).eq('id', transaction.id);
    }

    const { data: existingSplits } = await supabase
      .from('ledger_splits')
      .select('id')
      .eq('transaction_id', transaction.id)
      .limit(1);
    if (!existingSplits || existingSplits.length === 0) {
      const { error: splitInsertError } = await supabase.from('ledger_splits').insert(
        postings.map((posting) => ({
          transaction_id: transaction?.id,
          tenant_id: transaction?.tenant_id,
          source: posting.source,
          destination: posting.destination,
          amount: majorUnits(posting.amount),
          asset: posting.asset,
          status: 'posted',
        })),
      );
      if (splitInsertError) {
        throw splitInsertError;
      }
    }

    if (!metadata.deposit_done) {
      const fineractGateway = gateways.find((gateway) => gateway.provider === 'fineract');
      const accountId = fineractGateway?.external_account_id || metadata.fineract_account_id;
      if (typeof accountId !== 'string' || !accountId) {
        throw new Error('Fineract account is not configured');
      }
      const depositResponse = await fetch(
        `${requiredEnv('FINERACT_BASE_URL')}/fineract-provider/api/v1/savingsaccounts/${encodeURIComponent(accountId)}/transactions?command=deposit`,
        {
          method: 'POST',
          headers: fineractHeaders(),
          body: JSON.stringify({
            transactionDate: fineractDate(new Date()),
            transactionAmount: majorUnits(merchantCents),
            locale: 'en',
            dateFormat: 'dd MMM yyyy',
          }),
        },
      );
      if (!depositResponse.ok) {
        throw new Error(`Fineract deposit failed: ${depositResponse.status} ${await depositResponse.text()}`);
      }
      metadata.deposit_done = true;
      await supabase.from('transactions').update({ metadata }).eq('id', transaction.id);
    }

    if (!metadata.payout_queued) {
      const { data: existingPayout } = await supabase
        .from('payout_queue')
        .select('id')
        .eq('transaction_id', transaction.id)
        .maybeSingle();
      if (!existingPayout) {
        const destination = metadata.pix_key ?? metadata.bank_account ?? metadata.destination ?? null;
        const { error: payoutError } = await supabase.from('payout_queue').insert({
          tenant_id: transaction.tenant_id,
          transaction_id: transaction.id,
          merchant_id: transaction.merchant_id,
          destination,
          amount: majorUnits(merchantCents),
          currency: transaction.currency,
          provider: transaction.currency === 'BRL' ? 'pix_cnab' : 'moov_ach',
          status: 'queued',
        });
        if (payoutError) {
          throw payoutError;
        }
      }
      metadata.payout_queued = true;
      await supabase.from('transactions').update({ metadata }).eq('id', transaction.id);
    }

    const ownPayUrl = Deno.env.get('OWNPAY_WEBHOOK_URL');
    if (ownPayUrl) {
      try {
        const ownPayHeaders: Record<string, string> = { 'content-type': 'application/json' };
        const ownPayApiKey = Deno.env.get('OWNPAY_API_KEY');
        if (ownPayApiKey) {
          ownPayHeaders.Authorization = `Bearer ${ownPayApiKey}`;
        }
        const ownPayResponse = await fetch(ownPayUrl, {
          method: 'POST',
          headers: ownPayHeaders,
          body: JSON.stringify({
            event: 'payment.succeeded',
            transaction_id: transaction.id,
            tenant_id: transaction.tenant_id,
            amount: majorUnits(totalCents),
            currency: transaction.currency,
            split: {
              merchant: majorUnits(merchantCents),
              marketplace: majorUnits(marketplaceCents),
              veltro: majorUnits(veltroCents),
            },
          }),
        });
        if (!ownPayResponse.ok) {
          throw new Error(`OwnPay notification failed: ${ownPayResponse.status}`);
        }
      } catch (error) {
        await supabase.from('dead_letter_queue').insert({
          tenant_id: transaction.tenant_id,
          transaction_id: transaction.id,
          source_table: 'ownpay',
          payload: { transaction_id: transaction.id },
          error: error instanceof Error ? error.message : 'OwnPay notification failed',
        });
      }
    }

    await supabase
      .from('transactions')
      .update({ status: 'succeeded', metadata })
      .eq('id', transaction.id);

    return jsonResponse({
      success: true,
      transaction_id: transaction.id,
      split: {
        merchant: majorUnits(merchantCents),
        marketplace: majorUnits(marketplaceCents),
        veltro: majorUnits(veltroCents),
      },
      payout_queued: true,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown error';
    if (supabase && transaction) {
      await supabase.from('transactions').update({ status: 'failed' }).eq('id', transaction.id);
      await supabase.from('dead_letter_queue').insert({
        tenant_id: transaction.tenant_id,
        transaction_id: transaction.id,
        source_table: 'payment-orchestrator',
        payload: { transaction_id: transaction.id },
        error: message,
      });
    }
    return jsonResponse({ error: message }, 500);
  }
});
