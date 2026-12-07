import { adminPool } from '../db/pool';
import { msg } from '../i18n';

/**
 * Account code mappings for item types.
 */
const REVENUE_ACCOUNT_CODES: Record<string, string> = {
  service: '4100',      // Service Revenue
  add_on: '4100',       // An ad hoc add-on enhances its service (spec 51, gap 15)
  product: '4300',      // Product Revenue
  membership: '4200',   // Membership Revenue (used for recognition later)
  package: '4500',      // Package Revenue (used for recognition later)
  no_show_fee: '4600',  // No-Show Fee Revenue (immediate)
  event: '4700',        // Event Revenue (immediate, on the day the registration fee is paid)
};

// Items that go to deferred revenue instead of direct revenue at point of sale
const DEFERRED_ITEM_TYPES = ['membership', 'package'];
const DEFERRED_REVENUE_CODE = '2400';    // Deferred Revenue (liability)

const CASH_ACCOUNT_CODE = '1100';        // Cash & Bank
const TAX_PAYABLE_CODE = '2300';         // Tax Payable
const DISCOUNTS_ACCOUNT_CODE = '4900';   // Discounts & Adjustments
const GIFT_CARD_LIABILITY_CODE = '2600'; // Gift Card Liability
const TIPS_PAYABLE_CODE = '2700';        // Tips Payable (spec 51, gap 14)

// Selling a gift card funds a liability (we owe the value back), NOT revenue.
const LIABILITY_ITEM_TYPES = ['gift_card'];

/**
 * Generate journal entries for a completed order.
 * 
 * Double-entry accounting:
 * - Debit: Cash (total amount paid)
 * - Credit: Revenue accounts (per item type, net of discount)
 * - Credit: Tax Payable (total tax collected)
 * - Debit: Discounts (if any promo discounts applied) — contra-revenue
 * 
 * For premiums (surcharges), the extra revenue goes to the item's revenue account.
 */
