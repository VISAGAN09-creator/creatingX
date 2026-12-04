import { useEffect, useRef, useState, type FormEvent } from 'react';
import { FirebaseError } from 'firebase/app';
import { browserLocalPersistence, GoogleAuthProvider, linkWithCredential, setPersistence, signInWithCustomToken, signInWithPopup, type OAuthCredential } from 'firebase/auth';
import { auth } from '../lib/firebase';
import { CustomerApiError, customerApi, type CustomerProfile } from '../lib/customerApi';
import type { CustomerSession } from '../hooks/useCustomerAuth';
import type { AdminOrder } from '../lib/adminApi';
import { formatPrice } from '../utils/format';
import { SmartImage } from './SmartImage';
import { MinimalAuthPage } from './ui/minimal-auth-page';
import { brand } from '../brand';
import '../styles/customer-account.css';

function destination() {
  const next = new URLSearchParams(window.location.hash.split('?')[1]).get('next');
  return next && /^#(account|orders(?:\?id=[A-Za-z0-9_-]+)?|checkout|products|hero)$/.test(next) ? next : '#account';
}
function message(error: unknown) {
  if (error instanceof CustomerApiError) {
    if (error.code === 'otp_expired') return 'This code has expired. Request a new code.';
    if (error.code === 'otp_missing') return 'No active code was found. Request a new code.';
    if (error.code === 'otp_incorrect') return 'That code is incorrect. Try again or request a new code.';
  }
  return error instanceof Error ? error.message : 'Please try again.';
}
const date = (value: string | null) => value ? new Date(value).toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' }) : 'Date unavailable';
const status = (value: string | null | undefined) => (value || 'Unavailable').replace(/_/g, ' ');
const OTP_PENDING_KEY = 'customer_otp_pending';
function pendingOtp() {
  try {
    const value = JSON.parse(sessionStorage.getItem(OTP_PENDING_KEY) || 'null');
    return typeof value?.email === 'string' && typeof value?.sentAt === 'number' && value.sentAt + 5 * 60 * 1000 > Date.now() ? value : null;
  } catch { return null; }
}

export function CustomerAccount({ session, page }: { session: CustomerSession; page: 'login' | 'account' | 'orders' }) {
  useEffect(() => {
    if (!session.loading && !session.user && page !== 'login') {
      window.location.hash = `login?next=${encodeURIComponent(window.location.hash)}`;
    }
  }, [session.loading, session.user, page]);
  if (page === 'login') return <Login session={session} />;
  if (session.loading) return <section className="customer-account" aria-busy="true"><p role="status">Loading your account…</p></section>;
  if (!session.user) return <section className="customer-account"><p role="status">Taking you to sign in…</p></section>;
  return <section className="customer-account">
    <nav className="account-nav" aria-label="Your account"><a href="#account" aria-current={page === 'account' ? 'page' : undefined}>Profile</a><a href="#orders" aria-current={page === 'orders' ? 'page' : undefined}>My Orders</a><Logout session={session} /></nav>
    {page === 'orders' ? <Orders key={session.user.uid} /> : session.error ? <><p role="alert">{session.error}</p><button onClick={session.retry}>Try again</button></> : session.profile ? <Profile session={session} profile={session.profile} /> : <p role="status">Loading profile…</p>}
  </section>;
}

function Logout({ session }: { session: CustomerSession }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  return <><button className="account-quiet" disabled={busy} onClick={async () => { setBusy(true); try { await session.logout(); window.location.hash = 'login'; } catch { setError('Could not log out. Try again.'); } finally { setBusy(false); } }}>{busy ? 'Logging out…' : 'Log out'}</button>{error && <p role="alert">{error}</p>}</>;
}

