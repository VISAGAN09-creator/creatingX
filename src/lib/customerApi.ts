import { auth } from './firebase';
import { signOut } from 'firebase/auth';
import { paymentApiPath } from './paymentApi';

export type CustomerProfile = {
  uid: string; displayName: string; email: string; photoURL: string;
  phoneNumber: string; createdAt: string; emailVerified: boolean;
};

export class CustomerApiError extends Error {
  constructor(message: string, readonly code?: string) { super(message); }
}

export async function customerHeaders(): Promise<Record<string, string>> {
  await auth.authStateReady();
  return auth.currentUser ? { Authorization: `Bearer ${await auth.currentUser.getIdToken()}` } : {};
}

export async function customerApi<T>(path: string, options: RequestInit = {}, authenticated = true): Promise<T> {
  const headers = authenticated ? await customerHeaders() : {};
  if (authenticated && !headers.Authorization) throw new Error('Please sign in to continue.');
  const response = await fetch(paymentApiPath(`/customer${path}`), {
    ...options, headers: { 'Content-Type': 'application/json', ...headers }, cache: 'no-store',
  });
  const body = await response.json().catch(() => null);
  if (!response.ok) {
    if (response.status === 401 && /^#(account|orders|checkout)(\?|$)/.test(window.location.hash)) {
      const destination = window.location.hash;
      await signOut(auth);
      window.location.hash = `login?next=${encodeURIComponent(destination)}`;
    }
    throw new CustomerApiError(body?.message || 'Unable to contact the account service. Please try again.', body?.code);
  }
  return body as T;
}
