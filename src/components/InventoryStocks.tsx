import { ArrowDown, ArrowLeft, ArrowUp, GripVertical, LoaderCircle, LogOut, Plus, Save, Trash2, X } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState, type DragEvent } from 'react';
import {
  createInventoryStockType,
  deleteInventoryStockColor,
  deleteInventoryStockType,
  fetchInventoryStockColors,
  fetchInventoryStockTypes,
  INVENTORY_STOCK_SIZES,
  renameInventoryStockType,
  reorderInventoryStockTypes,
  saveInventoryStockColors,
  type InventoryStockColor,
  type InventoryStockSize,
  type InventoryStockType,
} from '../lib/adminApi';
import { Button } from './ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from './ui/dialog';

type Section = 'orders' | 'inventory' | 'create' | 'stocks';
type ColorDraft = { key: string; id?: string; version?: number; name: string; quantities: Record<InventoryStockSize, string> };
type DeleteTarget = { kind: 'type'; item: InventoryStockType } | { kind: 'color'; item: InventoryStockColor };

const emptyQuantities = () => Object.fromEntries(INVENTORY_STOCK_SIZES.map((size) => [size, '0'])) as Record<InventoryStockSize, string>;
const normalizedName = (value: string) => value.trim().replace(/\s+/g, ' ').normalize('NFKC').toLocaleLowerCase('en-US');
const quantityIsValid = (value: string) => /^\d+$/.test(value) && Number.isSafeInteger(Number(value));
const toDraft = (color: InventoryStockColor): ColorDraft => ({
  key: color.id, id: color.id, version: color.version, name: color.name,
  quantities: Object.fromEntries(INVENTORY_STOCK_SIZES.map((size) => [size, String(color.quantities[size] ?? 0)])) as Record<InventoryStockSize, string>,
});
const draftTotal = (draft: ColorDraft) => {
  if (!INVENTORY_STOCK_SIZES.every((size) => quantityIsValid(draft.quantities[size]))) return null;
  const total = INVENTORY_STOCK_SIZES.reduce((sum, size) => sum + Number(draft.quantities[size]), 0);
  return Number.isSafeInteger(total) ? total : null;
};