function Login({ session }: { session: CustomerSession }) {
  const storedOtp = useRef(pendingOtp()).current;
  const [email, setEmail] = useState(storedOtp?.email || '');
  const [code, setCode] = useState('');
  const [sent, setSent] = useState(Boolean(storedOtp));
  const [showMethods, setShowMethods] = useState(!storedOtp);
  const [until, setUntil] = useState(storedOtp?.sentAt + 60000 || 0);
  const [now, setNow] = useState(Date.now());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const pending = useRef<{ email: string; credential: OAuthCredential } | null>(null);
  const next = useRef(destination());
  useEffect(() => { const timer = window.setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(timer); }, []);
  useEffect(() => { if (session.user && !busy && !pending.current) window.location.hash = next.current; }, [session.user, busy]);
  const cooldown = Math.max(0, Math.ceil((until - now) / 1000));
  async function send() {
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) { setError('Enter a valid email address.'); return; }
    setBusy(true); setError('');
    try {
      await customerApi('/send-code', { method: 'POST', body: JSON.stringify({ email }) }, false);
      const sentAt = Date.now();
      sessionStorage.setItem(OTP_PENDING_KEY, JSON.stringify({ email: email.trim().toLowerCase(), sentAt }));
      setSent(true); setCode(''); setUntil(sentAt + 60000);
    } catch (cause) { setError(message(cause)); } finally { setBusy(false); }
  }
  async function verify(event: FormEvent) {
    event.preventDefault(); setBusy(true); setError('');
    try {
      const result = await customerApi<{ token: string }>('/verify-code', { method: 'POST', body: JSON.stringify({ email, code }) }, false);
      await setPersistence(auth, browserLocalPersistence);
      const signed = await signInWithCustomToken(auth, result.token);
      if (pending.current) {
        if (pending.current.email !== signed.user.email?.toLowerCase()) throw new Error('Verify the same email used by Google to link this account.');
        await linkWithCredential(signed.user, pending.current.credential);
        pending.current = null;
      }
      sessionStorage.removeItem(OTP_PENDING_KEY);
      window.location.hash = next.current;
    } catch (cause) { setError(cause instanceof FirebaseError ? 'Could not finish signing in. Please request a new code and try again.' : message(cause)); } finally { setBusy(false); }
  }
  async function google() {
    setBusy(true); setError('');
    try {
      await setPersistence(auth, browserLocalPersistence);
      await signInWithPopup(auth, new GoogleAuthProvider());
      sessionStorage.removeItem(OTP_PENDING_KEY);
      pending.current = null;
      window.location.hash = next.current;
    } catch (cause) {
      if (cause instanceof FirebaseError && cause.code === 'auth/account-exists-with-different-credential') {
        const credential = GoogleAuthProvider.credentialFromError(cause);
        const address = String(cause.customData?.email || '').toLowerCase();
        if (credential && address) { pending.current = { email: address, credential }; setEmail(address); setSent(false); setShowMethods(false); sessionStorage.removeItem(OTP_PENDING_KEY); }
        setError('Verify this email with a code to securely connect Google to your account.');
      } else if (cause instanceof FirebaseError && ['auth/popup-closed-by-user', 'auth/cancelled-popup-request'].includes(cause.code)) {
        setError('Google sign in was cancelled. You can try again.');
      } else { setError('Google sign in could not finish. Allow popups or use an email code.'); }
    } finally { setBusy(false); }
  }
  if (showMethods) return <MinimalAuthPage busy={busy} error={error} onGoogle={() => void google()} onEmail={() => { setError(''); setShowMethods(false); }} />;
  return <section className="customer-account account-login"><h1>Your {brand.name} account</h1><p>Sign in to view your purchases and delivery updates.</p>
    <form onSubmit={sent ? verify : (event) => { event.preventDefault(); void send(); }} aria-busy={busy}>
      <label htmlFor="customer-email">Email address</label><input id="customer-email" type="email" autoComplete="email" required maxLength={254} value={email} disabled={busy || sent || Boolean(pending.current)} onChange={(event) => setEmail(event.target.value)} />
      {sent && <><p role="status">Code sent. Check your inbox and spam folder.</p><label htmlFor="customer-code">Six-digit code</label><input id="customer-code" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} required value={code} onChange={(event) => setCode(event.target.value.replace(/\D/g, ''))} autoFocus /></>}
      <button disabled={busy}>{busy ? 'Please wait…' : sent ? 'Verify OTP' : 'Verify Email'}</button>
      {sent && <div className="account-actions"><button type="button" className="account-quiet" disabled={busy || cooldown > 0} onClick={() => void send()}>{cooldown ? `Resend in ${cooldown}s` : 'Resend OTP'}</button><button type="button" className="account-quiet" disabled={busy} onClick={() => { setSent(false); setCode(''); pending.current = null; sessionStorage.removeItem(OTP_PENDING_KEY); }}>Change email</button></div>}
    </form>
    <p className="account-separator">Or</p><button className="account-quiet" disabled={busy} onClick={() => void google()}>Continue with Google</button>
    {error && <p role="alert">{error}</p>}
    {next.current === '#checkout' && <a href="#checkout">Cancel and return to checkout</a>}
  </section>;
}

