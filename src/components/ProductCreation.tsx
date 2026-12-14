import { ArrowDown, ArrowUp, ImagePlus, LoaderCircle, LogOut, RefreshCw, ShieldCheck, Trash2, Upload } from 'lucide-react';
import { ChangeEvent, DragEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { getDownloadURL, ref, uploadBytesResumable } from 'firebase/storage';
import { createProduct, createProductCollection, fetchProductCollections, INVENTORY_SIZES, type InventorySize } from '../lib/adminApi';
import { storage } from '../lib/firebase';
import { isHeicOrHeifFile, prepareProductImageFile, prepareProductImages, PRODUCT_IMAGE_ACCEPT } from '../utils/productImageUpload';
import { Button } from './ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from './ui/dialog';

type PendingImage = { id: string; file: File; preview: string; convertedFromHeic?: boolean; originalName?: string };
type SizeDraft = Partial<Record<InventorySize, string>>;

function safeSegment(value: string) {
  return value.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 70);
}

function productIdentifier(name: string) {
  const suffix = typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID().slice(0, 8) : Math.random().toString(36).slice(2, 10);
  return `${safeSegment(name) || 'product'}-${suffix}`;
}

function numericInput(value: string) {
  return value.replace(/\D/g, '').replace(/^0+(?=\d)/, '');
}

function validSizes(draft: SizeDraft) {
  const result: Partial<Record<InventorySize, number>> = {};
  for (const size of INVENTORY_SIZES) {
    const value = draft[size];
    if (value === undefined) continue;
    if (!/^(0|[1-9]\d*)$/.test(value)) return null;
    result[size] = Number(value);
  }
  return Object.keys(result).length ? result : null;
}

function fileExtension(file: File) {
  const matched = /\.([a-z0-9]+)$/i.exec(file.name);
  if (matched) return matched[1].toLowerCase();
  if (file.type === 'image/png') return 'png';
  if (file.type === 'image/webp') return 'webp';
  if (file.type === 'image/gif') return 'gif';
  if (file.type === 'image/avif') return 'avif';
  return 'jpg';
}

