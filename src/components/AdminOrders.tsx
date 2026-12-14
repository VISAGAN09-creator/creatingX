import { ChevronDown, ChevronUp, Download, LoaderCircle, LogOut, Pencil, RefreshCw, Search, ShieldCheck, X } from 'lucide-react';
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  type AdminOrder,
  type AdminOrderFilter,
  type FulfillmentStatus,
  fetchOrdersPage, AdminRateLimitError,
  deleteAdminOrder,
  deletePendingOrder,
  recoverAdminOrder,
  saveFulfillmentStatuses,
} from '../lib/adminApi';
import { cn } from '../lib/utils';
import { formatPrice } from '../utils/format';
import { Button } from './ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from './ui/dialog';
import { WalkInOrderForm } from './WalkInOrderForm';
import { buildOrdersCsv, customerName, formatOrderDate } from '../utils/ordersCsv';

type AdminOrdersProps = {
  adminEmail: string | null;
  onSignOut: () => Promise<void>;
  onExit: () => void;
  onOpenInventory: () => void;
  onOpenHero: () => void;
  onOpenStocks: () => void;
};

const statusLabels: Record<FulfillmentStatus, string> = {
  production: 'Production',
  out_for_delivery: 'Out for delivery',
  delivered: 'Delivered',
};

const filterLabels: Record<AdminOrderFilter, string> = {
  ...statusLabels,
  pending: 'Pending',
};

const statuses = Object.keys(statusLabels) as FulfillmentStatus[];
const filterOptions = Object.keys(filterLabels) as AdminOrderFilter[];

function initials(name: string) {
  const letters = name.split(/\s+/).filter(Boolean).slice(0, 2).map((part) => part[0]).join('');
  return letters ? letters.toUpperCase() : '?';
}

function itemSummary(order: AdminOrder) {
  if (order.items.length === 0) return 'Items unavailable';
  const first = order.items[0];
  const firstName = first.name || 'Unnamed item';
  return order.items.length === 1 ? `${firstName} × ${first.quantity ?? 1}` : `${firstName} + ${order.items.length - 1} more`;
}

function statusClass(status: FulfillmentStatus) {
  if (status === 'delivered') return 'border-emerald-400/40 bg-emerald-400/10 text-emerald-200';
  if (status === 'out_for_delivery') return 'border-sky-400/40 bg-sky-400/10 text-sky-200';
  return 'border-amber-400/40 bg-amber-400/10 text-amber-100';
}