function Profile({ session, profile }: { session: CustomerSession; profile: CustomerProfile }) {
  const [name, setName] = useState(profile.displayName);
  const [phone, setPhone] = useState(profile.phoneNumber);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState('');
  return <><h1>Your profile</h1>{profile.photoURL && <img className="account-avatar" src={profile.photoURL} alt="Your profile" referrerPolicy="no-referrer" />}<p>{profile.email}</p><p>Member since {date(profile.createdAt)}</p>
    <form aria-busy={busy} onSubmit={async (event) => { event.preventDefault(); setBusy(true); setFeedback(''); try {
      const result = await customerApi<{ profile: CustomerProfile }>('/profile', { method: 'PATCH', body: JSON.stringify({ displayName: name, phoneNumber: phone }) });
      if (auth.currentUser?.uid === profile.uid && result.profile.uid === profile.uid) {
        session.retry(); setFeedback('Profile saved.');
      }
    } catch (cause) { setFeedback(message(cause)); } finally { setBusy(false); } }}>
      <label htmlFor="profile-name">Name</label><input id="profile-name" autoComplete="name" maxLength={100} value={name} onChange={(event) => setName(event.target.value)} />
      <label htmlFor="profile-phone">Phone number</label><input id="profile-phone" type="tel" autoComplete="tel" maxLength={25} value={phone} onChange={(event) => setPhone(event.target.value)} />
      <button disabled={busy}>{busy ? 'Saving…' : 'Save profile'}</button><p role="status">{feedback}</p>
    </form></>;
}

function Orders() {
  const [orders, setOrders] = useState<AdminOrder[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [id, setId] = useState(() => new URLSearchParams(window.location.hash.split('?')[1]).get('id'));
  useEffect(() => { const changed = () => setId(new URLSearchParams(window.location.hash.split('?')[1]).get('id')); window.addEventListener('hashchange', changed); return () => window.removeEventListener('hashchange', changed); }, []);
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true); setOrders([]); setError('');
    let running = false;
    const refresh = async () => {
      if (running || controller.signal.aborted) return;
      running = true;
      try {
        const result = await customerApi<{ orders?: AdminOrder[]; order?: AdminOrder }>(id ? `/orders/${encodeURIComponent(id)}` : '/orders', { signal: controller.signal });
        if (!controller.signal.aborted) { setOrders(result.order ? [result.order] : result.orders || []); setError(''); }
      } catch (cause) { if (!controller.signal.aborted) setError(message(cause)); }
      finally { running = false; if (!controller.signal.aborted) setLoading(false); }
    };
    void refresh();
    const timer = window.setInterval(() => { if (document.visibilityState === 'visible') void refresh(); }, 30000);
    const focus = () => void refresh(); window.addEventListener('focus', focus);
    return () => { controller.abort(); window.clearInterval(timer); window.removeEventListener('focus', focus); };
  }, [id, attempt]);
  return <><h1>{id ? 'Order details' : 'My Orders'}</h1>{id && <a href="#orders">Back to My Orders</a>}
    {loading ? <p role="status">Loading your purchases…</p> : error ? <><p role="alert">{error}</p><button onClick={() => setAttempt((n) => n + 1)}>Try again</button></> : orders.length === 0 ? <><p>Your purchases will appear here after payment is confirmed.</p><a href="#products">Browse products</a><p>Older guest purchases require support to verify ownership.</p></> : orders.map((order) => <article className="account-order" key={order.orderId}>
      <div className="account-order-heading"><h2>Order {order.orderId}</h2><p>{date(order.createdAt)}</p></div>
      <p>Order: paid. Payment: {status(order.paymentStatus)}. Delivery: {status(order.fulfillmentStatus)}.</p>
      <ul className="account-items">{order.items.map((item, index) => <li key={`${item.id}-${index}`}>
        {item.image && <SmartImage src={item.image} alt={item.name || 'Purchased product'} className="account-product-image" />}<div><h3>{item.name || 'Purchased product'}</h3><p>{item.couple ? `Men’s size ${item.mensSize || 'Not recorded'}, women’s size ${item.womensSize || 'Not recorded'}` : `Size ${item.size || 'Not recorded'}`}{item.color ? `, ${item.color}` : ''}</p><p>Quantity {item.quantity} at {formatPrice(item.price || 0)} each</p></div>
      </li>)}</ul>
      <p className="account-total">Total {formatPrice(order.pricing.total || 0)}</p>
      {id ? <><h3>Delivery address</h3><address>{order.customer.name || [order.customer.firstName, order.customer.lastName].filter(Boolean).join(' ')}<br />{[order.shipping.doorNo, order.shipping.addressLine1 || order.shipping.address, order.shipping.addressLine2 || order.shipping.apartment, order.shipping.city, order.shipping.state, order.shipping.pinCode, order.shipping.country].filter(Boolean).join(', ')}</address><p>{order.customer.email}<br />{order.customer.phone}</p><p>Products {formatPrice(order.pricing.subtotal || 0)}, shipping {formatPrice(order.pricing.shipping || 0)}, tax {formatPrice(order.pricing.tax || 0)}</p><p>Payment reference: {order.payment.transactionId || 'Not recorded'}</p><p>Gateway order: {order.payment.razorpayOrderId || order.payment.cashfreeOrderId || 'Not recorded'}</p></> : <a href={`#orders?id=${encodeURIComponent(order.orderId)}`}>View Details</a>}
    </article>)}</>;
}
