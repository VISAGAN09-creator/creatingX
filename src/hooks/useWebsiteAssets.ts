import { useEffect, useState } from 'react';
import {
  loadWebsiteAssets,
  type WebsiteAssetLoadResult,
} from '../lib/websiteAssets';

const initialState: WebsiteAssetLoadResult = {
  assets: {},
  hero: {},
  error: null,
  missing: [],
};

export function useWebsiteAssets() {
  const [state, setState] = useState<WebsiteAssetLoadResult>(initialState);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let active = true;

    const load = () => {
      setLoading(true);
      void loadWebsiteAssets().then((result) => {
        if (!active) return;
        setState(result);
        setLoading(false);
      });
    };

    load();
    window.addEventListener('online', load);
    window.addEventListener('websiteAssetsUpdated', load);

    return () => {
      active = false;
      window.removeEventListener('online', load);
      window.removeEventListener('websiteAssetsUpdated', load);
    };
  }, []);

  return { ...state, loading };
}
