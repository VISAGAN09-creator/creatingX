import { getCookie } from '../utils/cookies';
import { getApp, getApps, initializeApp } from 'firebase/app';
import { getAnalytics, isSupported } from 'firebase/analytics';
import { getAuth } from 'firebase/auth';
import { getFirestore } from 'firebase/firestore';
import { getStorage } from 'firebase/storage';

const firebaseConfig = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY,
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN,
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID,
  storageBucket: import.meta.env.VITE_FIREBASE_STORAGE_BUCKET,
  messagingSenderId: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID,
  appId: import.meta.env.VITE_FIREBASE_APP_ID,
  measurementId: import.meta.env.VITE_FIREBASE_MEASUREMENT_ID,
};

// Keep Firebase initialization idempotent across development hot reloads and
// multiple module consumers. React StrictMode reruns effects, but it should
// never create a second app, Firestore client, Auth client, or Storage client.
export const firebaseApp = getApps().length > 0 ? getApp() : initializeApp(firebaseConfig);
export const db = getFirestore(firebaseApp);
export const auth = getAuth(firebaseApp);
export const storage = getStorage(firebaseApp);

if (typeof window !== 'undefined') {
  let started = false;
  const enableAnalytics = async () => {
    if (started || getCookie('cookie_consent') !== 'accepted') return;
    started = true;
    try {
      if (await isSupported() && getCookie('cookie_consent') === 'accepted') getAnalytics(firebaseApp);
    } catch { started = false; }
  };
  window.addEventListener('cookieConsentChanged', enableAnalytics);
  void enableAnalytics();
}