function SizeConfiguration({ title, value, onChange, disabled }: { title: string; value: SizeDraft; onChange: (next: SizeDraft) => void; disabled: boolean }) {
  return (
    <fieldset className="rounded-xl border border-white/10 bg-black/15 p-4">
      <legend className="px-1 text-sm font-semibold text-zinc-100">{title}</legend>
      <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-4">
        {INVENTORY_SIZES.map((size) => {
          const configured = value[size] !== undefined;
          return (
            <label key={size} className="rounded-lg border border-white/10 bg-[var(--admin-ground)] p-2 text-xs text-zinc-300">
              <span className="flex items-center gap-2 font-semibold"><input type="checkbox" checked={configured} disabled={disabled} onChange={(event) => { const next = { ...value }; if (event.target.checked) next[size] = '0'; else delete next[size]; onChange(next); }} />{size}</span>
              {configured && <input aria-label={`${title} ${size} stock`} value={value[size] ?? ''} disabled={disabled} inputMode="numeric" onChange={(event) => onChange({ ...value, [size]: numericInput(event.target.value) })} className="mt-2 h-9 w-full rounded border border-white/15 bg-[var(--admin-field)] px-2 text-center text-sm text-white outline-none focus:border-white/50" placeholder="Stock" />}
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}

export function ProductCreation({ adminEmail, onSignOut, onExit, onOpenInventory, onOpenOrders, onOpenStocks }: {
  adminEmail: string | null;
  onSignOut: () => Promise<void>;
  onExit: () => void;
  onOpenInventory: () => void;
  onOpenOrders: () => void;
  onOpenStocks: () => void;
}) {
  const [name, setName] = useState('');
  const [price, setPrice] = useState('');
  const [documentId, setDocumentId] = useState('');
  const [collectionName, setCollectionName] = useState('');
  const [collections, setCollections] = useState<string[]>([]);
  const [collectionDialogOpen, setCollectionDialogOpen] = useState(false);
  const [newCollectionName, setNewCollectionName] = useState('');
  const [creatingCollection, setCreatingCollection] = useState(false);
  const [collectionError, setCollectionError] = useState<string | null>(null);
  const [latest, setLatest] = useState(false);
  const [hero, setHero] = useState(false);
  const [couple, setCouple] = useState(false);
  const [sizes, setSizes] = useState<SizeDraft>({});
  const [mensSizes, setMensSizes] = useState<SizeDraft>({});
  const [womensSizes, setWomensSizes] = useState<SizeDraft>({});
  const [images, setImages] = useState<PendingImage[]>([]);
  const [uploadedUrls, setUploadedUrls] = useState<Record<string, string>>({});
  const [uploadProgress, setUploadProgress] = useState<Record<string, number>>({});
  const [processingImages, setProcessingImages] = useState(false);
  const [processingMessage, setProcessingMessage] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const replaceInputRef = useRef<HTMLInputElement>(null);
  const replaceTargetIdRef = useRef<string | null>(null);
  const previewUrlsRef = useRef<Set<string>>(new Set());
  const mountedRef = useRef(true);

  const createPreview = useCallback((file: File) => {
    const url = URL.createObjectURL(file);
    previewUrlsRef.current.add(url);
    return url;
  }, []);

  const revokePreview = useCallback((url: string) => {
    if (previewUrlsRef.current.has(url)) {
      previewUrlsRef.current.delete(url);
    }
    URL.revokeObjectURL(url);
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    const activePreviews = previewUrlsRef.current;
    return () => {
      mountedRef.current = false;
      activePreviews.forEach((url) => URL.revokeObjectURL(url));
      activePreviews.clear();
    };
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    fetchProductCollections(controller.signal).then(setCollections).catch((loadError: unknown) => {
      if (!controller.signal.aborted) setError(loadError instanceof Error ? loadError.message : 'Unable to load product collections.');
    });
    return () => controller.abort();
  }, []);

  const folder = useMemo(() => `products/${safeSegment(name) || 'product'}-${documentId || 'created-on-save'}`, [documentId, name]);
  const selectFiles = async (fileList: FileList | File[]) => {
    if (saving || processingImages) return;
    const files = Array.from(fileList);
    if (!files.length) return;
    setError(null);
    setProcessingImages(true);
    setProcessingMessage(
      files.some(isHeicOrHeifFile)
        ? 'Converting HEIC/HEIF image(s) for preview and upload…'
        : 'Validating selected image(s)…',
    );
    try {
      const { accepted, errors } = await prepareProductImages(files);
      if (!mountedRef.current) return;
      if (accepted.length) {
        setImages((current) => [
          ...current,
          ...accepted.map(({ file, convertedFromHeic, originalName }) => ({
            id: `${file.name}-${file.lastModified}-${Math.random().toString(36).slice(2)}`,
            file,
            preview: createPreview(file),
            convertedFromHeic,
            originalName,
          })),
        ]);
      }
      if (errors.length) {
        setError(errors.join(' '));
      }
    } finally {
      if (mountedRef.current) {
        setProcessingImages(false);
        setProcessingMessage(null);
      }
    }
  };
  const onFileChange = (event: ChangeEvent<HTMLInputElement>) => {
    const selected = event.target.files ? Array.from(event.target.files) : [];
    event.target.value = '';
    if (selected.length) void selectFiles(selected);
  };
  const onDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    if (saving || processingImages) return;
    const dropped = Array.from(event.dataTransfer.files);
    if (dropped.length) void selectFiles(dropped);
  };
  const startReplaceImage = (id: string) => {
    if (saving || processingImages) return;
    replaceTargetIdRef.current = id;
    replaceInputRef.current?.click();
  };
  const onReplaceFileChange = async (event: ChangeEvent<HTMLInputElement>) => {
    const replacement = event.target.files?.[0];
    const targetId = replaceTargetIdRef.current;
    event.target.value = '';
    replaceTargetIdRef.current = null;
    if (!replacement || !targetId || saving || processingImages) return;

    setError(null);
    setProcessingImages(true);
    setProcessingMessage(
      isHeicOrHeifFile(replacement)
        ? 'Converting replacement HEIC/HEIF image for preview and upload…'
        : 'Validating replacement image…',
    );
    try {
      const prepared = await prepareProductImageFile(replacement);
      if (!mountedRef.current) return;
      const nextPreview = createPreview(prepared.file);
      let replaced = false;
      setImages((current) =>
        current.map((entry) => {
          if (entry.id !== targetId) return entry;
          replaced = true;
          revokePreview(entry.preview);
          return {
            ...entry,
            file: prepared.file,
            preview: nextPreview,
            convertedFromHeic: prepared.convertedFromHeic,
            originalName: prepared.originalName,
          };
        }),
      );
      if (!replaced) {
        revokePreview(nextPreview);
        return;
      }
      setUploadedUrls((urls) => {
        const copy = { ...urls };
        delete copy[targetId];
        return copy;
      });
      setUploadProgress((progress) => {
        const copy = { ...progress };
        delete copy[targetId];
        return copy;
      });
    } catch (replaceError) {
      if (mountedRef.current) {
        setError(replaceError instanceof Error ? replaceError.message : 'Unable to replace image.');
      }
    } finally {
      if (mountedRef.current) {
        setProcessingImages(false);
        setProcessingMessage(null);
      }
    }
  };
  const removeImage = (id: string) => setImages((current) => {
    const image = current.find((entry) => entry.id === id);
    if (image) revokePreview(image.preview);
    const next = current.filter((entry) => entry.id !== id);
    setUploadedUrls((urls) => { const copy = { ...urls }; delete copy[id]; return copy; });
    setUploadProgress((progress) => { const copy = { ...progress }; delete copy[id]; return copy; });
    return next;
  });
  const moveImage = (index: number, direction: -1 | 1) => setImages((current) => { const target = index + direction; if (target < 0 || target >= current.length) return current; const next = [...current]; [next[index], next[target]] = [next[target], next[index]]; return next; });
  const reset = () => { images.forEach((image) => revokePreview(image.preview)); setName(''); setPrice(''); setDocumentId(''); setCollectionName(''); setLatest(false); setHero(false); setCouple(false); setSizes({}); setMensSizes({}); setWomensSizes({}); setImages([]); setUploadedUrls({}); setUploadProgress({}); setError(null); };

  const addCollection = async () => {
    if (creatingCollection) return;
    const normalized = newCollectionName.trim().replace(/\s+/g, ' ');
    if (!normalized) { setCollectionError('Enter a collection name.'); return; }
    const existing = collections.find((item) => item.toLocaleLowerCase() === normalized.toLocaleLowerCase());
    if (existing) { setCollectionName(existing); setCollectionError(null); setCollectionDialogOpen(false); setNotice(`${existing} already exists and is now selected.`); return; }
    setCreatingCollection(true); setCollectionError(null);
    try {
      const result = await createProductCollection(normalized);
      setCollectionName(result.collectionName);
      setCollections((current) => [...new Set([...current, result.collectionName])]);
      try { setCollections(await fetchProductCollections()); }
      catch (refreshError) { setError(refreshError instanceof Error ? `Collection saved, but the list could not refresh: ${refreshError.message}` : 'Collection saved, but the list could not refresh.'); }
      setCollectionDialogOpen(false); setNewCollectionName('');
      setNotice(result.created ? `${result.collectionName} was created and selected.` : `${result.collectionName} already exists and is now selected.`);
    } catch (createError) { setCollectionError(createError instanceof Error ? createError.message : 'Unable to create collection.'); }
    finally { setCreatingCollection(false); }
  };

  const submit = async () => {
    if (saving || processingImages) return;
    const parsedPrice = Number(price);
    const standard = validSizes(sizes);
    const mens = validSizes(mensSizes);
    const womens = validSizes(womensSizes);
    if (!name.trim() || !Number.isFinite(parsedPrice) || parsedPrice <= 0 || !collections.includes(collectionName) || !images.length || (couple ? (!mens || !womens) : !standard)) {
      setError(couple ? "Enter name, price, one collection, images, and at least one men's and women's stock size." : 'Enter name, price, one collection, images, and at least one stock size.');
      return;
    }
    const id = documentId || productIdentifier(name);
    if (!documentId) setDocumentId(id);
    setSaving(true); setError(null); setNotice(null);
    try {
      const nextUrls = { ...uploadedUrls };
      for (let index = 0; index < images.length; index += 1) {
        const image = images[index];
        if (nextUrls[image.id]) continue;
        const storagePath = `products/${safeSegment(name) || 'product'}-${id}/${String(index + 1).padStart(2, '0')}-${safeSegment(image.file.name.replace(/\.[^.]+$/, '')) || 'image'}.${fileExtension(image.file)}`;
        const task = uploadBytesResumable(ref(storage, storagePath), image.file, { contentType: image.file.type });
        nextUrls[image.id] = await new Promise<string>((resolve, reject) => task.on('state_changed', (snapshot) => setUploadProgress((current) => ({ ...current, [image.id]: Math.round((snapshot.bytesTransferred / snapshot.totalBytes) * 100) })), reject, async () => resolve(await getDownloadURL(task.snapshot.ref))));
        setUploadedUrls({ ...nextUrls });
      }
      const productId = await createProduct({ name: name.trim().replace(/\s+/g, ' '), price: parsedPrice, collectionName, documentId: id, latest, hero, couple, imageUrls: images.map((image) => nextUrls[image.id]), ...(couple ? { mensSizes: mens!, womensSizes: womens! } : { sizes: standard! }) });
      setNotice(`${productId} was created. Add another product when ready.`);
      reset();
    } catch (submitError) {
      setError(submitError instanceof Error ? submitError.message : 'Unable to upload images and save the product. Uploaded images remain available for retry.');
    } finally { setSaving(false); }
  };

  return <main className="admin-workspace relative z-[1] min-h-screen bg-[var(--admin-ground)] px-4 py-5 text-zinc-100 sm:px-7 sm:py-8 lg:px-10"><section className="mx-auto w-full max-w-6xl"><header className="admin-topbar">
          <div className="mb-3 flex items-center gap-2 text-xs font-semibold uppercase tracking-[0.16em] text-zinc-500"><ShieldCheck size={15} /> VARATAAA administration</div>
          <nav aria-label="Administration"><button type="button" onClick={onOpenInventory} className="rounded-lg border border-white/15 px-3 py-2 text-zinc-300">Inventory</button><button type="button" onClick={onOpenStocks} className="rounded-lg border border-white/15 px-3 py-2 text-zinc-300">Inventory-Stocks</button><button type="button" onClick={onOpenOrders} className="rounded-lg border border-white/15 px-3 py-2 text-zinc-300">Orders</button><button type="button" onClick={onExit} className="rounded-lg border border-white/15 px-3 py-2 text-zinc-300">Storefront</button><button type="button" onClick={() => void onSignOut()} className="inline-flex items-center gap-2 rounded-lg border border-white/15 px-3 py-2 text-zinc-300"><LogOut size={15} />Sign out</button></nav>
          <span className="max-w-[220px] truncate py-2 text-zinc-500">{adminEmail || 'Authorized administrator'}</span>
        </header>
        <div className="admin-desk">
        <header className="admin-title"><h1 className="font-display text-3xl font-bold tracking-tight text-white sm:text-4xl">Product Creation Center</h1><p className="mt-2 text-sm text-zinc-400">Upload images, set product details, and create inventory-ready catalog products.</p></header>
    <div className="grid gap-6 lg:grid-cols-[1fr_1.15fr]"><section className="space-y-5 rounded-xl border border-white/10 bg-[var(--admin-panel)] p-5 sm:p-6"><div className="grid gap-4 sm:grid-cols-2"><label className="grid gap-2 text-sm font-medium text-zinc-300">Product name<input value={name} disabled={saving} onChange={(event) => setName(event.target.value)} className="h-11 rounded-lg border border-white/15 bg-[var(--admin-ground)] px-3 text-white outline-none focus:border-white/50" /></label><label className="grid gap-2 text-sm font-medium text-zinc-300">Price (INR)<input value={price} disabled={saving} inputMode="decimal" onChange={(event) => setPrice(event.target.value.replace(/[^\d.]/g, ''))} className="h-11 rounded-lg border border-white/15 bg-[var(--admin-ground)] px-3 text-white outline-none focus:border-white/50" /></label></div><p className="text-xs text-zinc-500">Folder: <code>{folder}/</code></p><fieldset><div className="flex items-center justify-between gap-3"><span className="text-sm font-medium text-zinc-300">Collection</span><button type="button" disabled={saving} onClick={() => { setCollectionError(null); setCollectionDialogOpen(true); }} className="rounded-lg border border-white/20 px-3 py-1.5 text-sm text-zinc-100 hover:bg-white/10 disabled:opacity-50">Add Collection</button></div><p className="mb-3 mt-1 text-xs text-zinc-500">Products belong to one Firestore collection; select exactly one to preserve storefront filtering.</p><div className="flex flex-wrap gap-2">{collections.map((collection) => <label key={collection} className={`inline-flex items-center gap-2 rounded-lg border px-3 py-2 text-sm ${collectionName === collection ? 'border-white bg-white text-black' : 'border-white/15 text-zinc-300'}`}><input type="checkbox" checked={collectionName === collection} disabled={saving} onChange={() => setCollectionName((current) => current === collection ? '' : collection)} />{collection}</label>)}</div></fieldset><div className="grid grid-cols-3 gap-3">{([{ label: 'Latest', value: latest, set: setLatest }, { label: 'Hero', value: hero, set: setHero }, { label: 'Couple T-shirt', value: couple, set: setCouple }] as const).map((flag) => <label key={flag.label} className="grid gap-1 text-xs font-medium text-zinc-400">{flag.label}<select value={flag.value ? 'yes' : 'no'} disabled={saving} onChange={(event) => flag.set(event.target.value === 'yes')} className="h-10 rounded-lg border border-white/15 bg-[var(--admin-ground)] px-2 text-sm text-white"><option value="no">No</option><option value="yes">Yes</option></select></label>)}</div>{couple ? <div className="grid gap-4"><SizeConfiguration title="Men's T-shirt Sizes" value={mensSizes} onChange={setMensSizes} disabled={saving} /><SizeConfiguration title="Women's T-shirt Sizes" value={womensSizes} onChange={setWomensSizes} disabled={saving} /></div> : <SizeConfiguration title="Size Configuration" value={sizes} onChange={setSizes} disabled={saving} />}</section>
    <section className="rounded-xl border border-white/10 bg-[var(--admin-panel)] p-5 sm:p-6"><div onDragOver={(event) => event.preventDefault()} onDrop={onDrop} className="grid min-h-40 place-items-center rounded-xl border border-dashed border-white/25 bg-black/20 p-6 text-center"><ImagePlus size={28} className="text-zinc-400" /><p className="mt-3 text-sm font-medium">Drag images here</p><p className="mt-1 text-xs text-zinc-500">JPG, PNG, WEBP, HEIC, HEIF and other image formats up to 10 MB.</p><Button type="button" variant="outline" className="mt-4 border-white/20 bg-transparent text-white hover:bg-white/10 hover:text-white" onClick={() => inputRef.current?.click()} disabled={saving || processingImages}>Choose images</Button><input ref={inputRef} type="file" accept={PRODUCT_IMAGE_ACCEPT} multiple hidden onChange={onFileChange} /><input ref={replaceInputRef} type="file" accept={PRODUCT_IMAGE_ACCEPT} hidden onChange={(event) => void onReplaceFileChange(event)} /></div>{processingImages && <p role="status" className="mt-4 flex items-center gap-2 rounded-lg border border-white/15 bg-black/25 px-4 py-3 text-sm text-zinc-200"><LoaderCircle className="animate-spin" size={16} />{processingMessage || 'Processing images…'}</p>}<div className="mt-5 space-y-3">{images.map((image, index) => <article key={image.id} className="flex gap-3 rounded-lg border border-white/10 bg-black/15 p-3"><img src={image.preview} alt="Selected product preview" className="h-20 w-16 rounded object-cover" /><div className="min-w-0 flex-1"><p className="truncate text-sm font-medium">{image.file.name}</p><p className="mt-1 text-xs text-zinc-500">{Math.round(image.file.size / 1024)} KB {image.convertedFromHeic && '· Converted from HEIC/HEIF to JPEG'} {uploadProgress[image.id] !== undefined && `· ${uploadProgress[image.id]}%`}</p>{uploadedUrls[image.id] && <p className="mt-1 text-xs text-emerald-300">Uploaded; retained for retry.</p>}</div><div className="flex flex-col gap-1"><button type="button" disabled={saving || processingImages || index === 0} onClick={() => moveImage(index, -1)} aria-label="Move image earlier" className="p-1 text-zinc-300 disabled:opacity-30"><ArrowUp size={16} /></button><button type="button" disabled={saving || processingImages || index === images.length - 1} onClick={() => moveImage(index, 1)} aria-label="Move image later" className="p-1 text-zinc-300 disabled:opacity-30"><ArrowDown size={16} /></button><button type="button" disabled={saving || processingImages} onClick={() => startReplaceImage(image.id)} aria-label="Replace image" title="Replace image" className="p-1 text-zinc-300 disabled:opacity-30"><RefreshCw size={15} /></button><button type="button" disabled={saving || processingImages} onClick={() => removeImage(image.id)} aria-label="Remove image" className="p-1 text-red-300 disabled:opacity-30"><Trash2 size={16} /></button></div></article>)}</div><div aria-live="polite" className="mt-5 space-y-3">{error && <p role="alert" className="rounded-lg border border-red-400/30 bg-red-400/10 px-4 py-3 text-sm text-red-100">{error}</p>}{notice && <p className="rounded-lg border border-emerald-400/30 bg-emerald-400/10 px-4 py-3 text-sm text-emerald-100">{notice}</p>}</div><Button type="button" onClick={() => void submit()} disabled={saving || processingImages} className="mt-5 w-full bg-white text-black hover:bg-zinc-200">{saving ? <LoaderCircle className="mr-2 animate-spin" size={17} /> : <Upload className="mr-2" size={17} />}{saving ? 'Uploading images and saving…' : 'Upload Images & Save Product'}</Button></section></div>
    <Dialog open={collectionDialogOpen} onOpenChange={(open) => { if (!creatingCollection) setCollectionDialogOpen(open); }}>
      <DialogContent className="admin-sheet border-white/15 bg-[var(--admin-panel)] text-white">
        <DialogHeader><DialogTitle>Add Collection</DialogTitle><DialogDescription className="text-zinc-400">Create a collection for this product.</DialogDescription></DialogHeader>
        <form onSubmit={(event) => { event.preventDefault(); void addCollection(); }} className="grid gap-4">
          <label className="grid gap-2 text-sm">Collection name<input autoFocus value={newCollectionName} onChange={(event) => setNewCollectionName(event.target.value)} disabled={creatingCollection} maxLength={200} className="h-11 rounded-lg border border-white/20 bg-[var(--admin-ground)] px-3 text-white" /></label>
          {collectionError && <p role="alert" className="text-sm text-red-300">{collectionError}</p>}
          <div className="flex justify-end gap-2"><Button type="button" variant="outline" disabled={creatingCollection} onClick={() => setCollectionDialogOpen(false)}>Cancel</Button><Button type="submit" disabled={creatingCollection}>{creatingCollection ? 'Creating?' : 'Create'}</Button></div>
        </form>
      </DialogContent>
    </Dialog>
  </div></section></main>;
}
