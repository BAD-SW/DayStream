import { askConfirm, showMessage } from '../design-system/components/feedback/dialogs';
import { useState, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { Table } from '../design-system/components/data/Table';
import type { TableFilters } from '../design-system/components/data/TableFilters';
import { Badge } from '../design-system/components/data/Badge';
import { TabBar } from '../design-system/components/navigation/TabBar';
import { StickyPageTop } from '../design-system/components/layout/StickyPageTop';
import { DraftSectionsProvider, DraftTab, useDraftSections, useDraft, fieldMark, draftBox } from '../components/unsaved/DraftSections';
import { LeaveGuard } from '../components/unsaved/LeaveGuard';
import { TableActionButton } from '../design-system/components/actions/TableActionButton';
import * as apApi from '../api/accounts-payable';
import { formatCurrency } from '../utils/currency';
import { formatDateOnly, toISODateOnly } from '../utils/date';
import { formatDate } from '../utils/format';
import { PayrollTab } from './PayrollTab';
import { PurchaseOrdersTab } from './purchase-orders/PurchaseOrdersTab';
import { useSearchParams } from 'react-router-dom';
import { DateInput } from '../design-system/components/forms/DateInput';

// Stored bill statuses, shown through payments:ap.bill.status.<value>.
const BILL_STATUS_KEYS = ['draft', 'pending', 'approved', 'paid', 'overdue', 'void'];
const ACCOUNT_TYPES = ['asset', 'liability', 'equity', 'revenue', 'expense'];
const EXPENSE_METHODS = ['cash', 'card', 'transfer', 'other'];
const BILL_PAY_METHODS = ['transfer', 'cash', 'card', 'check', 'other'];

const BILL_STATUS: Record<string, 'success' | 'warning' | 'error' | 'neutral'> = { draft: 'neutral', pending: 'neutral', approved: 'info' as any, paid: 'success', overdue: 'error', void: 'error' };

/**
 * Accounting (David, 2026-11-02, decision 8): every form (vendor, bill, payment, expense, account)
 * keeps its own button, so a money record can be stored on its own. No page-wide Save changes
 * (owner, 18 Nov 2026: not needed, every form saves itself). Changed fields, forms and tabs are marked;
 * a form saved on its own is no longer unsaved. Leaving with an unsaved form asks first. Archive,
 * Delete and Void act straight away.
 */
export function AccountsPayable() {
  return (
    <DraftSectionsProvider>
      <AccountsPage />
    </DraftSectionsProvider>
  );
}

type ApTab = 'vendors' | 'purchase_orders' | 'bills' | 'expenses' | 'accounts' | 'journal' | 'payroll';
// Each tab's label is payments:ap.tab.<key>.
const AP_TABS: { key: ApTab }[] = [
  { key: 'vendors' }, { key: 'purchase_orders' }, { key: 'bills' }, { key: 'expenses' },
  { key: 'accounts' }, { key: 'journal' }, { key: 'payroll' },
];
const EMPTY_VENDOR = { name: '', contact_name: '', email: '', phone: '', category: '', payment_terms: 30, address: '', tax_id: '', notes: '', default_account_id: '' };
const EMPTY_BILL = { vendor_id: '', invoice_number: '', amount: '', due_date: '', description: '', account_id: '' };
const EMPTY_EXPENSE = { date: '', amount: '', account_id: '', description: '', payment_method: 'cash' };
const EMPTY_PAYMENT = { bill_id: '', amount: '', payment_date: '', payment_method: 'transfer', reference: '' };
const EMPTY_ACCOUNT = { code: '', name: '', account_type: 'expense', description: '' };

function AccountsPage() {
  const { t } = useTranslation('payments');
  const { dirtySections } = useDraftSections();
  // ?tab= opens a tab directly (e.g. back from a purchase order).
  const [searchParams] = useSearchParams();
  const tabParam = searchParams.get('tab') as ApTab | null;
  const [activeTab, setActiveTab] = useState<ApTab>(tabParam && AP_TABS.some((t) => t.key === tabParam) ? tabParam : 'vendors');
  // A form's own button: stores that form only; its error shows beside it.
  const [formError, setFormError] = useState<Record<string, string>>({});
  async function saveOne(key: string, save: () => Promise<void>) {
    setFormError((e) => ({ ...e, [key]: '' }));
    try { await save(); } catch (err: any) { setFormError((e) => ({ ...e, [key]: err?.response?.data?.error || err?.message || t('ap.notSaved') })); }
  }
  // A form's error hangs just under its buttons, so the fields and buttons keep their places.
  const errorFor = (key: string) => formError[key] ? <span role="alert" style={{ position: 'absolute', top: '100%', right: 0, marginTop: 'var(--space-xs)', whiteSpace: 'nowrap', color: 'var(--color-error)', fontSize: 'var(--font-size-sm)' }}>{formError[key]}</span> : null;
  const [vendors, setVendors] = useState<any[]>([]);
  const [bills, setBills] = useState<any[]>([]);
  const [expenses, setExpenses] = useState<any[]>([]);
  const [accounts, setAccounts] = useState<any[]>([]);
  const [journalEntries, setJournalEntries] = useState<any[]>([]);
  const [vendorSearch, setVendorSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [editingVendor, setEditingVendor] = useState<any | null>(null);
  const vendorDraft = useDraft<any>('ap-vendor', t('ap.draft.vendor'), EMPTY_VENDOR, async (f) => { await persistVendor(f); return EMPTY_VENDOR; }, { tab: 'vendors' });
  const editVendorForm = vendorDraft.value;
  const setEditVendorForm = vendorDraft.setValue;
  const markVendor = (k: string) => fieldMark(vendorDraft.changed((v: any) => v[k]));
  const [showVendorForm, setShowVendorForm] = useState(false);
  const [showBillForm, setShowBillForm] = useState(false);
  const billDraft = useDraft<any>('ap-bill', t('ap.draft.bill'), EMPTY_BILL, async (f) => { await persistBill(f); return EMPTY_BILL; }, { tab: 'bills' });
  const billForm = billDraft.value;
  const setBillForm = billDraft.setValue;
  const markBill = (k: string) => fieldMark(billDraft.changed((v: any) => v[k]));
  const [showExpenseForm, setShowExpenseForm] = useState(false);
  const expenseDraft = useDraft<any>('ap-expense', t('ap.draft.expense'), EMPTY_EXPENSE, async (f) => { await persistExpense(f); return EMPTY_EXPENSE; }, { tab: 'expenses' });
  const expenseForm = expenseDraft.value;
  const setExpenseForm = expenseDraft.setValue;
  const markExpense = (k: string) => fieldMark(expenseDraft.changed((v: any) => v[k]));
  const [showPaymentForm, setShowPaymentForm] = useState(false);
  const paymentDraft = useDraft<any>('ap-payment', t('ap.draft.payment'), EMPTY_PAYMENT, async (f) => { await persistPayment(f); return EMPTY_PAYMENT; }, { tab: 'bills' });
  const paymentForm = paymentDraft.value;
  const setPaymentForm = paymentDraft.setValue;
  // The payment form is filled in and recorded in one go: no changed-field or changed-form highlight
  // (owner, 18 Nov 2026). Leaving with it half filled still asks first.
  const markPayment = (_k: string): React.CSSProperties => ({});
  const [showAddAccount, setShowAddAccount] = useState(false);
  const [editingAccount, setEditingAccount] = useState<any | null>(null);
  const accountDraft = useDraft<any>('ap-account', t('ap.draft.account'), EMPTY_ACCOUNT, async (f) => { await persistAccount(f); return EMPTY_ACCOUNT; }, { tab: 'accounts' });
  const accountForm = accountDraft.value;
  const setAccountForm = accountDraft.setValue;
  const markAccount = (k: string) => fieldMark(accountDraft.changed((v: any) => v[k]));
  const [showArchived, setShowArchived] = useState(false);
  // The Journal's date filter is the Date column's filter, as on Bills and Expenses (THE-23 item 2,
  // option A); the entries load for the chosen range. No page starts filtered (David, 2026-11-04):
  // with no range every entry is listed, newest first, more loading as the list scrolls.
  const [journalFilters, setJournalFilters] = useState<TableFilters>({});
  const [journalTotal, setJournalTotal] = useState(0);
  const [journalLoadingMore, setJournalLoadingMore] = useState(false);
  const journalDateFrom = journalFilters.date?.from || '';
  const journalDateTo = journalFilters.date?.to || journalFilters.date?.from || '';
  const [journalPage, setJournalPage] = useState(1);
  const [expandedDate, setExpandedDate] = useState<string | null>(null);
  const [expandedEntry, setExpandedEntry] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<'orders' | 'accounts'>('orders');
  const [journalAccountFilter, setJournalAccountFilter] = useState('all');
  const businessId = localStorage.getItem('business_id') || '';

  useEffect(() => { loadTab(activeTab); }, [businessId]); // eslint-disable-line react-hooks/exhaustive-deps

  async function loadTab(tabId: string) {
    if (!businessId) return;
    setLoading(true);
    try {
      if (tabId === 'vendors') {
        const v = await apApi.getVendors(businessId);
        setVendors(v);
      } else if (tabId === 'bills') {
        const [v, b] = await Promise.all([apApi.getVendors(businessId), apApi.getBills(businessId)]);
        setVendors(v);
        setBills(b);
      } else if (tabId === 'expenses') {
        const [e, accts] = await Promise.all([apApi.getExpenses(businessId), apApi.getAccounts(businessId)]);
        setExpenses(e);
        setAccounts(accts);
      } else if (tabId === 'accounts') {
        const accts = await apApi.getAccounts(businessId);
        if (Array.isArray(accts) && accts.length === 0) {
          await apApi.seedAccounts(businessId);
          const seeded = await apApi.getAccounts(businessId);
          setAccounts(seeded);
        } else {
          setAccounts(accts);
        }
      } else if (tabId === 'journal') {
        const [accts, journal] = await Promise.all([
          apApi.getAccounts(businessId),
          apApi.getJournalEntries(businessId, { date_from: journalDateFrom, date_to: journalDateTo, page: 1 }),
        ]);
        setAccounts(accts);
        setJournalEntries(Array.isArray(journal) ? journal : journal.data || []);
        setJournalTotal(Array.isArray(journal) ? journal.length : journal.meta?.total || 0);
        setJournalPage(1);
      }
    } finally { setLoading(false); }
  }

  // Reload journal when date filters change
  useEffect(() => {
    if (businessId) loadTab('journal');
  }, [journalDateFrom, journalDateTo]);

  // The next entries of the Journal, as the list scrolls (they come newest first).
  async function loadMoreJournal() {
    if (journalLoadingMore) return;
    setJournalLoadingMore(true);
    try {
      const next = journalPage + 1;
      const journal = await apApi.getJournalEntries(businessId, { date_from: journalDateFrom, date_to: journalDateTo, page: next });
      setJournalEntries((prev) => [...prev, ...(Array.isArray(journal) ? journal : journal.data || [])]);
      setJournalPage(next);
    } finally { setJournalLoadingMore(false); }
  }

  // --- Archive Account ---
  async function handleArchiveAccount(id: string) {
    if (!(await askConfirm({ message: t('ap.account.archiveConfirm'), confirmLabel: t('common:action.archive'), destructive: true }))) return;
    await apApi.archiveAccount(id, businessId);
    setAccounts((prev) => prev.map((a) => a.id === id ? { ...a, status: 'archived' } : a));
  }

  // --- Bills ---
  function openAddBill() {
    billDraft.load(EMPTY_BILL);
    setShowBillForm(true);
  }

  function openEditBill(bill: any) {
    billDraft.load({ vendor_id: bill.vendor_id, invoice_number: bill.invoice_number || '', amount: String((bill.amount / 100).toFixed(2)), due_date: bill.due_date ? bill.due_date.split('T')[0] : '', description: bill.description || '', account_id: bill.account_id || '', _editId: bill.id });
    setShowBillForm(true);
  }

  function handleVendorChange(vendorId: string) {
    const vendor = vendors.find((v: any) => v.id === vendorId);
    const terms = vendor?.payment_terms || 30;
    const dueDate = new Date();
    dueDate.setDate(dueDate.getDate() + terms);
    setBillForm({ ...billForm, vendor_id: vendorId, due_date: dueDate.toISOString().slice(0, 10), account_id: vendor?.default_account_id || billForm.account_id });
  }

  async function persistBill(billForm: any) {
    if (!billForm.vendor_id || !billForm.amount || !billForm.due_date) throw new Error(t('ap.bill.required'));
    {
      if ((billForm as any)._editId) {
        await apApi.updateBill((billForm as any)._editId, businessId, {
          vendor_id: billForm.vendor_id,
          invoice_number: billForm.invoice_number || null,
          amount: Math.round(parseFloat(billForm.amount) * 100),
          due_date: billForm.due_date,
          description: billForm.description || null,
          account_id: billForm.account_id || null,
        });
        loadTab('bills');
      } else {
        const created = await apApi.createBill({ business_id: businessId, vendor_id: billForm.vendor_id, invoice_number: billForm.invoice_number || null, amount: Math.round(parseFloat(billForm.amount) * 100), due_date: billForm.due_date, description: billForm.description || null, account_id: billForm.account_id || null });
        setBills((prev) => [...prev, created]);
      }
      setShowBillForm(false);
    }
  }

  async function handleApproveBill(id: string) {
    try { await apApi.approveBill(id, businessId); loadTab('bills'); }
    catch (err: any) { void showMessage({ message: err?.response?.data?.error || t('ap.bill.approveFailed'), tone: 'error' }); }
  }

  async function handlePayBill(id: string) {
    const bill = bills.find((b: any) => b.id === id);
    const remaining = bill ? (bill.amount - bill.amount_paid) / 100 : 0;
    setFormError((e) => ({ ...e, payment: '' }));
    paymentDraft.load({ bill_id: id, amount: String(remaining.toFixed(2)), payment_date: new Date().toISOString().slice(0, 10), payment_method: 'transfer', reference: '' });
    setShowPaymentForm(true);
  }

  async function persistPayment(paymentForm: any) {
    if (!paymentForm.amount || !paymentForm.bill_id) throw new Error(t('ap.payment.amountRequired'));
    {
      await apApi.payBill(paymentForm.bill_id, businessId, {
        amount: Math.round(parseFloat(paymentForm.amount) * 100),
        payment_date: paymentForm.payment_date || undefined,
        payment_method: paymentForm.payment_method || undefined,
        reference: paymentForm.reference || undefined,
      });
      setShowPaymentForm(false);
      loadTab('bills');
    }
  }

  // --- Expenses ---
  function openAddExpense() {
    expenseDraft.load({ ...EMPTY_EXPENSE, date: new Date().toISOString().slice(0, 10) });
    setShowExpenseForm(true);
  }

  async function persistExpense(expenseForm: any) {
    if (!expenseForm.amount || !expenseForm.date) throw new Error(t('ap.expense.required'));
    {
      if ((expenseForm as any)._editId) {
        const updated = await apApi.updateExpense((expenseForm as any)._editId, businessId, {
          date: expenseForm.date,
          amount: Math.round(parseFloat(expenseForm.amount) * 100),
          account_id: expenseForm.account_id || null,
          description: expenseForm.description || null,
          payment_method: expenseForm.payment_method || 'cash',
        });
        setExpenses((prev: any[]) => prev.map((e) => e.id === (expenseForm as any)._editId ? { ...e, ...updated } : e));
      } else {
        const created = await apApi.createExpense({
          business_id: businessId,
          date: expenseForm.date,
          amount: Math.round(parseFloat(expenseForm.amount) * 100),
          account_id: expenseForm.account_id || null,
          description: expenseForm.description || null,
          payment_method: expenseForm.payment_method || 'cash',
        });
        setExpenses((prev: any[]) => [...prev, created]);
      }
      setShowExpenseForm(false);
    }
  }

  function openEditExpense(expense: any) {
    expenseDraft.load({
      date: expense.date ? expense.date.split('T')[0] : '',
      amount: String((expense.amount / 100).toFixed(2)),
      account_id: expense.account_id || '',
      description: expense.description || '',
      payment_method: expense.payment_method || 'cash',
      _editId: expense.id,
    } as any);
    setShowExpenseForm(true);
  }

  async function handleDeleteExpense(id: string) {
    if (!(await askConfirm({ message: t('ap.expense.deleteConfirm'), confirmLabel: t('common:action.delete'), destructive: true }))) return;
    try {
      await apApi.deleteExpense(id, businessId);
      setExpenses((prev: any[]) => prev.filter((e) => e.id !== id));
    } catch { void showMessage({ message: t('ap.expense.deleteFailed'), tone: 'error' }); }
  }

  // --- Void Journal Entry ---
  async function handleVoidEntry(id: string) {
    if (!(await askConfirm({ message: t('ap.journal.voidConfirm'), confirmLabel: t('common:action.void'), destructive: true }))) return;
    await apApi.voidJournalEntry(id, businessId);
    loadTab('journal');
  }

  // --- Edit Vendor ---
  function openAddVendor() {
    setEditingVendor(null);
    vendorDraft.load(EMPTY_VENDOR);
    setShowVendorForm(true);
  }

  function startEditVendor(vendor: any) {
    setEditingVendor(vendor);
    vendorDraft.load({ name: vendor.name, contact_name: vendor.contact_name || '', email: vendor.email || '', phone: vendor.phone || '', category: vendor.category || '', payment_terms: vendor.payment_terms || 30, address: vendor.address || '', tax_id: vendor.tax_id || '', notes: vendor.notes || '', default_account_id: vendor.default_account_id || '' });
    setShowVendorForm(true);
  }

  async function persistVendor(editVendorForm: any) {
    if (!editVendorForm.name) throw new Error(t('ap.vendor.nameRequired'));
    if (editingVendor) {
      const updated = await apApi.updateVendor(editingVendor.id, businessId, editVendorForm);
      setVendors((prev) => prev.map((v) => (v.id === editingVendor.id ? { ...v, ...updated } : v)));
    } else {
      const created = await apApi.createVendor({ business_id: businessId, ...editVendorForm });
      setVendors((prev) => [...prev, created]);
    }
    setShowVendorForm(false);
    setEditingVendor(null);
  }

  // --- Column definitions ---
  const vendorCols = [
    { key: 'name', header: t('ap.vendor.col'), sortable: true },
    { key: 'contact_name', header: t('ap.vendor.contact') },
    { key: 'email', header: t('ap.vendor.email') },
    { key: 'phone', header: t('ap.vendor.phone') },
    { key: 'payment_terms', header: t('ap.vendor.terms'), filter: 'number' as const, filterUnit: t('ap.vendor.days'), filterLabel: (v: any) => (v ? t('ap.vendor.net', { days: v }) : '—'), render: (v: number) => v ? t('ap.vendor.net', { days: v }) : '—' },
    { key: 'actions', header: '', filter: false as const, render: (_: any, row: any) => (
      <div style={{ display: 'flex', gap: '4px' }}>
        <TableActionButton label={t('common:edit')} variant="edit" onClick={() => startEditVendor(row)} />
        <TableActionButton label={t('ap.archive')} variant="archive" onClick={() => handleArchiveVendor(row.id)} />
      </div>
    )},
  ];

  const billCols = [
    { key: 'vendor_name', header: t('ap.vendor.col'), sortable: true },
    { key: 'invoice_number', header: t('ap.bill.invoice') },
    { key: 'amount', header: t('ap.amount'), filter: 'amount' as const, filterLabel: (v: any) => formatCurrency(Number(v)), render: (v: number) => formatCurrency(v) },
    { key: 'amount_paid', header: t('ap.bill.paid'), filter: 'amount' as const, filterLabel: (v: any) => (Number(v) > 0 ? formatCurrency(Number(v)) : '—'), render: (v: number) => v > 0 ? formatCurrency(v) : '—' },
    { key: 'balance', header: t('ap.bill.balance'), filter: 'amount' as const, filterValue: (row: any) => row.amount - row.amount_paid, filterLabel: (v: any) => formatCurrency(Number(v)), render: (_: any, row: any) => formatCurrency(row.amount - row.amount_paid) },
    { key: 'due_date', header: t('ap.bill.due'), sortable: true, filter: 'date' as const, render: (v: string) => formatDate(v) },
    { key: 'status', header: t('ap.bill.statusCol'), sortable: true, render: (v: string) => <Badge variant={BILL_STATUS[v] || 'neutral'}>{BILL_STATUS_KEYS.includes(v) ? t(`ap.bill.status.${v}`) : v}</Badge> },
    { key: 'actions', header: '', filter: false as const, render: (_: any, row: any) => (
      <div style={{ display: 'flex', gap: '4px' }}>
        <TableActionButton label={t('common:edit')} variant="edit" onClick={() => openEditBill(row)} />
        {/* A bill is paid once approved; draft and pending bills are approved first. */}
        {(row.status === 'draft' || row.status === 'pending' || (row.status === 'overdue' && !row.approved_at)) && <TableActionButton label={t('ap.bill.approve')} variant="activate" onClick={() => handleApproveBill(row.id)} />}
        {(row.status === 'approved' || (row.status === 'overdue' && row.approved_at)) && <TableActionButton label={t('ap.payment.record')} variant="activate" onClick={() => handlePayBill(row.id)} />}
      </div>
    )},
  ];

  const expenseCols = [
    { key: 'date', header: t('ap.date'), sortable: true, filter: 'date' as const, render: (v: string) => formatDate(v) },
    { key: 'amount', header: t('ap.amount'), sortable: true, filter: 'amount' as const, filterLabel: (v: any) => formatCurrency(Number(v)), render: (v: number) => formatCurrency(v) },
    { key: 'account_name', header: t('ap.account.col') },
    { key: 'description', header: t('ap.description') },
    { key: 'payment_method', header: t('ap.expense.paidVia'), render: (v: string) => (EXPENSE_METHODS.includes(v) ? t(`ap.expense.via.${v}`) : v) },
    { key: 'actions', header: '', filter: false as const, render: (_: any, row: any) => (
      <div style={{ display: 'flex', gap: '4px' }}>
        <TableActionButton label={t('common:edit')} variant="edit" onClick={() => openEditExpense(row)} />
        <TableActionButton label={t('common:delete')} variant="delete" onClick={() => handleDeleteExpense(row.id)} />
      </div>
    )},
  ];

  const accountCols = [
    { key: 'code', header: t('ap.account.code'), sortable: true },
    { key: 'account_type', header: t('ap.account.type'), sortable: true, render: (v: string) => (ACCOUNT_TYPES.includes(v) ? t(`ap.account.typeCell.${v}`) : v) },
    { key: 'name', header: t('ap.account.name'), sortable: true },
    { key: 'description', header: t('ap.description') },
    { key: 'actions', header: '', filter: false as const, render: (_: any, row: any) => (
      <div style={{ display: 'flex', gap: '4px', justifyContent: 'flex-end' }}>
        <TableActionButton label={t('common:edit')} variant="edit" onClick={() => openEditAccount(row)} />
        {row.status === 'active' && (
          <TableActionButton label={t('ap.archive')} variant="archive" onClick={() => handleArchiveAccount(row.id)} />
        )}
        {row.status === 'archived' && (
          <TableActionButton label={t('ap.account.restore')} variant="restore" onClick={() => handleUnarchiveAccount(row.id)} />
        )}
      </div>
    )},
  ];

  function openAddAccount() {
    setEditingAccount(null);
    accountDraft.load(EMPTY_ACCOUNT);
    setShowAddAccount(true);
  }

  function openEditAccount(acct: any) {
    setEditingAccount(acct);
    accountDraft.load({ code: acct.code, name: acct.name, account_type: acct.account_type, description: acct.description || '' });
    setShowAddAccount(true);
  }

  async function persistAccount(accountForm: any) {
    if (!accountForm.code || !accountForm.name) throw new Error(t('ap.account.required'));
    {
      if (editingAccount) {
        await apApi.updateAccount(editingAccount.id, businessId, { code: accountForm.code, name: accountForm.name, description: accountForm.description });
      } else {
        await apApi.createAccount({ business_id: businessId, ...accountForm });
      }
      setShowAddAccount(false);
      loadTab('accounts');
    }
  }

  async function handleUnarchiveAccount(id: string) {
    try {
      await apApi.unarchiveAccount(id, businessId);
      loadTab('accounts');
    } catch (err: any) {
      void showMessage({ message: err?.response?.data?.error || t('ap.account.unarchiveFailed'), tone: 'error' });
    }
  }

  // --- Archive Vendor ---
  async function handleArchiveVendor(id: string) {
    if (!(await askConfirm({ message: t('ap.vendor.archiveConfirm'), confirmLabel: t('common:action.archive'), destructive: true }))) return;
    await apApi.updateVendor(id, businessId, { status: 'archived' });
    setVendors((prev) => prev.filter((v) => v.id !== id));
  }

  const filteredAccounts = showArchived ? accounts : accounts.filter((a: any) => a.status === 'active');

  const accountsContent = (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 'var(--space-md)', flexWrap: 'wrap', gap: '16px' }}>
        <div style={{ display: 'flex', gap: '16px', alignItems: 'center' }}>
          <label style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: 'var(--font-size-sm)', color: 'var(--color-text-secondary)', cursor: 'pointer' }}>
            <input type="checkbox" checked={showArchived} onChange={(e) => setShowArchived(e.target.checked)} /> {t('ap.account.showArchived')}
          </label>
        </div>
        <button style={styles.primaryBtn} onClick={openAddAccount}>{t('ap.account.add')}</button>
      </div>
      {showAddAccount && (
        <div style={{ border: '1px solid var(--color-border)', borderRadius: 'var(--radius-md)', padding: 'var(--space-md)', marginBottom: 'var(--space-md)', background: 'var(--color-surface)', ...draftBox(accountDraft.dirty) }}>
          <div style={{ display: 'flex', gap: '16px', alignItems: 'flex-end' }}>
            <div><label style={styles.fieldLabel}>{t('ap.account.code')}</label><input style={{ ...({ ...styles.input, width: '80px' }), ...markAccount('code') }} value={accountForm.code} onChange={(e) => setAccountForm({ ...accountForm, code: e.target.value })} placeholder={t('ap.account.codePlaceholder')} /></div>
            <div><label style={styles.fieldLabel}>{t('ap.account.type')}</label><select style={{ ...({ ...styles.input, width: '120px' }), ...markAccount('account_type') }} value={accountForm.account_type} onChange={(e) => setAccountForm({ ...accountForm, account_type: e.target.value })} disabled={!!editingAccount}>
              {ACCOUNT_TYPES.map((v) => <option key={v} value={v}>{t(`ap.account.typeOption.${v}`)}</option>)}
            </select></div>
            <div><label style={styles.fieldLabel}>{t('ap.account.name')}</label><input style={{ ...({ ...styles.input, width: '280px' }), ...markAccount('name') }} value={accountForm.name} onChange={(e) => setAccountForm({ ...accountForm, name: e.target.value })} placeholder={t('ap.account.namePlaceholder')} /></div>
            <div><label style={styles.fieldLabel}>{t('ap.description')}</label><input style={{ ...({ ...styles.input, width: '280px' }), ...markAccount('description') }} value={accountForm.description} onChange={(e) => setAccountForm({ ...accountForm, description: e.target.value })} placeholder={t('ap.optional')} /></div>
            <div style={{ display: 'flex', gap: '8px', marginLeft: 'auto', position: 'relative' }}>
              <button style={styles.primaryBtn} onClick={() => saveOne('account', accountDraft.save)}>{editingAccount ? t('common:save') : t('common:create')}</button>
              <button style={styles.secondaryBtn} onClick={() => { setShowAddAccount(false); accountDraft.load(EMPTY_ACCOUNT); }}>{t('common:cancel')}</button>
              {errorFor('account')}
            </div>
          </div>
        </div>
      )}
      <Table columns={accountCols} data={filteredAccounts} loading={loading} emptyMessage={t('ap.account.empty')} clientSort />
    </div>
  );

  // A render function, not a component declared inside this page: a nested component is a new
  // type on every render of the page, so it remounted and lost what was open (a day, the filter).
  function renderJournal(entries: any[], ld: boolean, onVoid: (id: string) => void) {

    // Filter entries by account if selected
    const filteredEntries = journalAccountFilter === 'all'
      ? entries
      : entries.filter((entry: any) => entry.lines?.some((line: any) => line.account_id === journalAccountFilter));

    function handleExportCsv() {
      if (filteredEntries.length === 0) return;
      const rows: string[] = [[t('ap.csv.date'), t('ap.csv.entryDescription'), t('ap.csv.referenceType'), t('ap.csv.accountCode'), t('ap.csv.accountName'), t('ap.csv.debit'), t('ap.csv.credit')].join(',')];
      for (const entry of filteredEntries) {
        const date = toISODateOnly(entry.entry_date);
        for (const line of (entry.lines || [])) {
          rows.push([
            date,
            `"${(entry.description || '').replace(/"/g, '""')}"`,
            entry.reference_type || '',
            line.account_code || '',
            `"${(line.account_name || '').replace(/"/g, '""')}"`,
            line.debit > 0 ? (line.debit / 100).toFixed(2) : '',
            line.credit > 0 ? (line.credit / 100).toFixed(2) : '',
          ].join(','));
        }
      }
      const csv = rows.join('\n');
      const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = journalDateFrom ? `journal_${journalDateFrom}_to_${journalDateTo}.csv` : 'journal_all_dates.csv';
      link.click();
      URL.revokeObjectURL(url);
    }

    // Group entries by day (DATE-only value — parse as local to avoid a UTC day-shift)
    const byDate = new Map<string, any[]>();
    for (const entry of filteredEntries) {
      const dateStr = toISODateOnly(entry.entry_date);
      if (!byDate.has(dateStr)) byDate.set(dateStr, []);
      byDate.get(dateStr)!.push(entry);
    }

    // For View 2: aggregate lines by account per date
    function getAccountSummary(dateEntries: any[]) {
      const accountMap = new Map<string, { accountId: string; code: string; name: string; totalDebit: number; totalCredit: number; orders: { id: string; description: string; debit: number; credit: number }[] }>();
      for (const entry of dateEntries) {
        for (const line of (entry.lines || [])) {
          const key = line.account_id;
          if (!accountMap.has(key)) {
            accountMap.set(key, { accountId: key, code: line.account_code, name: line.account_name, totalDebit: 0, totalCredit: 0, orders: [] });
          }
          const acct = accountMap.get(key)!;
          acct.totalDebit += line.debit;
          acct.totalCredit += line.credit;
          acct.orders.push({ id: entry.id, description: entry.description, debit: line.debit, credit: line.credit });
        }
      }
      let result = Array.from(accountMap.values()).sort((a, b) => a.code.localeCompare(b.code));
      if (journalAccountFilter !== 'all') {
        result = result.filter((a) => a.accountId === journalAccountFilter);
      }
      return result;
    }

    // One row per day: the day, how many orders (or accounts) it has and its total; a row opens its details.
    const dayRows = Array.from(byDate.entries()).map(([day, dateEntries]) => {
      const summary = getAccountSummary(dateEntries);
      return {
        id: day, date: day, entries: dateEntries, summary,
        count: viewMode === 'orders' ? dateEntries.length : summary.length,
        total: viewMode === 'orders'
          ? dateEntries.reduce((t: number, e: any) => t + (e.lines?.reduce((s: number, l: any) => s + l.debit, 0) || 0), 0)
          : summary.reduce((t, a) => t + a.totalDebit, 0),
      };
    }).filter((r) => r.count > 0);

    const dayCols = [
      { key: 'date', header: t('ap.date'), sortable: true, filter: 'date' as const, render: (v: string) => formatDateOnly(v) },
      { key: 'count', header: viewMode === 'orders' ? t('ap.journal.orders') : t('ap.journal.accounts'), filter: false as const },
      { key: 'total', header: t('ap.journal.total'), filter: false as const, render: (v: number) => formatCurrency(v) },
    ];

    function renderDay(row: any) {
      if (viewMode === 'orders') {
        return (
          <div>
            {row.entries.map((entry: any) => (
              <div key={entry.id} style={{ borderBottom: '1px solid var(--color-border)' }}>
                <div
                  style={{ padding: '8px 4px', cursor: 'pointer', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}
                  onClick={() => setExpandedEntry(expandedEntry === entry.id ? null : entry.id)}
                >
                  <span style={{ fontSize: 'var(--font-size-sm)' }}>
                    <strong>{entry.description}</strong>
                    {entry.is_void && <Badge variant="error">{t('ap.journal.voided')}</Badge>}
                  </span>
                  <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
                    <span style={{ fontSize: 'var(--font-size-sm)', fontWeight: 500 }}>{formatCurrency(entry.lines?.reduce((s: number, l: any) => s + l.debit, 0) || 0)}</span>
                    {!entry.is_void && <TableActionButton label={t('ap.journal.void')} variant="delete" onClick={() => onVoid(entry.id)} />}
                  </div>
                </div>
                {expandedEntry === entry.id && entry.lines && (
                  <div style={{ paddingLeft: '20px', paddingBottom: '8px' }}>
                    {(journalAccountFilter === 'all' ? entry.lines : entry.lines.filter((l: any) => l.account_id === journalAccountFilter)).map((line: any) => (
                      <div key={line.id} style={{ display: 'flex', justifyContent: 'space-between', padding: '3px 0', fontSize: 'var(--font-size-sm)', color: 'var(--color-text-secondary)' }}>
                        <span>{t('ap.journal.line', { side: line.debit > 0 ? t('ap.journal.debit') : t('ap.journal.credit'), code: line.account_code, name: line.account_name })}</span>
                        <span>{formatCurrency(line.debit || line.credit)}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            ))}
          </div>
        );
      }
      return (
        <div>
          {row.summary.map((acct: any) => (
            <div key={acct.code} style={{ borderBottom: '1px solid var(--color-border)' }}>
              <div
                style={{ padding: '8px 4px', cursor: 'pointer', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}
                onClick={() => setExpandedEntry(expandedEntry === acct.code + row.date ? null : acct.code + row.date)}
              >
                <span style={{ fontSize: 'var(--font-size-sm)' }}><strong>{acct.code} — {acct.name}</strong></span>
                <span style={{ fontSize: 'var(--font-size-sm)' }}>
                  {acct.totalDebit > 0 && <span style={{ marginRight: '16px' }}>{t('ap.journal.debitAmount', { amount: formatCurrency(acct.totalDebit) })}</span>}
                  {acct.totalCredit > 0 && <span>{t('ap.journal.creditAmount', { amount: formatCurrency(acct.totalCredit) })}</span>}
                </span>
              </div>
              {expandedEntry === acct.code + row.date && (
                <div style={{ paddingLeft: '20px', paddingBottom: '8px' }}>
                  {acct.orders.map((ord: any, idx: number) => (
                    <div key={idx} style={{ display: 'flex', justifyContent: 'space-between', padding: '3px 0', fontSize: 'var(--font-size-sm)', color: 'var(--color-text-secondary)' }}>
                      <span>{ord.description}</span>
                      <span>{ord.debit > 0 ? formatCurrency(ord.debit) : formatCurrency(ord.credit)}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          ))}
        </div>
      );
    }

    return (
      <div>
        <div style={{ display: 'flex', gap: '16px', alignItems: 'center', marginBottom: 'var(--space-md)', flexWrap: 'wrap' }}>
          <label style={styles.fieldLabel}>{t('ap.account.col')} <select style={styles.input} value={journalAccountFilter} onChange={(e) => setJournalAccountFilter(e.target.value)}>
            <option value="all">{t('ap.journal.allAccounts')}</option>
            {accounts.map((a: any) => <option key={a.id} value={a.id}>{a.code} — {a.name}</option>)}
          </select></label>
          <div style={{ marginLeft: 'auto', display: 'flex', gap: '4px' }}>
            <button style={styles.secondaryBtn} onClick={handleExportCsv}>{t('ap.journal.exportCsv')}</button>
            <button style={{ ...styles.secondaryBtn, fontWeight: viewMode === 'orders' ? 700 : 400 }} onClick={() => setViewMode('orders')}>{t('ap.journal.byOrder')}</button>
            <button style={{ ...styles.secondaryBtn, fontWeight: viewMode === 'accounts' ? 700 : 400 }} onClick={() => setViewMode('accounts')}>{t('ap.journal.byAccount')}</button>
          </div>
        </div>

        <Table columns={dayCols} data={dayRows} loading={ld} clientSort
          emptyMessage={journalDateFrom ? t('ap.journal.emptyPeriod') : t('ap.journal.empty')}
          filters={journalFilters} onFiltersChange={setJournalFilters} initialSort={{ key: 'date', order: 'desc' }}
          onLoadMore={loadMoreJournal} hasMore={entries.length < journalTotal} loadingMore={journalLoadingMore}
          // The days load from the server for the chosen range, so the filter can't count rows it doesn't hold.
          filterOptions={async () => []}
          onRowClick={(row: any) => setExpandedDate(expandedDate === row.id ? null : row.id)}
          expandedRowId={expandedDate} renderExpanded={renderDay} />
      </div>
    );
  }


  // --- Render ---
  return (
    <div style={styles.page}>
      <LeaveGuard when={dirtySections.length > 0} />
      <StickyPageTop>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '12px', flexWrap: 'wrap', marginBottom: 'var(--space-md)' }}>
          <h1 style={{ ...styles.title, marginBottom: 0 }}>{t('ap.title')}</h1>
        </div>
        <TabBar aria-label={t('ap.tabsLabel')} active={activeTab} onChange={(tab) => { setActiveTab(tab); loadTab(tab); }}
          tabs={AP_TABS.map((tab) => ({ ...tab, label: t(`ap.tab.${tab.key}`), changed: dirtySections.some((s) => s.tab === tab.key) }))} />
      </StickyPageTop>
      <div style={{ marginTop: 'var(--space-md)' }}>
      {[
        { id: 'vendors', content: (
          <div>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 'var(--space-md)' }}>
              <label style={styles.fieldLabel}>{t('common:search')} <input style={{ ...styles.input, width: '200px' }} type="text" placeholder={t('ap.vendor.filterPlaceholder')} value={vendorSearch} onChange={(e) => setVendorSearch(e.target.value)} /></label>
              <button style={styles.primaryBtn} onClick={openAddVendor}>{t('ap.vendor.add')}</button>
            </div>
            {showVendorForm && (
              <div style={{ border: '1px solid var(--color-border)', borderRadius: 'var(--radius-md)', padding: 'var(--space-md)', marginBottom: 'var(--space-md)', background: 'var(--color-surface)', ...draftBox(vendorDraft.dirty) }}>
                <div style={{ display: 'flex', gap: '12px', flexWrap: 'wrap', alignItems: 'flex-end' }}>
                  <div><label style={styles.fieldLabel}>{t('ap.vendor.nameLabel')}</label><input style={{ ...({ ...styles.input, width: '150px' }), ...markVendor('name') }} value={editVendorForm.name} onChange={(e) => setEditVendorForm({ ...editVendorForm, name: e.target.value })} placeholder={t('ap.vendor.namePlaceholder')} /></div>
                  <div><label style={styles.fieldLabel}>{t('ap.vendor.contact')}</label><input style={{ ...({ ...styles.input, width: '130px' }), ...markVendor('contact_name') }} value={editVendorForm.contact_name} onChange={(e) => setEditVendorForm({ ...editVendorForm, contact_name: e.target.value })} placeholder={t('ap.vendor.contactPlaceholder')} /></div>
                  <div><label style={styles.fieldLabel}>{t('ap.vendor.email')}</label><input style={{ ...({ ...styles.input, width: '160px' }), ...markVendor('email') }} value={editVendorForm.email} onChange={(e) => setEditVendorForm({ ...editVendorForm, email: e.target.value })} placeholder={t('ap.vendor.email')} /></div>
                  <div><label style={styles.fieldLabel}>{t('ap.vendor.phone')}</label><input style={{ ...({ ...styles.input, width: '120px' }), ...markVendor('phone') }} value={editVendorForm.phone} onChange={(e) => setEditVendorForm({ ...editVendorForm, phone: e.target.value })} placeholder={t('ap.vendor.phone')} /></div>
                  <div><label style={styles.fieldLabel}>{t('ap.vendor.terms')}</label><input style={{ ...({ ...styles.input, width: '50px' }), ...markVendor('payment_terms') }} type="number" value={editVendorForm.payment_terms} onChange={(e) => setEditVendorForm({ ...editVendorForm, payment_terms: parseInt(e.target.value) || 0 })} /></div>
                  <div><label style={styles.fieldLabel}>{t('ap.vendor.defaultAccount')}</label><select style={{ ...({ ...styles.input, width: '180px' }), ...markVendor('default_account_id') }} value={editVendorForm.default_account_id} onChange={(e) => setEditVendorForm({ ...editVendorForm, default_account_id: e.target.value })}>
                    <option value="">{t('ap.none')}</option>
                    {accounts.filter((a: any) => a.account_type === 'expense' && a.status === 'active').map((a: any) => <option key={a.id} value={a.id}>{a.code} — {a.name}</option>)}
                  </select></div>
                  <div style={{ display: 'flex', gap: '8px', marginLeft: 'auto', position: 'relative' }}>
                    <button style={styles.primaryBtn} onClick={() => saveOne('vendor', vendorDraft.save)}>{editingVendor ? t('common:save') : t('common:create')}</button>
                    <button style={styles.secondaryBtn} onClick={() => { setShowVendorForm(false); vendorDraft.load(EMPTY_VENDOR); }}>{t('common:cancel')}</button>
                    {errorFor('vendor')}
                  </div>
                </div>
              </div>
            )}
            <Table columns={vendorCols} data={vendors.filter((v: any) => !vendorSearch || v.name?.toLowerCase().includes(vendorSearch.toLowerCase()))} loading={loading} emptyMessage={t('ap.vendor.empty')} clientSort />
          </div>
        ) },
        { id: 'bills', content: (
          <div>
            <div style={{ display: 'flex', gap: '16px', alignItems: 'center', marginBottom: 'var(--space-md)', flexWrap: 'wrap' }}>
              <button style={{ ...styles.primaryBtn, marginLeft: 'auto' }} onClick={openAddBill}>{t('ap.bill.add')}</button>
            </div>
            {showBillForm && (
              <div style={{ border: '1px solid var(--color-border)', borderRadius: 'var(--radius-md)', padding: 'var(--space-md)', marginBottom: 'var(--space-md)', background: 'var(--color-surface)', ...draftBox(billDraft.dirty) }}>
                <div style={{ display: 'flex', gap: '16px', flexWrap: 'wrap', alignItems: 'flex-end' }}>
                  <div><label style={styles.fieldLabel}>{t('ap.bill.vendorLabel')}</label><select style={{ ...(styles.input), ...markBill('vendor_id') }} value={billForm.vendor_id} onChange={(e) => handleVendorChange(e.target.value)}>
                    <option value="">{t('ap.select')}</option>
                    {vendors.map((v: any) => <option key={v.id} value={v.id}>{v.name}</option>)}
                  </select></div>
                  <div><label style={styles.fieldLabel}>{t('ap.expense.account')}</label><select style={{ ...(styles.input), ...markBill('account_id') }} value={billForm.account_id} onChange={(e) => setBillForm({ ...billForm, account_id: e.target.value })}>
                    <option value="">{t('ap.select')}</option>
                    {accounts.filter((a: any) => a.account_type === 'expense' && a.status === 'active').map((a: any) => <option key={a.id} value={a.id}>{a.code} — {a.name}</option>)}
                  </select></div>
                  <div><label style={styles.fieldLabel}>{t('ap.bill.invoice')}</label><input style={{ ...(styles.input), ...markBill('invoice_number') }} value={billForm.invoice_number} onChange={(e) => setBillForm({ ...billForm, invoice_number: e.target.value })} /></div>
                  <div><label style={styles.fieldLabel}>{t('ap.amountLabel')}</label><input style={{ ...({ ...styles.input, width: '100px' }), ...markBill('amount') }} type="number" step="0.01" value={billForm.amount} onChange={(e) => setBillForm({ ...billForm, amount: e.target.value })} /></div>
                  <div><label style={styles.fieldLabel}>{t('ap.bill.dueDateLabel')}</label><DateInput style={{ ...(styles.input), ...markBill('due_date') }} value={billForm.due_date} onChange={(val) => setBillForm({ ...billForm, due_date: val })} /></div>
                  <div><label style={styles.fieldLabel}>{t('ap.description')}</label><input style={{ ...(styles.input), ...markBill('description') }} value={billForm.description} onChange={(e) => setBillForm({ ...billForm, description: e.target.value })} placeholder={t('ap.bill.descriptionPlaceholder')} /></div>
                  <div style={{ display: 'flex', gap: '8px', marginLeft: 'auto', position: 'relative' }}>
                    <button style={styles.primaryBtn} onClick={() => saveOne('bill', billDraft.save)}>{(billForm as any)._editId ? t('common:save') : t('common:create')}</button>
                    <button style={styles.secondaryBtn} onClick={() => { setShowBillForm(false); billDraft.load(EMPTY_BILL); }}>{t('common:cancel')}</button>
                    {errorFor('bill')}
                  </div>
                </div>
              </div>
            )}
            {showPaymentForm && (
              <div style={{ border: '1px solid var(--color-border)', borderRadius: 'var(--radius-md)', padding: 'var(--space-md)', marginBottom: 'var(--space-md)', background: 'var(--color-surface)' }}>
                <div style={{ display: 'flex', gap: '12px', flexWrap: 'wrap', alignItems: 'flex-end' }}>
                  <div><label style={styles.fieldLabel}>{t('ap.amountLabel')}</label><input style={{ ...({ ...styles.input, width: '100px' }), ...markPayment('amount') }} type="number" step="0.01" value={paymentForm.amount} onChange={(e) => setPaymentForm({ ...paymentForm, amount: e.target.value })} /></div>
                  <div><label style={styles.fieldLabel}>{t('ap.payment.date')}</label><DateInput style={{ ...(styles.input), ...markPayment('payment_date') }} value={paymentForm.payment_date} onChange={(val) => setPaymentForm({ ...paymentForm, payment_date: val })} /></div>
                  <div><label style={styles.fieldLabel}>{t('ap.payment.method')}</label><select style={{ ...({ ...styles.input, width: '120px' }), ...markPayment('payment_method') }} value={paymentForm.payment_method} onChange={(e) => setPaymentForm({ ...paymentForm, payment_method: e.target.value })}>
                    {BILL_PAY_METHODS.map((v) => <option key={v} value={v}>{t(`ap.method.${v}`)}</option>)}
                  </select></div>
                  <div><label style={styles.fieldLabel}>{t('ap.payment.reference')}</label><input style={{ ...({ ...styles.input, width: '150px' }), ...markPayment('reference') }} value={paymentForm.reference} onChange={(e) => setPaymentForm({ ...paymentForm, reference: e.target.value })} placeholder={t('ap.payment.referencePlaceholder')} /></div>
                  <div style={{ display: 'flex', gap: '8px', marginLeft: 'auto', position: 'relative' }}>
                    <button style={styles.primaryBtn} onClick={() => saveOne('payment', paymentDraft.save)}>{t('ap.payment.record')}</button>
                    <button style={styles.secondaryBtn} onClick={() => { setShowPaymentForm(false); paymentDraft.load(EMPTY_PAYMENT); }}>{t('common:cancel')}</button>
                    {errorFor('payment')}
                  </div>
                </div>
              </div>
            )}
            <Table columns={billCols} data={bills} loading={loading} emptyMessage={t('ap.bill.empty')} clientSort initialSort={{ key: 'due_date', order: 'desc' }} />
          </div>
        ) },
        { id: 'expenses', content: (
          <div>
            <div style={{ display: 'flex', gap: '16px', alignItems: 'center', marginBottom: 'var(--space-md)', flexWrap: 'wrap' }}>
              <button style={{ ...styles.primaryBtn, marginLeft: 'auto' }} onClick={openAddExpense}>{t('ap.expense.add')}</button>
            </div>
            {showExpenseForm && (
              <div style={{ border: '1px solid var(--color-border)', borderRadius: 'var(--radius-md)', padding: 'var(--space-md)', marginBottom: 'var(--space-md)', background: 'var(--color-surface)', ...draftBox(expenseDraft.dirty) }}>
                <div style={{ display: 'flex', gap: '12px', flexWrap: 'wrap', alignItems: 'flex-end' }}>
                  <div><label style={styles.fieldLabel}>{t('ap.dateLabel')}</label><DateInput style={{ ...(styles.input), ...markExpense('date') }} value={expenseForm.date} onChange={(val) => setExpenseForm({ ...expenseForm, date: val })} /></div>
                  <div><label style={styles.fieldLabel}>{t('ap.amountLabel')}</label><input style={{ ...({ ...styles.input, width: '100px' }), ...markExpense('amount') }} type="number" step="0.01" value={expenseForm.amount} onChange={(e) => setExpenseForm({ ...expenseForm, amount: e.target.value })} /></div>
                  <div><label style={styles.fieldLabel}>{t('ap.expense.account')}</label><select style={{ ...({ ...styles.input, width: '180px' }), ...markExpense('account_id') }} value={expenseForm.account_id} onChange={(e) => setExpenseForm({ ...expenseForm, account_id: e.target.value })}>
                    <option value="">{t('ap.select')}</option>
                    {accounts.filter((a: any) => a.account_type === 'expense' && a.status === 'active').map((a: any) => <option key={a.id} value={a.id}>{a.code} — {a.name}</option>)}
                  </select></div>
                  <div><label style={styles.fieldLabel}>{t('ap.description')}</label><input style={{ ...({ ...styles.input, width: '200px' }), ...markExpense('description') }} value={expenseForm.description} onChange={(e) => setExpenseForm({ ...expenseForm, description: e.target.value })} placeholder={t('ap.expense.descriptionPlaceholder')} /></div>
                  <div><label style={styles.fieldLabel}>{t('ap.expense.paidVia')}</label><select style={{ ...({ ...styles.input, width: '100px' }), ...markExpense('payment_method') }} value={expenseForm.payment_method} onChange={(e) => setExpenseForm({ ...expenseForm, payment_method: e.target.value })}>
                    {EXPENSE_METHODS.map((v) => <option key={v} value={v}>{t(`ap.method.${v}`)}</option>)}
                  </select></div>
                  <div style={{ display: 'flex', gap: '8px', marginLeft: 'auto', position: 'relative' }}>
                    <button style={styles.primaryBtn} onClick={() => saveOne('expense', expenseDraft.save)}>{(expenseForm as any)._editId ? t('common:save') : t('common:create')}</button>
                    <button style={styles.secondaryBtn} onClick={() => { setShowExpenseForm(false); expenseDraft.load(EMPTY_EXPENSE); }}>{t('common:cancel')}</button>
                    {errorFor('expense')}
                  </div>
                </div>
              </div>
            )}
            <Table columns={expenseCols} data={expenses} loading={loading} emptyMessage={t('ap.expense.empty')} clientSort initialSort={{ key: 'date', order: 'desc' }} />
          </div>
        ) },
        { id: 'purchase_orders', content: <PurchaseOrdersTab businessId={businessId} /> },
        { id: 'accounts', content: accountsContent },
        { id: 'journal', content: renderJournal(journalEntries, loading, handleVoidEntry) },
      ].filter((t) => t.id === activeTab).map((t) => <div key={t.id}>{t.content}</div>)}
      <div hidden={activeTab !== 'payroll'}><DraftTab tab="payroll"><PayrollTab /></DraftTab></div>
      </div>
    </div>
  );
}

const styles: Record<string, React.CSSProperties> = {
  page: { padding: 'var(--space-lg)', maxWidth: '1200px', margin: '0 auto' },
  title: { fontSize: 'var(--page-title-size)', fontWeight: 'var(--page-title-weight)' as any, color: 'var(--color-text)', marginBottom: 'var(--space-lg)' },
  actionBtn: { background: 'none', border: '1px solid var(--color-border)', borderRadius: 'var(--button-radius)', padding: '4px 10px', fontSize: 'var(--font-size-xs)', cursor: 'pointer', color: 'var(--color-text)', fontFamily: 'var(--font-family)', minHeight: 'var(--button-height-sm)' },
  dangerBtn: { background: 'none', border: '1px solid var(--color-error, #dc3545)', borderRadius: 'var(--radius-md)', padding: '4px 10px', fontSize: 'var(--font-size-xs)', cursor: 'pointer', color: 'var(--color-error, #dc3545)', fontFamily: 'var(--font-family)' },
  primaryBtn: { background: 'var(--color-primary)', color: 'var(--color-primary-contrast, #fff)', border: 'none', borderRadius: 'var(--button-radius)', padding: '8px 16px', fontSize: 'var(--font-size-sm)', cursor: 'pointer', fontFamily: 'var(--font-family)', fontWeight: 'var(--font-weight-medium)' as any, minHeight: 'var(--button-height-sm)' },
  secondaryBtn: { background: 'var(--color-surface)', border: '1px solid var(--color-border)', borderRadius: 'var(--button-radius)', padding: '8px 16px', fontSize: 'var(--font-size-sm)', cursor: 'pointer', color: 'var(--color-text)', fontFamily: 'var(--font-family)', minHeight: 'var(--button-height-sm)' },
  toolbar: { display: 'flex', gap: 'var(--space-md)', alignItems: 'flex-end', marginBottom: 'var(--space-lg)', flexWrap: 'wrap' as const },
  inlineGroup: { display: 'flex', gap: 'var(--space-sm)', alignItems: 'flex-end' },
  fieldLabel: { display: 'flex', flexDirection: 'column' as const, gap: '4px', marginBottom: 'calc(var(--space-xs) * 1.5)', fontSize: 'var(--font-size-xs)', color: 'var(--color-text-secondary)', fontWeight: 'var(--font-weight-medium)' as any },
  input: { padding: '8px 12px', border: '1px solid var(--color-border)', borderRadius: 'var(--radius-md)', fontSize: 'var(--font-size-sm)', fontFamily: 'var(--font-family)', color: 'var(--color-text)', background: 'var(--color-surface)' },
  overlay: { position: 'fixed' as const, inset: 0, background: 'rgba(0,0,0,0.4)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000 },
  modal: { background: 'var(--color-surface-modal, #FFFFFF)', borderRadius: 'var(--radius-lg)', padding: 'var(--space-xl)', width: '100%', maxWidth: '500px', boxShadow: '0 8px 32px rgba(0,0,0,0.2)' },
  modalTitle: { fontSize: 'var(--font-size-lg)', fontWeight: 'var(--font-weight-bold)' as any, color: 'var(--color-text)', marginBottom: 'var(--space-md)' },
  formGrid: { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 'var(--space-md)', marginBottom: 'var(--space-lg)' },
  modalActions: { display: 'flex', justifyContent: 'flex-end', gap: 'var(--space-sm)' },
  reportContent: { marginTop: 'var(--space-md)' },
  reportSummary: { padding: 'var(--space-md)', background: 'var(--color-surface-hover)', borderRadius: 'var(--radius-md)', marginTop: 'var(--space-md)', fontSize: 'var(--font-size-sm)' },
  reconStatus: { marginBottom: 'var(--space-md)' },
  emptyHint: { padding: 'var(--space-2xl)', textAlign: 'center' as const, color: 'var(--color-text-secondary)', fontSize: 'var(--font-size-sm)' },
};
