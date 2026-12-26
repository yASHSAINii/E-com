import { load } from '@cashfreepayments/cashfree-js';

/** Opens Cashfree's own payment window over the page. Finishes when it closes, whether or not anything was paid. */
export async function payWithCashfree({ mode, payment_session_id: paymentSessionId }) {
  let cashfree;
  try {
    cashfree = await load({ mode });
  } catch { /* handled below */ }
  if (!cashfree) throw new Error('The payment page could not be loaded. An ad blocker may be stopping it.');
  await cashfree.checkout({ paymentSessionId, redirectTarget: '_modal' });
}
