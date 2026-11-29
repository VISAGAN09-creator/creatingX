import { onIdTokenChanged, signOut, type User } from 'firebase/auth';
import { useEffect, useState } from 'react';
import { auth } from '../lib/firebase';
import { customerApi, type CustomerProfile } from '../lib/customerApi';

export function useCustomerAuth() {
  const [user, setUser] = useState<User | null>(null);
  const [profile, setProfile] = useState<CustomerProfile | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let version = 0;
    const unsubscribe = onIdTokenChanged(auth, async (nextUser) => {
      const request = ++version;
      setUser(nextUser);
      setProfile(null);
      setError('');
      setLoading(true);
      try {
        if (nextUser) {
          const result = await customerApi<{ profile: CustomerProfile }>('/profile');
          if (request === version) setProfile(result.profile);
        }
      } catch (cause) {
        if (request === version) setError(cause instanceof Error ? cause.message : 'Unable to load your profile.');
      } finally { if (request === version) setLoading(false); }
    });
    return () => { version++; unsubscribe(); };
  }, [retry]);
  return { user, profile, loading, error, retry: () => setRetry((n) => n + 1), logout: () => signOut(auth) };
}
export type CustomerSession = ReturnType<typeof useCustomerAuth>;