function downloadOrdersCsv(orders: AdminOrder[]) {
  const csv = buildOrdersCsv(orders);
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = `varataaa-orders-${new Date().toISOString().slice(0, 10)}.csv`;
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

export function AdminOrders({ adminEmail, onSignOut, onExit, onOpenInventory, onOpenHero, onOpenStocks }: AdminOrdersProps) {
  const [filter, setFilter] = useState<AdminOrderFilter>('production');
  const [orders, setOrders] = useState<AdminOrder[]>([]);
  const [pending, setPending] = useState<Record<string, FulfillmentStatus>>({});
  const [trackingIds, setTrackingIds] = useState<Record<string, string>>({});
  const [editingOrderId, setEditingOrderId] = useState<string | null>(null);
  const [expandedOrderId, setExpandedOrderId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);
  const [walkInOpen, setWalkInOpen] = useState(false);
  const [deletingOrderId, setDeletingOrderId] = useState<string | null>(null);
  const [pendingDeleteOrder, setPendingDeleteOrder] = useState<AdminOrder | null>(null);
  const [search, setSearch] = useState('');

  const [cursor, setCursor] = useState<string | null>(null);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [retryAt, setRetryAt] = useState(0);
  const [clock, setClock] = useState(Date.now);
  const [loadedFilter, setLoadedFilter] = useState('');
  const [loadFailed, setLoadFailed] = useState(false);
  const wait = Math.max(0, Math.ceil((retryAt - clock) / 1000));
  const blockedUntil = useRef(0);
  useEffect(() => {
    if (!wait) return;
    const timer = setInterval(() => setClock(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [wait]);

  useEffect(() => {
    const controller = new AbortController();
    if (blockedUntil.current > Date.now()) return;
    setLoading(true);
    setLoadFailed(false);
    setError(null);
    const timer = setTimeout(async () => {
      try {
        const page = await fetchOrdersPage(filter, cursor, controller.signal);
        if (controller.signal.aborted) return;
        setOrders(previous => (cursor ? [...previous, ...page.orders] : page.orders)
          .sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || '')));
        setLoadedFilter(filter);
        setNextCursor(page.nextCursor);
      } catch (error) {
        if (controller.signal.aborted) return;
        if (error instanceof AdminRateLimitError) {
          blockedUntil.current = error.retryAt;
          setRetryAt(error.retryAt);
          setClock(Date.now());
        }
        setLoadFailed(true);
        setError(error instanceof Error ? error.message : 'Unable to load orders.');
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }, 150);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [filter, refreshKey, cursor]);

  useEffect(() => {
    if (loading || wait || loadFailed || !nextCursor || loadedFilter !== filter || (!search.trim() && orders.length > 0)) return;
    const timer = setTimeout(() => setCursor(nextCursor), 400);
    return () => clearTimeout(timer);
  }, [search, nextCursor, filter, loadedFilter, loading, loadFailed, wait, orders.length]);

  function refreshOrders() {
    setCursor(null);
    setRefreshKey(key => key + 1);
  }

  const pendingCount = Object.keys(pending).length;
  const visiblePendingCount = useMemo(
    () => orders.filter((order) => pending[order.orderId]).length,
    [orders, pending],
  );
  const filteredOrders = useMemo(() => {
    const query = search.trim().toLocaleLowerCase();
    if (loadedFilter !== filter) return [];
    if (!query) return orders;
    return orders.filter((order) => [order.orderId, customerName(order), order.customer.email, order.customer.phone]
      .filter(Boolean)
      .some((value) => String(value).toLocaleLowerCase().includes(query)));
  }, [orders, search, loadedFilter, filter]);

  const setPendingStatus = useCallback((order: AdminOrder, nextStatus: FulfillmentStatus) => {
    setPending((current) => {
      const next = { ...current };
      if (nextStatus === order.fulfillmentStatus) delete next[order.orderId];
      else next[order.orderId] = nextStatus;
      return next;
    });
  }, []);

  const saveChanges = async () => {
    const updates = Object.entries(pending).map(([orderId, fulfillmentStatus]) => ({ orderId, fulfillmentStatus,
      ...(fulfillmentStatus === 'out_for_delivery' ? { trackingId: (trackingIds[orderId] ?? orders.find(order => order.orderId === orderId)?.trackingId ?? '').trim() } : {}),
    }));
    if (updates.length === 0 || saving) return;
    if (updates.some(update => update.fulfillmentStatus === 'out_for_delivery' && !update.trackingId)) {
      setError('Enter a tracking ID or tracking address before saving an Out for Delivery status.');
      return;
    }

    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const result = await saveFulfillmentStatuses(updates);
      const completedIds = new Set(result.successful.map((update) => update.orderId));
      if (completedIds.size > 0) {
        setPending((current) => {
          const next = { ...current };
          completedIds.forEach((orderId) => delete next[orderId]);
          return next;
        });
      }

      if (result.failed.length > 0) {
        setError(`${result.failed.length} status update${result.failed.length === 1 ? '' : 's'} failed. Pending changes were kept: ${result.failed.map((failure) => `${failure.orderId || 'unknown order'} — ${failure.message}`).join('; ')}`);
      }
      if (result.successful.length > 0) {
        setNotice(`${result.successful.length} fulfillment status update${result.successful.length === 1 ? '' : 's'} saved.`);
        const emailIssues = result.successful.filter((update) => update.previousStatus === 'production'
          && update.fulfillmentStatus === 'out_for_delivery' && update.outForDeliveryEmail !== 'sent');
        if (emailIssues.length > 0) {
          const emailMessage = `Out-for-delivery email ${emailIssues.length === 1 ? 'was' : 'were'} not sent: ${emailIssues.map((update) => `${update.orderId} (${update.outForDeliveryEmail || 'unavailable'})`).join(', ')}. Retriable delivery failures will be retried automatically.`;
          setError((current) => current ? `${current} ${emailMessage}` : `Fulfillment status saved. ${emailMessage}`);
        }
        refreshOrders();
      }
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : 'Unable to save fulfillment statuses.');
    } finally {
      setSaving(false);
    }
  };

  const exportOrders = async () => {
    if (exporting) return;
    setExporting(true);
    setError(null);
    setNotice(null);
    try {
      // Reuse a complete list; partial pages need the full filtered export.
      const reuse = loadedFilter === filter && !loadFailed;
      const exportRows = reuse ? [...orders] : [];
      let after = reuse ? nextCursor : null;
      if (!reuse || after) {
        do {
          const page = await fetchOrdersPage(filter, after, undefined, true);
          exportRows.push(...page.orders);
          after = page.nextCursor;
        } while (after);
        exportRows.sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
      }
      if (exportRows.length === 0) {
        setNotice(`No ${filterLabels[filter].toLowerCase()} orders are available to export.`);
        return;
      }
      downloadOrdersCsv(exportRows);
      setNotice(`${exportRows.length} order${exportRows.length === 1 ? '' : 's'} exported as CSV.`);
    } catch (exportError) {
      setError(exportError instanceof Error ? exportError.message : 'Unable to export orders.');
    } finally {
      setExporting(false);
    }
  };

  const [recovering, setRecovering] = useState<string | null>(null);
  const recoverOrder = async (order: AdminOrder) => {
    const details = [order.orderId, customerName(order), formatPrice(order.pricing.total)].join(' | ');
    const prompt = order.isPending
      ? 'Verify payment directly with Razorpay and finalize this order if capture is confirmed?'
      : 'Check Gmail Sent for this order first. Confirm that the message was never delivered before resending.';
    const review = order.inventoryConflict
      ? '\nConfirm the stock issue is resolved and fulfillment may proceed. To refund instead, cancel and confirm the refund in Razorpay.'
      : '';
    if (!window.confirm(`${details}\n\n${prompt}${review}`)) return;
    setRecovering(order.orderId);
    setError(null);
    setNotice(null);
    try {
      setNotice(`${order.orderId} - ${await recoverAdminOrder(order)}`);
      refreshOrders();
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Recovery could not be verified.');
    } finally {
      setRecovering(null);
    }
  };

  const deleteOrder = async (order: AdminOrder) => {
    if (deletingOrderId) return;
    const details = [
      'Permanently delete this order from Production?',
      `Customer: ${customerName(order)}`,
      `Order ID: ${order.orderId}`,
      `Amount: ${formatPrice(order.pricing.total)}`,
      `Recorded payment status: ${order.paymentStatus || 'unknown'}`,
      'This cannot be undone. Deleting the order does not cancel or refund its payment.',
    ];
    if (!window.confirm(details.join('\n'))) return;
    setDeletingOrderId(order.orderId); setError(null); setNotice(null);
    try {
      await deleteAdminOrder(order.orderId);
      setOrders(rows => rows.filter(row => row.orderId !== order.orderId));
      setPending(changes => {
        const next = { ...changes };
        delete next[order.orderId];
        return next;
      });
      setNotice(`Order ${order.orderId} permanently deleted. Payment was not refunded.`);
      refreshOrders();
    }
    catch (deleteError) { setError(deleteError instanceof Error ? deleteError.message : 'Unable to delete this order.'); }
    finally { setDeletingOrderId(null); }
  };

  const deletePendingRow = async () => {
    if (!pendingDeleteOrder || deletingOrderId) return;
    const orderId = pendingDeleteOrder.orderId;
    setDeletingOrderId(orderId);
    setError(null);
    setNotice(null);
    try {
      await deletePendingOrder(orderId);
      setOrders(rows => rows.filter(row => row.orderId !== orderId));
      setPendingDeleteOrder(null);
      setNotice(`Order ${orderId} permanently deleted from Pending Fulfillment.`);
      refreshOrders();
    } catch (deleteError) {
      setError(deleteError instanceof Error ? deleteError.message : 'Unable to delete this pending order.');
    } finally {
      setDeletingOrderId(null);
    }
  };

  return (
    <>
    <main className="admin-workspace relative z-[1] min-h-screen bg-[var(--admin-ground)] px-4 py-5 text-zinc-100 sm:px-7 sm:py-8 lg:px-10">
      <section className="mx-auto w-full max-w-[1500px]">
        <header className="admin-topbar">
          <div className="mb-3 flex items-center gap-2 text-xs font-semibold uppercase tracking-[0.16em] text-zinc-500">
              <ShieldCheck size={15} aria-hidden="true" /> VARATAAA administration
            </div>
          <nav aria-label="Administration"><button type="button" onClick={onOpenHero} className="rounded-lg border border-white/15 px-3 py-2 text-zinc-300 transition hover:border-white/35 hover:text-white">Hero Section</button><button type="button" onClick={onOpenInventory} className="rounded-lg border border-white/15 px-3 py-2 text-zinc-300 transition hover:border-white/35 hover:text-white">Inventory</button>
             <button type="button" onClick={onOpenStocks} className="rounded-lg border border-white/15 px-3 py-2 text-zinc-300 transition hover:border-white/35 hover:text-white">Inventory-Stocks</button>
            <button type="button" onClick={onExit} className="rounded-lg border border-white/15 px-3 py-2 text-zinc-300 transition hover:border-white/35 hover:text-white">Storefront</button>
            <button type="button" onClick={() => void onSignOut()} className="inline-flex items-center gap-2 rounded-lg border border-white/15 px-3 py-2 text-zinc-300 transition hover:border-white/35 hover:text-white">
              <LogOut size={15} aria-hidden="true" /> Sign out
            </button></nav>
          <span className="max-w-[220px] truncate text-zinc-500">{adminEmail || 'Authorized administrator'}</span>
        </header>
        <div className="admin-desk">
        <header className="admin-title"><div><h1 className="font-display text-3xl font-bold tracking-tight text-white sm:text-4xl">Orders</h1>
            <p className="mt-2 text-sm text-zinc-400">Manage fulfillment without changing verified payment records.</p></div><div className="admin-page-actions"><Button type="button" variant="outline" onClick={() => void exportOrders()} disabled={exporting || loading} className="border-white/20 bg-transparent text-zinc-100 hover:bg-white/10 hover:text-white">
              {exporting ? <LoaderCircle className="mr-2 animate-spin" size={15} aria-hidden="true" /> : <Download className="mr-2" size={15} aria-hidden="true" />}
              {exporting ? 'Exporting' : 'Export as CSV'}
            </Button>
            <Button type="button" onClick={() => setWalkInOpen(true)} className="bg-white text-black hover:bg-zinc-200">+ Create Order</Button></div></header>

        <div className="admin-query"><label className="relative block">
            <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-zinc-500" size={16} aria-hidden="true" />
            <input aria-label="Search orders" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search by order ID, customer, email, or phone" className="h-11 w-full rounded-lg border border-white/15 bg-[var(--admin-panel)] pl-9 pr-10 text-sm text-white outline-none transition focus:border-white/50" />
            {search && <button type="button" onClick={() => setSearch('')} className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-1.5 text-zinc-400 hover:bg-white/10 hover:text-white" aria-label="Clear order search"><X size={16} /></button>}
          </label><label className="flex items-center gap-3 text-sm font-medium text-zinc-300">
              Fulfillment status
              <select
                value={filter}
                onChange={(event) => {
                  setCursor(null);
                  setFilter(event.target.value as AdminOrderFilter);
                  setEditingOrderId(null);
                  setExpandedOrderId(null);
                }}
                disabled={saving || exporting || wait > 0}
                className="min-h-10 rounded-lg border border-white/15 bg-[var(--admin-field)] px-3 text-sm text-white outline-none transition focus:border-white/50 focus:ring-2 focus:ring-white/15 disabled:cursor-not-allowed disabled:opacity-60"
              >
                {filterOptions.map((option) => <option key={option} value={option}>{filterLabels[option]}</option>)}
              </select>
            </label><button
            type="button"
            onClick={refreshOrders}
            disabled={loading || saving || wait > 0}
            className="inline-flex items-center justify-center gap-2 self-start rounded-lg px-3 py-2 text-sm text-zinc-400 transition hover:bg-white/5 hover:text-white disabled:cursor-not-allowed disabled:opacity-50 sm:self-auto"
          >
            <RefreshCw size={15} className={loading ? 'animate-spin' : ''} aria-hidden="true" /> Refresh
          </button></div>
        {wait > 0 && <p role="status">Order requests can resume in {wait} seconds.</p>}
        <div aria-live="polite" className="mb-4 space-y-2">
          {notice && <p className="rounded-lg border border-emerald-400/30 bg-emerald-400/10 px-4 py-3 text-sm text-emerald-100">{notice}</p>}
          {error && <p role="alert" className="rounded-lg border border-red-400/30 bg-red-400/10 px-4 py-3 text-sm text-red-100">{error}</p>}
          {pendingCount > 0 && <p className="text-sm text-amber-200">{pendingCount} unsaved change{pendingCount === 1 ? '' : 's'}{visiblePendingCount !== pendingCount ? ' across filtered orders' : ''}.</p>}
        </div>

        <div className="overflow-hidden rounded-xl border border-white/10 bg-[var(--admin-panel)] shadow-2xl shadow-black/20">
          <div className="overflow-x-auto">
            <table className="w-full min-w-[1110px] border-collapse text-left text-sm">
              <thead className="border-b border-white/10 bg-white/[0.025] text-xs uppercase tracking-[0.12em] text-zinc-500">
                <tr>
                  <th className="px-5 py-4 font-medium">Order</th>
                  <th className="px-5 py-4 font-medium">Customer</th>
                  <th className="px-5 py-4 font-medium">Items</th>
                  <th className="px-5 py-4 font-medium">Total</th>
                  <th className="px-5 py-4 font-medium">Payment</th>
                  <th className="px-5 py-3 font-medium">
                    <div className="flex items-center justify-between gap-3">
                      <span>Date</span>
                      <Button
                        type="button"
                        size="default"
                        onClick={() => void saveChanges()}
                        disabled={pendingCount === 0 || saving}
                        className="h-8 bg-white px-3 text-xs text-black hover:bg-zinc-200"
                      >
                        {saving && <LoaderCircle className="mr-1.5 animate-spin" size={13} aria-hidden="true" />}
                        {saving ? 'Saving' : `Save${pendingCount ? ` (${pendingCount})` : ''}`}
                      </Button>
                    </div>
                  </th>
                  <th className="w-12 px-2 py-4" aria-label="Edit fulfillment status" />
                  <th className="px-5 py-4 font-medium">Fulfillment</th>
                </tr>
              </thead>
              <tbody>
                {loading ? (
                  <tr><td colSpan={8} className="px-5 py-14 text-center text-zinc-400"><LoaderCircle className="mx-auto mb-3 animate-spin" size={20} aria-hidden="true" />Loading {filterLabels[filter].toLowerCase()} orders...</td></tr>
                ) : filteredOrders.length === 0 ? (
                  <tr><td colSpan={8} className="px-5 py-14 text-center text-zinc-400">{loadFailed ? 'Order list unavailable. Use Refresh to retry.' : nextCursor ? 'More records are available to search.' : search.trim() ? `No ${filterLabels[filter].toLowerCase()} orders match “${search.trim()}”.` : filter === 'pending' ? 'No orders are currently pending.' : `No orders are currently in ${filterLabels[filter].toLowerCase()}.`}</td></tr>
                ) : filteredOrders.map((order) => {
                  const proposedStatus = pending[order.orderId] || order.fulfillmentStatus;
                  const isEditing = editingOrderId === order.orderId;
                  const isExpanded = expandedOrderId === order.orderId;
                  const customer = customerName(order);
                  return (
                    <Fragment key={order.orderId}>
                      <tr className={cn('border-b border-white/[0.07] transition-colors hover:bg-white/[0.025]', pending[order.orderId] && 'bg-amber-300/[0.045]')}>
                        <td className="px-5 py-4 align-top"><span className="font-mono text-xs text-zinc-300">{order.orderId}</span></td>
                        <td className="px-5 py-4 align-top">
                          <div className="flex items-center gap-3">
                            <span className="grid size-9 shrink-0 place-items-center rounded-full border border-white/15 bg-zinc-800 text-xs font-semibold text-zinc-200">{initials(customer)}</span>
                            <div className="min-w-0"><p className="truncate font-medium text-zinc-100">{customer}</p><p className="mt-0.5 truncate text-xs text-zinc-500">{order.customer.email || order.customer.phone || 'Contact unavailable'}</p></div>
                          </div>
                        </td>
                        <td className="px-5 py-4 align-top">
                          <button type="button" onClick={() => setExpandedOrderId(isExpanded ? null : order.orderId)} className="inline-flex max-w-[205px] items-center gap-1.5 text-left text-zinc-300 transition hover:text-white">
                            <span className="truncate">{itemSummary(order)}</span>{isExpanded ? <ChevronUp size={15} aria-hidden="true" /> : <ChevronDown size={15} aria-hidden="true" />}
                          </button>
                        </td>
                        <td className="px-5 py-4 align-top font-medium text-zinc-100">{formatPrice(order.pricing.total)}</td>
                        <td className="px-5 py-4 align-top"><p className="text-zinc-200">{order.orderType === 'walk-in' ? 'Walk-in' : 'Online'}</p><p className="mt-1 text-xs capitalize text-zinc-400">{order.payment.method === 'other' ? order.payment.otherMethod || 'Other' : order.payment.method || order.payment.gateway || '—'}</p><p className="mt-1 text-xs text-zinc-500">{order.paymentStatus || '—'}</p>{order.isPending && <button type="button" aria-label={`Delete pending order ${order.orderId}`} onClick={() => setPendingDeleteOrder(order)} className="mt-2 rounded-md border border-red-400/40 bg-transparent px-2 py-1 text-xs text-red-200 transition hover:bg-red-400/10 focus-visible:outline focus-visible:outline-2 focus-visible:outline-red-300">Delete</button>}</td>
                        <td className="px-5 py-4 align-top whitespace-nowrap text-zinc-300">{formatOrderDate(order.createdAt)}{!order.isPending && order.fulfillmentStatus === 'production' && <button type="button" aria-label={`Delete order ${order.orderId}`} onClick={() => void deleteOrder(order)} disabled={Boolean(deletingOrderId)} className="mt-2 block rounded-lg border border-red-400/30 px-2 py-1 text-xs text-red-200 hover:bg-red-400/10 disabled:opacity-50">{deletingOrderId === order.orderId ? 'Deleting…' : 'Delete'}</button>}</td>
                        <td className="px-2 py-4 align-top">
                          {(order.isPending || order.canResendEmail) && (
                            <Button type="button" size="default" variant="outline" disabled={Boolean(recovering)} onClick={() => void recoverOrder(order)}>
                              {recovering === order.orderId ? 'Checking...' : order.isPending ? 'Verify & Recover' : 'Resend confirmation'}
                            </Button>
                          )}
                          {!order.isPending && (
                            <button type="button" onClick={() => setEditingOrderId(isEditing ? null : order.orderId)} aria-label={`Edit fulfillment status for order ${order.orderId}`} aria-expanded={isEditing} className="grid size-9 place-items-center rounded-lg border border-white/15 text-zinc-300 transition hover:border-white/40 hover:bg-white/10 hover:text-white focus:outline-none focus:ring-2 focus:ring-white/30">
                              <Pencil size={15} aria-hidden="true" />
                            </button>
                          )}
                        </td>
                        <td className="px-5 py-4 align-top">
                          {order.isPending ? (
                            <span className="inline-flex rounded-full border border-zinc-400/40 bg-zinc-400/10 px-2.5 py-1 text-xs font-medium text-zinc-200">Pending</span>
                          ) : isEditing ? (
                            <div className="grid gap-2"><label className="block"><span className="sr-only">Fulfillment status for {order.orderId}</span><select value={proposedStatus} onChange={(event) => setPendingStatus(order, event.target.value as FulfillmentStatus)} disabled={saving} className="min-h-9 rounded-md border border-white/20 bg-[var(--admin-ground)] px-2 text-sm text-white outline-none focus:border-white/50 disabled:opacity-50">{statuses.map((status) => <option key={status} value={status}>{statusLabels[status]}</option>)}</select></label>{proposedStatus === 'out_for_delivery' && <label className="grid min-w-64 gap-1 text-xs text-zinc-300"><span>Tracking ID / Tracking Address</span><input value={trackingIds[order.orderId] ?? order.trackingId ?? ''} onChange={event => setTrackingIds(current => ({ ...current, [order.orderId]: event.target.value }))} disabled={saving} maxLength={2000} placeholder="Enter or paste the courier tracking ID or tracking address." className="min-h-10 rounded-md border border-white/20 bg-[var(--admin-ground)] px-3 text-sm text-white placeholder:text-zinc-500 outline-none focus:border-white/50 disabled:opacity-50" /></label>}</div>
                          ) : <div><span className={cn('inline-flex rounded-full border px-2.5 py-1 text-xs font-medium', statusClass(proposedStatus))}>{statusLabels[proposedStatus]}</span>{pending[order.orderId] && <p className="mt-1.5 text-xs text-amber-200">Unsaved change</p>}</div>}
                        </td>
                      </tr>
                      {isExpanded && <tr className="border-b border-white/[0.07] bg-black/20"><td colSpan={8} className="px-5 py-5"><div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_280px]"><div><h2 className="mb-3 text-xs font-semibold uppercase tracking-[0.12em] text-zinc-500">Complete order items</h2><ul className="space-y-2">{order.items.map((item, index) => <li key={`${item.id || item.name || 'item'}-${index}`} className="flex items-center justify-between gap-4 rounded-lg border border-white/10 bg-white/[0.025] px-3 py-2.5 text-sm"><span className="min-w-0 text-zinc-200"><span className="block truncate">{item.name || 'Unnamed item'} <span className="text-zinc-500">× {item.quantity ?? 1}</span></span>{(item.size || item.mensSize || item.womensSize || item.color) && <span className="mt-1 block text-xs text-zinc-500">{[item.size && `Size: ${item.size}`, item.mensSize && `Men's size: ${item.mensSize}`, item.womensSize && `Women's size: ${item.womensSize}`, item.color && `Color: ${item.color}`].filter(Boolean).join(' · ')}</span>}</span><span className="whitespace-nowrap text-zinc-400">{formatPrice(item.price)}</span></li>)}</ul></div><div><h2 className="mb-3 text-xs font-semibold uppercase tracking-[0.12em] text-zinc-500">Delivery details</h2><p className="text-sm leading-6 text-zinc-300">{[order.shipping.doorNo, order.shipping.addressLine1 ?? order.shipping.address, order.shipping.addressLine2 ?? order.shipping.apartment, order.shipping.city, order.shipping.state, order.shipping.pinCode, order.shipping.country].filter(Boolean).join(', ') || 'Delivery details unavailable'}</p>{order.customer.phone && <p className="mt-2 text-sm text-zinc-400">{order.customer.phone}</p>}{order.trackingId && <div className="mt-4"><h3 className="text-xs font-semibold uppercase tracking-[0.12em] text-zinc-500">Tracking ID / Tracking Address</h3><div className="mt-1 flex items-start gap-2"><p className="min-w-0 break-all text-sm text-zinc-200">{order.trackingId}</p><button type="button" onClick={() => void navigator.clipboard.writeText(order.trackingId!).then(() => setNotice("Tracking reference copied.")).catch(() => setError("Unable to copy tracking reference."))} className="shrink-0 rounded border border-white/20 px-2 py-1 text-xs text-zinc-200 hover:bg-white/10">Copy</button></div></div>}</div></div></td></tr>}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
        {nextCursor && loadedFilter === filter && <Button disabled={loading || wait > 0} onClick={() => {
          if (loadFailed && cursor === nextCursor) setRefreshKey(key => key + 1);
          else setCursor(nextCursor);
        }}>Load more orders</Button>}
      </div></section>
    </main>
    {walkInOpen && <WalkInOrderForm onClose={() => setWalkInOpen(false)} onCreated={() => { refreshOrders(); setNotice('Walk-in order created successfully.'); }} />}
    <Dialog open={Boolean(pendingDeleteOrder)} onOpenChange={open => { if (!open && !deletingOrderId) setPendingDeleteOrder(null); }}>
      <DialogContent className="border-white/15 bg-[var(--admin-panel)] text-zinc-100">
        <DialogTitle>Delete Pending Order?</DialogTitle>
        <DialogDescription className="text-zinc-300">This permanently deletes the pending checkout record from Firestore. It cannot be undone and payment recovery will no longer be possible for this order. This does not refund any payment.</DialogDescription>
        {pendingDeleteOrder && <div className="space-y-1 text-sm"><p>Customer: {customerName(pendingDeleteOrder)}</p><p>Order ID: {pendingDeleteOrder.orderId}</p><p>Amount: {formatPrice(pendingDeleteOrder.pricing.total)}</p></div>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" disabled={Boolean(deletingOrderId)} onClick={() => setPendingDeleteOrder(null)}>Cancel</Button>
          <Button type="button" disabled={Boolean(deletingOrderId)} onClick={() => void deletePendingRow()} className="bg-red-700 text-white hover:bg-red-600">{deletingOrderId ? 'Deleting…' : 'Confirm Delete'}</Button>
        </div>
      </DialogContent>
    </Dialog>
    </>
  );
}
