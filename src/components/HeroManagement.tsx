import { getDownloadURL, ref, uploadBytesResumable } from 'firebase/storage';
import { Eye, ImagePlus, LoaderCircle, LogOut, Save, ShieldCheck, Upload, Video, RotateCcw } from 'lucide-react';
import { useEffect, useRef, useState, type RefObject } from 'react';
import { fetchHeroContent, saveHeroContent, type HeroAsset, type HeroContent } from '../lib/adminApi';
import { auth, firebaseApp, storage } from '../lib/firebase';
import { invalidateWebsiteAssets } from '../lib/websiteAssets';
import { Button } from './ui/button';
import { Hero } from './Hero';

const defaults: HeroContent = { heroLabel: 'NEW COLLECTION 2026', heroHeadline: 'COMING IN HOT 🌶', heroDescription: 'Custom print t-shirts crafted for the bold & designs that redefine STREETWEAR.', heroCtaText: 'EXPLORE LATEST DROP', heroCtaUrl: '#latest-drop', heroVideo: null, heroPoster: null };
const maxVideoBytes = 50 * 1024 * 1024;
const maxPosterBytes = 10 * 1024 * 1024;
type PendingUpload = { file: File; preview: string; progress: number };

function extension(file: File, fallback: string) {
  const value = file.name.split('.').pop()?.toLowerCase();
  return value && /^[a-z0-9]+$/.test(value) ? value : fallback;
}