export async function generateJournalEntries(orderId: string, businessId: string, userId: string) {
  // Load order and items
  const { rows: orders } = await adminPool.query(
    'SELECT * FROM fin_orders WHERE id = $1 AND business_id = $2', [orderId, businessId],
  );
  if (orders.length === 0) throw new Error(msg('errors:orderJournal.orderNotFound'));
  const order = orders[0];

  if (order.status !== 'completed') throw new Error(msg('errors:orderJournal.orderIsNotCompleted'));

  // Check if journal entry already exists for this order
  const { rows: existingEntries } = await adminPool.query(
    `SELECT id FROM fin_journal_entries WHERE reference_type = 'order' AND reference_id = $1 AND is_void = false`,
    [orderId],
  );
  if (existingEntries.length > 0) return; // Already generated

  const { rows: items } = await adminPool.query(
    'SELECT * FROM fin_order_items WHERE order_id = $1', [orderId],
  );

  // Load account IDs for this business
  const { rows: accounts } = await adminPool.query(
    'SELECT id, code FROM fin_chart_of_accounts WHERE business_id = $1', [businessId],
  );
  const accountMap = new Map<string, string>();
  for (const acct of accounts) {
    accountMap.set(acct.code, acct.id);
  }

  const cashAccountId = accountMap.get(CASH_ACCOUNT_CODE);
  const taxPayableId = accountMap.get(TAX_PAYABLE_CODE);
  const discountsAccountId = accountMap.get(DISCOUNTS_ACCOUNT_CODE);

  if (!cashAccountId) {
    console.error(`[Journal] Missing Cash account (${CASH_ACCOUNT_CODE}) for business ${businessId}`);
    return;
  }

  // Create journal entry header — use business timezone for the date
  const { rows: bizRows } = await adminPool.query('SELECT timezone FROM sys_businesses WHERE id = $1', [businessId]);
  const bizTimezone = bizRows[0]?.timezone || 'UTC';
  const entryDate = new Date(order.completed_at || new Date()).toLocaleDateString('sv-SE', { timeZone: bizTimezone }); // YYYY-MM-DD format

  const { rows: entryRows } = await adminPool.query(
    `INSERT INTO fin_journal_entries (business_id, entry_date, description, reference_type, reference_id, created_by)
     VALUES ($1, $2, $3, 'order', $4, $5) RETURNING *`,
    [businessId, entryDate, `Order ${order.order_number}`, orderId, userId],
  );
  const entryId = entryRows[0].id;

  // Aggregate revenue by item type and track totals
  const revenueByType = new Map<string, number>(); // code -> amount (net revenue after discount)
  let deferredTotal = 0;
  let giftCardLiabilityTotal = 0;
  let totalTax = 0;
  let totalDiscounts = 0;

  for (const item of items) {
    const grossAmount = item.unit_price * item.quantity;
    const discount = item.discount_amount > 0 ? item.discount_amount : 0;
    const surcharge = item.discount_amount < 0 ? Math.abs(item.discount_amount) : 0;
    const netRevenue = discountsAccountId ? grossAmount + surcharge : grossAmount - discount + surcharge;
    const revenueCode = REVENUE_ACCOUNT_CODES[item.item_type] || '4100';

    if (LIABILITY_ITEM_TYPES.includes(item.item_type)) {
      // Selling a gift card is NOT revenue — it funds a liability we owe back.
      giftCardLiabilityTotal += netRevenue;
    } else if (DEFERRED_ITEM_TYPES.includes(item.item_type)) {
      // Packages and memberships go to deferred revenue
      deferredTotal += netRevenue;
    } else {
      // Services and products are immediate revenue
      revenueByType.set(revenueCode, (revenueByType.get(revenueCode) || 0) + netRevenue);
    }
    totalTax += item.tax_amount;
    totalDiscounts += discount;
  }

  // Debit side for the amount paid. Normally this is Cash received. But when the
  // order is TENDERED with a gift card, no cash arrives — the customer spends stored
  // value, so we draw down the Gift Card Liability instead of debiting Cash. This is
  // the redemption half of gift-card accounting (Dr 2600 Liability / Cr revenue) and
  // avoids the double-count of booking fictitious cash for a gift-card payment.
  // What was paid: the sale and its tip (spec 51, gap 14).
  const tip = Number(order.tip_amount) || 0;
  const paid = order.total_amount + tip;
  if (paid > 0) {
    const tenderedByGiftCard = order.payment_method === 'gift_card';
    const giftCardLiabilityId = accountMap.get(GIFT_CARD_LIABILITY_CODE);
    const debitAccountId = tenderedByGiftCard ? giftCardLiabilityId : cashAccountId;
    if (!debitAccountId) {
      console.error(`[Journal] Missing debit account for order ${order.order_number} (tender=${order.payment_method}); skipping`);
    } else {
      await adminPool.query(
        `INSERT INTO fin_journal_entry_lines (journal_entry_id, account_id, debit, credit, description)
         VALUES ($1, $2, $3, 0, $4)`,
        [entryId, debitAccountId, paid,
          tenderedByGiftCard ? 'Gift card redeemed (liability drawn down)' : `Payment received - ${order.payment_method}`],
      );
    }
  }

  // Credit: Revenue accounts
  for (const [code, amount] of revenueByType) {
    const accountId = accountMap.get(code);
    if (!accountId) continue;
    if (amount <= 0) continue;

    await adminPool.query(
      `INSERT INTO fin_journal_entry_lines (journal_entry_id, account_id, debit, credit, description)
       VALUES ($1, $2, 0, $3, $4)`,
      [entryId, accountId, amount, `Revenue - ${code}`],
    );
  }

  // Credit: Tax Payable
  if (totalTax > 0 && taxPayableId) {
    await adminPool.query(
      `INSERT INTO fin_journal_entry_lines (journal_entry_id, account_id, debit, credit, description)
       VALUES ($1, $2, 0, $3, $4)`,
      [entryId, taxPayableId, totalTax, 'Tax collected'],
    );
  }

  // Credit: Deferred Revenue (for packages and memberships)
  const deferredAccountId = accountMap.get(DEFERRED_REVENUE_CODE);
  if (deferredTotal > 0 && deferredAccountId) {
    await adminPool.query(
      `INSERT INTO fin_journal_entry_lines (journal_entry_id, account_id, debit, credit, description)
       VALUES ($1, $2, 0, $3, $4)`,
      [entryId, deferredAccountId, deferredTotal, 'Deferred revenue - packages/memberships'],
    );
  }

  // Credit: Gift Card Liability (selling a gift card — we owe this value back; it
  // becomes revenue only when the card is redeemed).
  const giftCardLiabilityAcctId = accountMap.get(GIFT_CARD_LIABILITY_CODE);
  if (giftCardLiabilityTotal > 0 && giftCardLiabilityAcctId) {
    await adminPool.query(
      `INSERT INTO fin_journal_entry_lines (journal_entry_id, account_id, debit, credit, description)
       VALUES ($1, $2, 0, $3, $4)`,
      [entryId, giftCardLiabilityAcctId, giftCardLiabilityTotal, 'Gift card sold (liability)'],
    );
  }

  // Debit: Discounts (contra-revenue) — reduces net revenue
  if (totalDiscounts > 0 && discountsAccountId) {
    await adminPool.query(
      `INSERT INTO fin_journal_entry_lines (journal_entry_id, account_id, debit, credit, description)
       VALUES ($1, $2, $3, 0, $4)`,
      [entryId, discountsAccountId, totalDiscounts, `Promo discount - ${order.promo_code || 'manual'}`],
    );
  }

  // The tip is owed to staff, not revenue: Cr 2700 Tips Payable. A tip on a cash or other manual
  // payment was handed to them at the time: Dr 2700 / Cr Cash at once.
  if (tip > 0) {
    const tipsId = accountMap.get(TIPS_PAYABLE_CODE);
    if (!tipsId) {
      console.error(`[Journal] Missing Tips Payable account (${TIPS_PAYABLE_CODE}) for business ${businessId}; tip of order ${order.order_number} not posted`);
    } else {
      await adminPool.query(
        `INSERT INTO fin_journal_entry_lines (journal_entry_id, account_id, debit, credit, description) VALUES ($1, $2, 0, $3, 'Tip owed to staff')`,
        [entryId, tipsId, tip],
      );
      const { isElectronic } = await import('./tips.service');
      // Only what was handed over: a cash tip in the tip pool stays in the till until it is shared out.
      const { rows: shared } = await adminPool.query(
        `SELECT COALESCE(SUM(amount_cents), 0)::int AS cents FROM fin_tip_shares WHERE order_id = $1 AND status = 'handed_over'`, [orderId]);
      const handed = Number(shared[0]?.cents) || 0;
      if (!isElectronic(order.payment_method) && handed > 0) {
        await adminPool.query(
          `INSERT INTO fin_journal_entry_lines (journal_entry_id, account_id, debit, credit, description)
           VALUES ($1, $2, $3, 0, 'Tip handed to staff'), ($1, $4, 0, $3, 'Tip handed to staff')`,
          [entryId, tipsId, handed, cashAccountId],
        );
      }
    }
  }

  // Cost of the products taken from stock (spec 51, gap 7): Dr Cost of Goods Sold, Cr Inventory,
  // at the average cost each was sold at.
  const { orderCostOfSales, COGS_ACCOUNT, INVENTORY_ACCOUNT } = await import('./inventory.service');
  const cost = await orderCostOfSales(orderId);
  const cogsId = accountMap.get(COGS_ACCOUNT);
  const inventoryId = accountMap.get(INVENTORY_ACCOUNT);
  if (cost > 0 && cogsId && inventoryId) {
    await adminPool.query(
      `INSERT INTO fin_journal_entry_lines (journal_entry_id, account_id, debit, credit, description)
       VALUES ($1, $2, $3, 0, $4), ($1, $5, 0, $3, $4)`,
      [entryId, cogsId, cost, 'Cost of products sold', inventoryId],
    );
  } else if (cost > 0) {
    console.error(`[Journal] Missing Cost of Goods Sold or Inventory account for business ${businessId}; cost of order ${order.order_number} not posted`);
  }

  console.log(`[Journal] Generated entry ${entryId} for order ${order.order_number}: cash=${order.total_amount}, tax=${totalTax}, discounts=${totalDiscounts}, cost=${cost}`);
}