export function InventoryStocks({
  adminEmail, onSignOut, onExit, onNavigate,
}: {
  adminEmail: string | null;
  onSignOut: () => Promise<void>;
  onExit: () => void;
  onNavigate: (section: Section) => void;
}) {
  const [types, setTypes] = useState<InventoryStockType[]>([]);
  const [orderVersion, setOrderVersion] = useState(0);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const selectedType = types.find((type) => type.id === selectedId) || null;
  const [colors, setColors] = useState<InventoryStockColor[]>([]);
  const [drafts, setDrafts] = useState<ColorDraft[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [addingType, setAddingType] = useState(false);
  const [newTypeName, setNewTypeName] = useState('');
  const [editingTypeId, setEditingTypeId] = useState<string | null>(null);
  const [typeNameDraft, setTypeNameDraft] = useState('');
  const [draggedId, setDraggedId] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<DeleteTarget | null>(null);
  const [message, setMessage] = useState<{ kind: 'error' | 'success'; text: string } | null>(null);

  const reloadTypes = useCallback(async () => {
    const result = await fetchInventoryStockTypes();
    setTypes(result.types);
    setOrderVersion(result.orderVersion);
  }, []);

  useEffect(() => {
    let active = true;
    fetchInventoryStockTypes().then((result) => {
      if (!active) return;
      setTypes(result.types);
      setOrderVersion(result.orderVersion);
    }).catch((error: unknown) => {
      if (active) setMessage({ kind: 'error', text: error instanceof Error ? error.message : 'Unable to load Inventory-Stocks.' });
    }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (!selectedId) { setColors([]); setDrafts([]); return; }
    const controller = new AbortController();
    setLoading(true);
    fetchInventoryStockColors(selectedId, controller.signal).then(({ colors: next }) => {
      if (controller.signal.aborted) return;
      setColors(next);
      setDrafts(next.map(toDraft));
      setMessage(null);
    }).catch((error: unknown) => {
      if (!controller.signal.aborted) setMessage({ kind: 'error', text: error instanceof Error ? error.message : 'Unable to load color stock.' });
    }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [selectedId]);

  const dirtyRows = useMemo(() => drafts.filter((draft) => {
    if (!draft.id) return true;
    const original = colors.find((color) => color.id === draft.id);
    return !original || draft.name !== original.name || INVENTORY_STOCK_SIZES.some((size) => draft.quantities[size] !== String(original.quantities[size] ?? 0));
  }), [colors, drafts]);
  const hasUnsavedChanges = dirtyRows.length > 0;
  const duplicateColorNames = useMemo(() => {
    const counts = new Map<string, number>();
    drafts.forEach((draft) => {
      const key = normalizedName(draft.name);
      if (key) counts.set(key, (counts.get(key) || 0) + 1);
    });
    return [...counts.values()].some((count) => count > 1);
  }, [drafts]);
  const invalidColorFields = drafts.some((draft) => !normalizedName(draft.name) || INVENTORY_STOCK_SIZES.some((size) => !quantityIsValid(draft.quantities[size])));
  const invalidDrafts = invalidColorFields || duplicateColorNames || drafts.some((draft) => draftTotal(draft) === null);
  const draftTypeTotal = drafts.reduce<number | null>((sum, draft) => {
    const total = draftTotal(draft);
    if (sum === null || total === null || !Number.isSafeInteger(sum + total)) return null;
    return sum + total;
  }, 0);

  useEffect(() => {
    if (!hasUnsavedChanges) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ''; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [hasUnsavedChanges]);

  const navigate = (section: Section) => {
    if (saving) return;
    if (hasUnsavedChanges && !window.confirm('You have unsaved stock changes. Leave without saving?')) return;
    onNavigate(section);
  };
  const exit = () => {
    if (saving) return;
    if (hasUnsavedChanges && !window.confirm('You have unsaved stock changes. Leave without saving?')) return;
    onExit();
  };
  const signOut = () => {
    if (saving) return;
    if (hasUnsavedChanges && !window.confirm('You have unsaved stock changes. Leave without saving?')) return;
    void onSignOut();
  };
  const goToTypes = () => {
    if (saving) return;
    if (hasUnsavedChanges && !window.confirm('You have unsaved stock changes. Leave without saving?')) return;
    setSelectedId(null);
    setMessage(null);
  };

  const addType = async () => {
    const name = newTypeName.trim().replace(/\s+/g, ' ');
    if (!name) { setMessage({ kind: 'error', text: 'Enter a T-shirt type name.' }); return; }
    if (types.some((type) => normalizedName(type.name) === normalizedName(name))) { setMessage({ kind: 'error', text: 'A T-shirt type with this name already exists.' }); return; }
    setSaving(true);
    setMessage(null);
    try {
      await createInventoryStockType(name);
      await reloadTypes();
      setNewTypeName('');
      setAddingType(false);
      setMessage({ kind: 'success', text: `${name} was added.` });
    } catch (error) { setMessage({ kind: 'error', text: error instanceof Error ? error.message : 'Unable to add the T-shirt type.' }); }
    finally { setSaving(false); }
  };

  const renameType = async (type: InventoryStockType) => {
    const name = typeNameDraft.trim().replace(/\s+/g, ' ');
    if (!name) { setMessage({ kind: 'error', text: 'Enter a T-shirt type name.' }); return; }
    setSaving(true);
    setMessage(null);
    try {
      await renameInventoryStockType(type, name);
      await reloadTypes();
      setEditingTypeId(null);
      setMessage({ kind: 'success', text: 'T-shirt type renamed.' });
    } catch (error) { setMessage({ kind: 'error', text: error instanceof Error ? error.message : 'Unable to rename the T-shirt type.' }); }
    finally { setSaving(false); }
  };

  const reorder = async (fromId: string, toId: string) => {
    if (fromId === toId || saving) return;
    const next = [...types];
    const from = next.findIndex((type) => type.id === fromId);
    const to = next.findIndex((type) => type.id === toId);
    if (from < 0 || to < 0) return;
    const [moved] = next.splice(from, 1);
    next.splice(to, 0, moved);
    setSaving(true);
    setMessage(null);
    try {
      const result = await reorderInventoryStockTypes(next.map((type) => type.id), orderVersion);
      setTypes(next.map((type, sortOrder) => ({ ...type, sortOrder })));
      const body = result.body as { orderVersion?: number } | null;
      if (Number.isSafeInteger(body?.orderVersion)) setOrderVersion(body!.orderVersion!);
      setMessage({ kind: 'success', text: 'Type order saved.' });
    } catch (error) {
      setMessage({ kind: 'error', text: error instanceof Error ? error.message : 'Unable to reorder types.' });
      try { await reloadTypes(); } catch { /* keep the last visible order and error */ }
    } finally { setSaving(false); setDraggedId(null); }
  };

  const confirmDelete = async () => {
    if (!deleteTarget) return;
    setSaving(true);
    setMessage(null);
    try {
      if (deleteTarget.kind === 'type') {
        await deleteInventoryStockType(deleteTarget.item);
        await reloadTypes();
        if (selectedId === deleteTarget.item.id) setSelectedId(null);
        setMessage({ kind: 'success', text: 'T-shirt type and its color stock were deleted.' });
      } else if (selectedId) {
        await deleteInventoryStockColor(selectedId, deleteTarget.item);
        setColors((current) => current.filter((color) => color.id !== deleteTarget.item.id));
        setDrafts((current) => current.filter((draft) => draft.id !== deleteTarget.item.id));
        setMessage({ kind: 'success', text: `${deleteTarget.item.name} and its size quantities were deleted.` });
        await reloadTypes();
      }
      setDeleteTarget(null);
    } catch (error) {
      setMessage({ kind: 'error', text: error instanceof Error ? error.message : 'Delete failed. Refresh and retry.' });
      if (deleteTarget.kind === 'type') { try { await reloadTypes(); } catch { /* show the original error */ } }
    } finally { setSaving(false); }
  };

  const updateDraft = (key: string, update: Partial<ColorDraft>) => {
    setDrafts((current) => current.map((draft) => draft.key === key ? { ...draft, ...update } : draft));
    setMessage(null);
  };
  const addColor = () => setDrafts((current) => [...current, { key: `new-${crypto.randomUUID()}`, name: '', quantities: emptyQuantities() }]);

  const saveColors = async () => {
    if (!selectedId || invalidDrafts || !hasUnsavedChanges) return;
    setSaving(true);
    setMessage(null);
    const changes = dirtyRows.map((draft) => ({
      ...(draft.id ? { id: draft.id, version: draft.version } : {}),
      name: draft.name.trim().replace(/\s+/g, ' '),
      quantities: Object.fromEntries(INVENTORY_STOCK_SIZES.map((size) => [size, Number(draft.quantities[size])])) as Record<InventoryStockSize, number>,
    }));
    try {
      const saved = await saveInventoryStockColors(selectedId, changes);
      setColors(saved);
      setDrafts(saved.map(toDraft));
      setMessage({ kind: 'success', text: 'Stock changes saved.' });
      try { await reloadTypes(); } catch { setMessage({ kind: 'success', text: 'Stock saved. Type totals will refresh when you return to the list.' }); }
    } catch (error) { setMessage({ kind: 'error', text: error instanceof Error ? error.message : 'Unable to save stock changes. Your edits are still here.' }); }
    finally { setSaving(false); }
  };

  const onDrop = (event: DragEvent<HTMLTableRowElement>, targetId: string) => {
    event.preventDefault();
    if (draggedId) void reorder(draggedId, targetId);
  };

  return (
    <main className="admin-workspace relative z-[1] min-h-screen bg-[var(--admin-ground)] px-4 py-5 text-zinc-100 sm:px-7 sm:py-8 lg:px-10">
      <section className="mx-auto w-full max-w-6xl">
        <header className="admin-topbar">
          <div className="mb-3 flex items-center gap-2 text-xs font-semibold uppercase tracking-[0.16em] text-zinc-500">VARATAAA administration</div>
          <nav aria-label="Administration" className="flex flex-wrap gap-2">
            <button type="button" onClick={() => navigate('orders')} disabled={saving} className="rounded-lg border border-white/15 px-3 py-2 text-zinc-300 disabled:opacity-50">Orders</button>
            <button type="button" onClick={() => navigate('inventory')} disabled={saving} className="rounded-lg border border-white/15 px-3 py-2 text-zinc-300 disabled:opacity-50">Inventory</button>
            <button type="button" onClick={() => navigate('create')} disabled={saving} className="rounded-lg border border-white/15 px-3 py-2 text-zinc-300 disabled:opacity-50">Create product</button>
            <button type="button" onClick={exit} disabled={saving} className="rounded-lg border border-white/15 px-3 py-2 text-zinc-300 disabled:opacity-50">Storefront</button>
            <button type="button" onClick={signOut} disabled={saving} className="inline-flex items-center gap-2 rounded-lg border border-white/15 px-3 py-2 text-zinc-300 disabled:opacity-50"><LogOut size={15} /> Sign out</button>
          </nav>
          <span className="max-w-[220px] truncate text-zinc-500">{adminEmail || 'Authorized administrator'}</span>
        </header>

        <div className="admin-desk">
          <header className="admin-title flex flex-wrap items-end justify-between gap-4">
            <div>
              {selectedType && <button type="button" disabled={saving} onClick={goToTypes} className="mb-3 inline-flex items-center gap-2 text-sm text-zinc-400 hover:text-white disabled:opacity-50"><ArrowLeft size={16} /> Inventory-Stocks</button>}
              <h1 className="font-display text-3xl font-bold tracking-tight text-white sm:text-4xl">{selectedType?.name || 'Inventory-Stocks'}</h1>
              <p className="mt-2 text-sm text-zinc-400">Independent physical T-shirt stock. Website product inventory is unchanged.</p>
            </div>
            {!selectedType && <Button type="button" onClick={() => { setAddingType(true); setMessage(null); }} disabled={addingType} className="gap-2"><Plus size={16} /> Add Option</Button>}
            {selectedType && <p className="text-sm text-zinc-400">Type total: <strong className="text-white">{draftTypeTotal === null ? '—' : draftTypeTotal}</strong></p>}
          </header>

          {message && <p role={message.kind === 'error' ? 'alert' : 'status'} className={`mb-4 rounded-lg border px-4 py-3 text-sm ${message.kind === 'error' ? 'border-red-400/30 bg-red-400/10 text-red-200' : 'border-emerald-400/30 bg-emerald-400/10 text-emerald-200'}`}>{message.text}</p>}

          {loading ? <div className="flex items-center gap-3 py-12 text-sm text-zinc-400" role="status"><LoaderCircle className="animate-spin" size={18} /> Loading Inventory-Stocks…</div>
            : selectedType ? (
              <section className="rounded-xl border border-white/10 bg-[var(--admin-panel)] p-4 sm:p-6">
                <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
                  <div><h2 className="text-lg font-semibold text-white">Color stock</h2><p className="mt-1 text-sm text-zinc-400">Edit quantities, then save all changes together.</p></div>
                  <Button type="button" variant="outline" className="gap-2 border-white/20 bg-transparent text-zinc-100 hover:bg-white/10 hover:text-white" onClick={addColor} disabled={saving}><Plus size={16} /> Add Color</Button>
                </div>
                {drafts.length === 0 ? <p className="mb-4 rounded-lg border border-dashed border-white/15 px-4 py-8 text-center text-sm text-zinc-400">No colors yet. Add a color to start tracking sizes.</p> : null}
                <div className="overflow-x-auto rounded-lg border border-white/10">
                  <table className="w-full min-w-[1050px] border-collapse text-left text-sm">
                    <thead className="bg-black/20 text-xs uppercase tracking-wider text-zinc-400"><tr><th scope="col" className="sticky left-0 z-[1] min-w-48 bg-[var(--admin-panel)] px-3 py-3">Color</th>{INVENTORY_STOCK_SIZES.map((size) => <th key={size} scope="col" className="w-24 px-2 py-3 text-center">{size}</th>)}<th scope="col" className="w-24 px-3 py-3 text-center">Total</th><th scope="col" className="w-16 px-3 py-3"><span className="sr-only">Actions</span></th></tr></thead>
                    <tbody className="divide-y divide-white/10">
                      {drafts.map((draft) => {
                        const original = draft.id ? colors.find((color) => color.id === draft.id) : undefined;
                        return <tr key={draft.key} className="hover:bg-white/[0.025]">
                          <th scope="row" className="sticky left-0 z-[1] bg-[var(--admin-panel)] p-2"><input aria-label="Color name" value={draft.name} maxLength={80} disabled={saving} onChange={(event) => updateDraft(draft.key, { name: event.target.value })} className="h-10 w-full min-w-36 rounded-md border border-white/15 bg-black/20 px-3 font-medium text-white outline-none focus:border-white/50 disabled:opacity-50" placeholder="Color name" /></th>
                          {INVENTORY_STOCK_SIZES.map((size) => <td key={size} className="p-2"><input aria-label={`${draft.name || 'New color'} ${size} quantity`} type="number" min="0" step="1" inputMode="numeric" value={draft.quantities[size]} disabled={saving} onChange={(event) => updateDraft(draft.key, { quantities: { ...draft.quantities, [size]: event.target.value } })} className="h-10 w-20 rounded-md border border-white/15 bg-black/20 px-2 text-center text-white outline-none focus:border-white/50 disabled:opacity-50" /></td>)}
                          <td className="bg-white/[0.035] px-3 text-center font-semibold text-white">{draftTotal(draft) ?? '—'}</td>
                          <td className="p-2 text-right">{original ? <button type="button" aria-label={`Delete ${original.name}`} disabled={saving} onClick={() => setDeleteTarget({ kind: 'color', item: original })} className="rounded-md p-2 text-zinc-400 hover:bg-red-400/10 hover:text-red-200 disabled:opacity-50"><Trash2 size={16} /></button> : <button type="button" aria-label="Cancel new color" disabled={saving} onClick={() => setDrafts((current) => current.filter((item) => item.key !== draft.key))} className="rounded-md p-2 text-zinc-400 hover:bg-white/10 hover:text-white disabled:opacity-50"><X size={16} /></button>}</td>
                        </tr>;
                      })}
                    </tbody>
                  </table>
                </div>
                <p className="mt-3 text-xs text-zinc-500">Color names must be unique. Totals are calculated from size quantities and are read-only.</p>
                {duplicateColorNames && <p role="alert" className="mt-2 text-sm text-red-200">Color names must be unique within this type.</p>}
                {invalidColorFields && <p role="alert" className="mt-2 text-sm text-red-200">Enter a name for every color and use non-negative whole numbers for all sizes.</p>}
                <div className="mt-5 flex flex-wrap items-center justify-between gap-3 border-t border-white/10 pt-4">
                  <p role="status" className={`text-sm ${hasUnsavedChanges ? 'text-amber-200' : 'text-zinc-500'}`}>{hasUnsavedChanges ? `${dirtyRows.length} unsaved color change${dirtyRows.length === 1 ? '' : 's'}` : 'All changes saved'}</p>
                  <div className="flex gap-2">
                    <Button type="button" variant="outline" onClick={() => setDrafts(colors.map(toDraft))} disabled={!hasUnsavedChanges || saving} className="border-white/20 bg-transparent text-zinc-100 hover:bg-white/10 hover:text-white">Discard Changes</Button>
                    <Button type="button" onClick={() => void saveColors()} disabled={!hasUnsavedChanges || invalidDrafts || saving} className="gap-2">{saving ? <LoaderCircle className="animate-spin" size={16} /> : <Save size={16} />}{saving ? 'Saving…' : 'Save Changes'}</Button>
                  </div>
                </div>
              </section>
            ) : (
              <section className="overflow-x-auto rounded-xl border border-white/10 bg-[var(--admin-panel)]">
                {addingType && <div className="flex flex-wrap items-center gap-2 border-b border-white/10 p-4"><input autoFocus aria-label="New T-shirt type" value={newTypeName} maxLength={80} disabled={saving} onChange={(event) => setNewTypeName(event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter') void addType(); if (event.key === 'Escape') { setAddingType(false); setNewTypeName(''); } }} placeholder="T-shirt type name" className="h-10 min-w-56 flex-1 rounded-lg border border-white/15 bg-black/20 px-3 text-white outline-none focus:border-white/50 disabled:opacity-50" /><Button type="button" onClick={() => void addType()} disabled={saving} className="gap-2">{saving ? <LoaderCircle className="animate-spin" size={15} /> : <Save size={15} />} Save</Button><Button type="button" variant="outline" onClick={() => { setAddingType(false); setNewTypeName(''); }} disabled={saving} className="gap-2 border-white/20 bg-transparent text-zinc-100 hover:bg-white/10 hover:text-white"><X size={15} /> Cancel</Button></div>}
                {types.length === 0 && !addingType ? <p className="px-4 py-12 text-center text-sm text-zinc-400">No T-shirt types yet. Add an option to begin.</p> : <table className="w-full min-w-[680px] border-collapse text-left text-sm">
                  <thead className="bg-black/20 text-xs uppercase tracking-wider text-zinc-400"><tr><th scope="col" className="w-12 px-3 py-3"><span className="sr-only">Reorder</span></th><th scope="col" className="px-3 py-3">T-shirt Type</th><th scope="col" className="w-40 px-3 py-3 text-right">Total Stock</th><th scope="col" className="w-64 px-3 py-3 text-right">Actions</th></tr></thead>
                  <tbody className="divide-y divide-white/10">{types.map((type) => <tr key={type.id} draggable={!type.deleting && !saving} onDragStart={(event) => { setDraggedId(type.id); event.dataTransfer.setData('text/plain', type.id); event.dataTransfer.effectAllowed = 'move'; }} onDragOver={(event) => { event.preventDefault(); event.dataTransfer.dropEffect = 'move'; }} onDrop={(event) => onDrop(event, type.id)} onDragEnd={() => setDraggedId(null)} className={draggedId === type.id ? 'opacity-40' : 'hover:bg-white/[0.025]'}>
                    <td className="px-3 py-3 text-zinc-500"><GripVertical size={16} aria-label="Drag to reorder" /></td>
                    <td className="px-3 py-3">{editingTypeId === type.id ? <form className="flex flex-wrap gap-2" onSubmit={(event) => { event.preventDefault(); void renameType(type); }}><input autoFocus aria-label="T-shirt type name" value={typeNameDraft} maxLength={80} disabled={saving} onChange={(event) => setTypeNameDraft(event.target.value)} className="h-9 min-w-40 rounded border border-white/15 bg-black/20 px-2 text-white disabled:opacity-50" /><Button type="submit" disabled={saving}>Save</Button><Button type="button" variant="outline" disabled={saving} onClick={() => setEditingTypeId(null)} className="border-white/20 bg-transparent text-zinc-100 hover:bg-white/10">Cancel</Button></form> : <button type="button" disabled={Boolean(type.deleting) || addingType} onClick={() => setSelectedId(type.id)} className="text-left font-medium text-white hover:underline disabled:text-zinc-500">{type.name}{type.deleting ? ' · deletion pending' : ''}</button>}</td>
                    <td className="px-3 py-3 text-right font-semibold text-white">{type.totalStock}</td>
                    <td className="px-3 py-3"><div className="flex justify-end gap-1"><button type="button" aria-label={`Move ${type.name} up`} disabled={saving || type.sortOrder === 0} onClick={() => { const previous = types[type.sortOrder - 1]; if (previous) void reorder(type.id, previous.id); }} className="rounded p-2 text-zinc-400 hover:bg-white/10 disabled:opacity-30"><ArrowUp size={15} /></button><button type="button" aria-label={`Move ${type.name} down`} disabled={saving || type.sortOrder >= types.length - 1} onClick={() => { const next = types[type.sortOrder + 1]; if (next) void reorder(type.id, next.id); }} className="rounded p-2 text-zinc-400 hover:bg-white/10 disabled:opacity-30"><ArrowDown size={15} /></button><button type="button" disabled={saving || Boolean(type.deleting)} onClick={() => { setEditingTypeId(type.id); setTypeNameDraft(type.name); }} className="rounded p-2 text-zinc-400 hover:bg-white/10 hover:text-white">Rename</button><button type="button" disabled={saving} onClick={() => setDeleteTarget({ kind: 'type', item: type })} className="rounded p-2 text-zinc-400 hover:bg-red-400/10 hover:text-red-200"><Trash2 size={16} /></button></div></td>
                  </tr>)}</tbody>
                </table>}
              </section>
            )}
          </div>
      </section>

      <Dialog open={Boolean(deleteTarget)} onOpenChange={(open) => { if (!open && !saving) setDeleteTarget(null); }}>
        <DialogContent className="border-white/15 bg-[var(--admin-panel)] text-white">
          <DialogHeader><DialogTitle>{deleteTarget?.kind === 'type' ? 'Delete T-shirt type?' : 'Delete color?'}</DialogTitle><DialogDescription className="text-zinc-300">
            {deleteTarget?.kind === 'type'
              ? <>{deleteTarget.item.name} currently has {deleteTarget.item.totalStock} total units. Deleting it permanently deletes the type, all associated colors, and all eight size quantities.</>
              : <>Deleting {deleteTarget?.item.name} permanently removes its eight size quantities from this type.</>}
          </DialogDescription></DialogHeader>
          <div className="mt-5 flex justify-end gap-2"><Button type="button" variant="outline" disabled={saving} onClick={() => setDeleteTarget(null)} className="border-white/20 bg-transparent text-white hover:bg-white/10">Cancel</Button><Button type="button" disabled={saving} onClick={() => void confirmDelete()} className="gap-2 bg-red-600 text-white hover:bg-red-700">{saving && <LoaderCircle className="animate-spin" size={15} />}Delete permanently</Button></div>
        </DialogContent>
      </Dialog>
    </main>
  );
}