export function HeroManagement({ adminEmail, onSignOut, onExit, onOpenOrders, onOpenInventory, onOpenCreate }: { adminEmail: string | null; onSignOut: () => Promise<void>; onExit: () => void; onOpenOrders: () => void; onOpenInventory: () => void; onOpenCreate: () => void }) {
  const [content, setContent] = useState(defaults);
  const [savedContent, setSavedContent] = useState(defaults);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [videoUpload, setVideoUpload] = useState<PendingUpload | null>(null);
  const [posterUpload, setPosterUpload] = useState<PendingUpload | null>(null);
  const videoInput = useRef<HTMLInputElement>(null);
  const posterInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const controller = new AbortController();
    fetchHeroContent(controller.signal).then(async loaded => {
      const resolveAsset = async (asset: HeroAsset | null) => asset?.downloadUrl ? asset : asset?.storagePath ? { ...asset, downloadUrl: await getDownloadURL(ref(storage, asset.storagePath)) } : null;
      const hydrated = { ...loaded, heroVideo: await resolveAsset(loaded.heroVideo), heroPoster: await resolveAsset(loaded.heroPoster) };
      setContent(hydrated); setSavedContent(hydrated);
    }).catch((loadError: unknown) => { if (!controller.signal.aborted) setError(loadError instanceof Error ? loadError.message : 'Unable to load hero content.'); }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, []);

  useEffect(() => () => { if (videoUpload) URL.revokeObjectURL(videoUpload.preview); }, [videoUpload]);
  useEffect(() => () => { if (posterUpload) URL.revokeObjectURL(posterUpload.preview); }, [posterUpload]);

  const update = (field: keyof HeroContent, value: string) => setContent(current => ({ ...current, [field]: value }));
  const selectVideo = (file: File | undefined) => {
    if (!file) return;
    if (file.type !== 'video/mp4' || file.size > maxVideoBytes) { setError('Choose an MP4 video no larger than 50 MB.'); return; }
    if (videoUpload) URL.revokeObjectURL(videoUpload.preview);
    setVideoUpload({ file, preview: URL.createObjectURL(file), progress: 0 }); setError(null); setNotice(null);
  };
  const selectPoster = (file: File | undefined) => {
    if (!file) return;
    if (!/^image\/(jpeg|png|webp)$/.test(file.type) || file.size > maxPosterBytes) { setError('Choose a JPG, PNG, or WEBP poster no larger than 10 MB.'); return; }
    if (posterUpload) URL.revokeObjectURL(posterUpload.preview);
    setPosterUpload({ file, preview: URL.createObjectURL(file), progress: 0 }); setError(null); setNotice(null);
  };

  const upload = (pending: PendingUpload, kind: 'video' | 'poster') => new Promise<HeroAsset>((resolve, reject) => {
    const path = `website/hero-${kind}-${Date.now()}-${crypto.randomUUID()}.${extension(pending.file, kind === 'video' ? 'mp4' : 'jpg')}`;
    const contentType = kind === 'video' ? 'video/mp4' : pending.file.type;
    const user = auth.currentUser;
    if (!user || !pending.file.size || pending.file.size > (kind === 'video' ? maxVideoBytes : maxPosterBytes)) {
      reject(new Error('Upload diagnostics: Firebase Authentication is unavailable or file size is invalid.'));
      return;
    }
    void user.getIdTokenResult(true).then(token => {
      const hasAdminClaim = token.claims.admin === true;
      console.info('[Hero upload]', { authenticated: true, adminClaim: hasAdminClaim, projectId: firebaseApp.options.projectId, bucket: storage.app.options.storageBucket, path, contentType, size: pending.file.size });
      if (!hasAdminClaim) throw new Error('Your refreshed Firebase ID token does not contain the admin claim. Sign out and back in after an administrator adds the claim.');
      const task = uploadBytesResumable(ref(storage, path), pending.file, { contentType });
    task.on('state_changed', snapshot => {
      const progress = Math.round(snapshot.bytesTransferred / snapshot.totalBytes * 100);
      if (kind === 'video') setVideoUpload(current => current ? { ...current, progress } : current);
      else setPosterUpload(current => current ? { ...current, progress } : current);
    }, uploadError => {
      console.error('[Hero upload failed]', { code: uploadError.code, message: uploadError.message, path, contentType, size: pending.file.size, authenticated: Boolean(auth.currentUser) });
      reject(uploadError);
    }, async () => resolve({ storagePath: path, downloadUrl: await getDownloadURL(task.snapshot.ref) }));
    }).catch(reject);
  });

  const save = async () => {
    setSaving(true); setError(null); setNotice(null);
    try {
      const next = { ...content };
      if (videoUpload) next.heroVideo = await upload(videoUpload, 'video');
      if (posterUpload) next.heroPoster = await upload(posterUpload, 'poster');
      const saved = await saveHeroContent(next);
      setContent(saved); setSavedContent(saved);
      invalidateWebsiteAssets();
      window.dispatchEvent(new Event('websiteAssetsUpdated'));
      setVideoUpload(null); setPosterUpload(null); setNotice('Hero content and media saved.');
    } catch (saveError) { setError(saveError instanceof Error ? saveError.message : 'Unable to upload or save hero media. The active assets were preserved.'); }
    finally { setSaving(false); }
  };

  const discard = () => { setContent(savedContent); setVideoUpload(null); setPosterUpload(null); setError(null); setNotice(null); };

  const mediaCard = (kind: 'video' | 'poster', active: HeroAsset | null, pending: PendingUpload | null, input: RefObject<HTMLInputElement>) => <section className="rounded-xl border border-white/10 bg-[var(--admin-panel)] p-5 sm:p-6"><div className="flex items-center justify-between gap-3"><div><h2 className="font-display text-xl font-bold text-white">{kind === 'video' ? 'Background video' : 'Poster image'}</h2><p className="mt-1 text-xs text-zinc-500">{kind === 'video' ? 'MP4, maximum 50 MB.' : 'JPG, PNG, or WEBP, maximum 10 MB.'}</p></div>{kind === 'video' ? <Video size={20} className="text-zinc-400" /> : <ImagePlus size={20} className="text-zinc-400" />}</div><div className="mt-5 overflow-hidden rounded-lg border border-white/10 bg-black">{pending ? kind === 'video' ? <video src={pending.preview} controls className="aspect-video w-full object-contain" /> : <img src={pending.preview} alt="Selected hero poster preview" className="aspect-video w-full object-contain" /> : active ? kind === 'video' ? <video src={active.downloadUrl} controls className="aspect-video w-full object-contain" /> : <img src={active.downloadUrl} alt="Current hero poster" className="aspect-video w-full object-contain" /> : <div className="grid aspect-video place-items-center text-sm text-zinc-500">No active asset</div>}</div>{pending && <p className="mt-3 text-xs text-zinc-400">Selected file · {pending.progress}% uploaded</p>}<Button type="button" variant="outline" onClick={() => input.current?.click()} disabled={saving} className="mt-4 border-white/20 bg-transparent text-white hover:bg-white/10 hover:text-white"><Upload className="mr-2" size={15} />{active ? 'Replace' : 'Upload'} {kind === 'video' ? 'video' : 'poster'}</Button><input ref={input} type="file" hidden accept={kind === 'video' ? 'video/mp4' : 'image/jpeg,image/png,image/webp'} onChange={event => { if (kind === 'video') selectVideo(event.target.files?.[0]); else selectPoster(event.target.files?.[0]); event.currentTarget.value = ''; }} /></section>;

  const previewVideo = videoUpload?.preview ?? content.heroVideo?.downloadUrl ?? null;
  const previewPoster = posterUpload?.preview ?? content.heroPoster?.downloadUrl ?? null;
  const dirty = JSON.stringify(content) !== JSON.stringify(savedContent) || Boolean(videoUpload || posterUpload);
  return <main className="admin-workspace relative z-[1] min-h-screen bg-[var(--admin-ground)] px-4 py-5 text-zinc-100 sm:px-7 sm:py-8 lg:px-10"><section className="mx-auto w-full max-w-6xl"><header className="admin-topbar"><div className="mb-3 flex items-center gap-2 text-xs font-semibold uppercase tracking-[0.16em] text-zinc-500"><ShieldCheck size={15} aria-hidden="true" /> VARATAAA administration</div><nav aria-label="Administration"><button type="button" onClick={onOpenOrders} className="rounded-lg border border-white/15 px-3 py-2 text-zinc-300">Orders</button><button type="button" onClick={onOpenInventory} className="rounded-lg border border-white/15 px-3 py-2 text-zinc-300">Inventory</button><button type="button" onClick={onOpenCreate} className="rounded-lg border border-white/15 px-3 py-2 text-zinc-300">Create product</button><button type="button" onClick={onExit} className="rounded-lg border border-white/15 px-3 py-2 text-zinc-300">Storefront</button><button type="button" onClick={() => void onSignOut()} className="inline-flex items-center gap-2 rounded-lg border border-white/15 px-3 py-2 text-zinc-300"><LogOut size={15} />Sign out</button></nav><span className="max-w-[220px] truncate py-2 text-zinc-500">{adminEmail || 'Authorized administrator'}</span></header><div className="admin-desk"><header className="admin-title"><div><h1 className="font-display text-3xl font-bold tracking-tight text-white sm:text-4xl">Hero Section</h1><p className="mt-2 text-sm text-zinc-400">Edit the homepage hero copy, background video, and poster.</p></div><div className="admin-page-actions"><Button type="button" variant="outline" onClick={() => window.open(content.heroCtaUrl, '_blank', 'noopener,noreferrer')} disabled={loading || !content.heroCtaUrl} className="border-white/20 bg-transparent text-zinc-100 hover:bg-white/10 hover:text-white"><Eye className="mr-2" size={15} />Preview</Button><Button type="button" variant="outline" onClick={discard} disabled={saving || !dirty} className="border-white/20 bg-transparent text-zinc-100 hover:bg-white/10 hover:text-white"><RotateCcw className="mr-2" size={15} />Discard Changes</Button><Button type="button" onClick={() => void save()} disabled={loading || saving || !dirty} className="bg-white text-black hover:bg-zinc-200">{saving ? <LoaderCircle className="mr-2 animate-spin" size={15} /> : <Save className="mr-2" size={15} />}{saving ? 'Saving…' : 'Save Changes'}</Button></div></header>{error && <p role="alert" className="mb-4 rounded-lg border border-red-400/30 bg-red-400/10 px-4 py-3 text-sm text-red-100">{error}</p>}{notice && <p role="status" className="mb-4 rounded-lg border border-emerald-400/30 bg-emerald-400/10 px-4 py-3 text-sm text-emerald-100">{notice}</p>}{loading ? <div className="rounded-xl border border-white/10 bg-[var(--admin-panel)] px-5 py-14 text-center text-zinc-400"><LoaderCircle className="mx-auto mb-3 animate-spin" size={20} />Loading hero content…</div> : <div className="grid gap-6 xl:grid-cols-2"><section className="space-y-5 rounded-xl border border-white/10 bg-[var(--admin-panel)] p-5 sm:p-6">{([['heroLabel', 'Top label'], ['heroHeadline', 'Main headline'], ['heroDescription', 'Supporting description'], ['heroCtaText', 'CTA button text'], ['heroCtaUrl', 'CTA destination URL']] as const).map(([field, label]) => <label key={field} className="grid gap-2 text-sm font-medium text-zinc-300">{label}{field === 'heroDescription' ? <textarea value={content[field]} onChange={event => update(field, event.target.value)} rows={4} maxLength={500} className="resize-y rounded-lg border border-white/15 bg-[var(--admin-ground)] px-3 py-3 text-white outline-none focus:border-white/50" /> : <input value={content[field]} onChange={event => update(field, event.target.value)} maxLength={field === 'heroCtaUrl' ? 500 : 160} className="h-11 rounded-lg border border-white/15 bg-[var(--admin-ground)] px-3 text-white outline-none focus:border-white/50" />}</label>)}{mediaCard('video', content.heroVideo, videoUpload, videoInput)}{mediaCard('poster', content.heroPoster, posterUpload, posterInput)}</section><div className="min-w-0 overflow-hidden rounded-xl border border-white/10 bg-black"><Hero previewContent={content} previewVideo={previewVideo} previewPoster={previewPoster} /></div></div>}</div></section></main>;
}
