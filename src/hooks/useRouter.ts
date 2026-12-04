import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { CUSTOMIZER_ENABLED, TOTD_ENABLED } from '../config/features';
import type { Product } from '../types';
import { shouldScheduleHomeSectionScroll } from '../utils/homeSections';
import { scrollToHash } from '../utils/scroll';
import { mainWebsitePath, mainWebsiteSectionPath } from '../utils/sitePaths';

// ============================================================================
// Page types supported by the application router.
// ============================================================================
export type AppPage = 'home' | 'products' | 'productDetail' | 'checkout' | 'totd' | 'customize' | 'paymentReturn' | 'admin' | 'login' | 'account' | 'orders' | 'terms-and-conditions' | 'privacy-policy' | 'refund-policy' | 'shipping-policy';

/** Pages the user can "return to" after viewing a product detail page. */
type ReturnablePage = 'home' | 'products' | 'totd' | 'customize';

type RouterHistoryMetadata = {
  route: AppPage;
  origin?: { href: string; page: AppPage };
  scrollY: number;
};

type BrowserHistoryState = Record<string, unknown> & {
  varataaaRouter?: RouterHistoryMetadata;
};

function currentHref() {
  return `${window.location.pathname}${window.location.search}${window.location.hash}`;
}

function historyState(value: unknown = window.history.state): BrowserHistoryState {
  return value && typeof value === 'object' ? value as BrowserHistoryState : {};
}

function routerMetadata(value: unknown = window.history.state) {
  return historyState(value).varataaaRouter;
}

function isAdminPath() {
  const pathname = window.location.pathname.replace(/\/+$/, '');
  const basePath = mainWebsitePath === '/' ? '' : mainWebsitePath;
  return pathname === '/admin' || pathname === `${basePath}/admin`;
}

function policyPageFromPath(): Extract<AppPage, 'terms-and-conditions' | 'privacy-policy' | 'refund-policy' | 'shipping-policy'> | null {
  const pathname = window.location.pathname.replace(/\/+$/, '') || '/';
  const basePath = mainWebsitePath === '/' ? '' : mainWebsitePath;
  const base = basePath && pathname.startsWith(`${basePath}/`) ? basePath : '';
  const slug = pathname.slice(base.length + 1);
  return ['terms-and-conditions', 'privacy-policy', 'refund-policy', 'shipping-policy'].includes(slug)
    ? slug as Extract<AppPage, 'terms-and-conditions' | 'privacy-policy' | 'refund-policy' | 'shipping-policy'>
    : null;
}

function isDisabledTotdRoute(hash: string) {
  return !TOTD_ENABLED && (hash === '#totd' || hash.toLowerCase().startsWith('#product-totd-'));
}

function isDisabledCustomizerRoute(hash: string) {
  return !CUSTOMIZER_ENABLED && hash === '#customize';
}

/**
 * Parse the current `window.location.hash` into the matching AppPage.
 */
function pageFromHash(): AppPage {
  const hash = window.location.hash;
  const policyPage = policyPageFromPath();
  if (policyPage) return policyPage;
  if (isAdminPath()) return 'admin';
  const accountPage = hash.split('?')[0].slice(1);
  if (accountPage === 'login' || accountPage === 'account' || accountPage === 'orders') return accountPage;
  if (isDisabledTotdRoute(hash)) return 'home';
  if (hash === '#checkout') return 'checkout';
  if (hash === '#admin') return 'admin';
  if (hash.startsWith('#payment-return')) return 'paymentReturn';
  if (hash.startsWith('#product-')) return productIdFromHash() ? 'productDetail' : 'products';
  if (hash === '#totd') return 'totd';
  if (hash === '#products') return 'products';
  if (hash === '#customize' && CUSTOMIZER_ENABLED) return 'customize';
  return 'home';
}

/**
 * Extract the order_id from the payment return hash.
 * Hash format: #payment-return?order_id=xxx
 */
function orderIdFromPaymentReturnHash(): string | null {
  const hash = window.location.hash;
  if (!hash.startsWith('#payment-return')) return null;
  const queryPart = hash.split('?')[1];
  if (!queryPart) return null;
  const params = new URLSearchParams(queryPart);
  return params.get('order_id') || null;
}

/**
 * Parse the selected product ID from the hash, if present.
 */
function productIdFromHash(): string | null {
  const hash = window.location.hash;
  if (!hash.startsWith('#product-') || isDisabledTotdRoute(hash)) return null;
  try { return decodeURIComponent(hash.slice('#product-'.length)); } catch { return null; }
}

function returnablePage(value: AppPage | undefined): ReturnablePage | null {
  return value === 'home' || value === 'products' || value === 'totd' || value === 'customize'
    ? value
    : null;
}

// ============================================================================
// useRouter — hash-based routing, page state, and navigation
// ============================================================================
//
// Encapsulates:
//  • activePage state + automatic hash synchronisation
//  • selectedProductId + selectedCatalogFilter
//  • productReturnPage tracking (for "back" from product detail)
//  • All navigation callbacks (openProductPage, openCheckoutPage, etc.)
//  • hashchange / popstate listeners (fully self-contained lifecycle)
//
// Consumers get a stable API surface and never need to touch
// window.location or history.pushState directly.
// ============================================================================

export type UseRouterReturn = {
  activePage: AppPage;
  selectedProductId: string | null;
  selectedCatalogFilter: string | null;
  productReturnPage: ReturnablePage;
  paymentReturnOrderId: string | null;
  openProductPage: (filter?: string) => void;
  openCheckoutPage: () => void;
  openCustomizePage: () => void;
  openProductDetail: (product: Product) => void;
  navigateToHomeSection: (href: string) => void;
  closeProductDetail: () => void;
  exitAdmin: () => void;
};

export function useRouter(): UseRouterReturn {
  const [activePage, setActivePage] = useState<AppPage>(pageFromHash);
  const [selectedProductId, setSelectedProductId] = useState<string | null>(productIdFromHash);
  const [selectedCatalogFilter, setSelectedCatalogFilter] = useState<string | null>(null);
  const [productReturnPage, setProductReturnPage] = useState<ReturnablePage>('home');
  const [paymentReturnOrderId, setPaymentReturnOrderId] = useState<string | null>(orderIdFromPaymentReturnHash);
  const [scrollToRestore, setScrollToRestore] = useState<number | null>(null);
  const activePageRef = useRef(activePage);
  const sectionScrollFrameRef = useRef<number | null>(null);

  activePageRef.current = activePage;

  const scheduleHomeSectionScroll = useCallback((hash: string, restoringHistory = false) => {
    if (sectionScrollFrameRef.current !== null) {
      window.cancelAnimationFrame(sectionScrollFrameRef.current);
      sectionScrollFrameRef.current = null;
    }
    if (!shouldScheduleHomeSectionScroll(hash, restoringHistory)) return;

    sectionScrollFrameRef.current = window.requestAnimationFrame(() => {
      sectionScrollFrameRef.current = null;
      // A later navigation may have changed the fragment before React
      // committed this frame. Never scroll an outdated destination.
      if (window.location.hash !== hash) return;
      scrollToHash(hash);
    });
  }, []);

  // ---- Hash ↔ state sync (fully self-contained) ----------------------------

  useEffect(() => {
    if (!routerMetadata()) {
      window.history.replaceState(
        { ...historyState(), varataaaRouter: { route: pageFromHash(), scrollY: window.scrollY } },
        '',
        currentHref(),
      );
    }

    const previousScrollRestoration = window.history.scrollRestoration;
    window.history.scrollRestoration = 'manual';

    const syncPageFromHash = (stateValue?: unknown, restoreScroll = false) => {
      if (sectionScrollFrameRef.current !== null) {
        window.cancelAnimationFrame(sectionScrollFrameRef.current);
        sectionScrollFrameRef.current = null;
      }
      const hash = window.location.hash;
      const metadata = routerMetadata(stateValue);

      const policyPage = policyPageFromPath();
      if (policyPage) {
        setSelectedProductId(null);
        setSelectedCatalogFilter(null);
        setActivePage(policyPage);
        if (restoreScroll) setScrollToRestore(metadata?.scrollY ?? 0);
        return;
      }

      if (isAdminPath()) {
        setSelectedProductId(null);
        setSelectedCatalogFilter(null);
        setActivePage('admin');
        return;
      }

      if (isDisabledTotdRoute(hash) || isDisabledCustomizerRoute(hash)) {
        setSelectedProductId(null);
        setSelectedCatalogFilter(null);
        setActivePage('home');
        window.history.replaceState({ ...historyState(), varataaaRouter: { route: 'home', scrollY: 0 } }, '', '#hero');
        scheduleHomeSectionScroll('#hero');
        return;
      }

      const accountPage = hash.split('?')[0].slice(1);
      if (accountPage === 'login' || accountPage === 'account' || accountPage === 'orders') {
        setSelectedProductId(null);
        setSelectedCatalogFilter(null);
        setActivePage(accountPage);
      } else if (hash === '#checkout') {
        setSelectedProductId(null);
        setSelectedCatalogFilter(null);
        setActivePage('checkout');
      } else if (hash === '#admin') {
        setSelectedProductId(null);
        setSelectedCatalogFilter(null);
        setActivePage('admin');
      } else if (hash.startsWith('#payment-return')) {
        setSelectedProductId(null);
        setSelectedCatalogFilter(null);
        setPaymentReturnOrderId(orderIdFromPaymentReturnHash());
        setActivePage('paymentReturn');
      } else if (hash.startsWith('#product-')) {
        const id = productIdFromHash();
        setSelectedProductId(id);
        const originPage = returnablePage(metadata?.origin?.page);
        if (originPage) setProductReturnPage(originPage);
        setActivePage(id ? 'productDetail' : 'products');
      } else if (hash === '#totd') {
        setSelectedProductId(null);
        setSelectedCatalogFilter(null);
        setActivePage('totd');
      } else if (hash === '#customize') {
        if (CUSTOMIZER_ENABLED) {
          setSelectedProductId(null);
          setSelectedCatalogFilter(null);
          setActivePage('customize');
        }
      } else {
        setSelectedProductId(null);
        if (hash !== '#products') setSelectedCatalogFilter(null);
        setActivePage(hash === '#products' ? 'products' : 'home');
      }

      if (restoreScroll) setScrollToRestore(metadata?.scrollY ?? 0);
      else scheduleHomeSectionScroll(hash);
    };

    const onPopState = (event: PopStateEvent) => syncPageFromHash(event.state, true);
    const onHashChange = () => syncPageFromHash();
    const onPageHide = () => {
      const existing = routerMetadata();
      window.history.replaceState(
        { ...historyState(), varataaaRouter: { route: activePageRef.current, origin: existing?.origin, scrollY: window.scrollY } },
        '',
        currentHref(),
      );
    };

    syncPageFromHash();
    window.addEventListener('hashchange', onHashChange);
    window.addEventListener('popstate', onPopState);
    window.addEventListener('pagehide', onPageHide);

    return () => {
      window.history.scrollRestoration = previousScrollRestoration;
      window.removeEventListener('hashchange', onHashChange);
      window.removeEventListener('popstate', onPopState);
      window.removeEventListener('pagehide', onPageHide);
      if (sectionScrollFrameRef.current !== null) window.cancelAnimationFrame(sectionScrollFrameRef.current);
    };
  }, []);

  useLayoutEffect(() => {
    if (scrollToRestore === null) return;
    window.scrollTo({ top: scrollToRestore, behavior: 'instant' });
    setScrollToRestore(null);
  }, [activePage, scrollToRestore]);

  // ---- Navigation callbacks ------------------------------------------------

  const openProductPage = useCallback((filter?: string) => {
    setActivePage('products');
    setSelectedProductId(null);
    setSelectedCatalogFilter(filter ?? null);
    window.history.pushState(null, '', '#products');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }, []);

  const openCustomizePage = useCallback(() => {
    if (!CUSTOMIZER_ENABLED) {
      setActivePage('home');
      setSelectedProductId(null);
      setSelectedCatalogFilter(null);
      window.history.replaceState(
        { ...historyState(), varataaaRouter: { route: 'home', scrollY: 0 } },
        '',
        mainWebsiteSectionPath('#hero'),
      );
      scheduleHomeSectionScroll('#hero');
      return;
    }
    setActivePage('customize');
    setSelectedProductId(null);
    setSelectedCatalogFilter(null);
    window.history.pushState(null, '', '#customize');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }, [scheduleHomeSectionScroll]);

  const openCheckoutPage = useCallback(() => {
    setActivePage('checkout');
    setSelectedProductId(null);
    window.history.pushState(null, '', '#checkout');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }, []);

  const openProductDetail = useCallback((product: Product) => {
    const currentPage = activePageRef.current;
    const priorMetadata = routerMetadata();
    const originPage = returnablePage(currentPage);

    window.history.replaceState(
      {
        ...historyState(),
        varataaaRouter: {
          route: currentPage,
          origin: priorMetadata?.origin,
          scrollY: window.scrollY,
        },
      },
      '',
      currentHref(),
    );
    window.history.pushState(
      {
        ...historyState(),
        varataaaRouter: {
          route: 'productDetail',
          origin: { href: currentHref(), page: currentPage },
          scrollY: 0,
        },
      },
      '',
      `#product-${encodeURIComponent(product.id)}`,
    );
    if (originPage) setProductReturnPage(originPage);
    setActivePage('productDetail');
    setSelectedProductId(product.id);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }, []);

  const navigateToHomeSection = useCallback((href: string) => {
    if (href === '#totd') {
      if (!TOTD_ENABLED) {
        setActivePage('home');
        setSelectedProductId(null);
        setSelectedCatalogFilter(null);
        window.history.pushState(null, '', '#hero');
        scheduleHomeSectionScroll('#hero');
        return;
      }
      setActivePage('totd');
      setSelectedProductId(null);
      setSelectedCatalogFilter(null);
      window.history.pushState(null, '', '#totd');
      window.scrollTo({ top: 0, behavior: 'smooth' });
      return;
    }
    if (href === '#customize') {
      openCustomizePage();
      return;
    }
    setActivePage('home');
    setSelectedProductId(null);
    setSelectedCatalogFilter(null);
    window.history.pushState(null, '', href);
    scheduleHomeSectionScroll(href);
  }, [openCustomizePage, scheduleHomeSectionScroll]);

  const closeProductDetail = useCallback(() => {
    if (routerMetadata()?.origin) {
      window.history.back();
      return;
    }
    if (productReturnPage === 'products') {
      window.history.replaceState(
        { ...historyState(), varataaaRouter: { route: 'products', scrollY: 0 } },
        '',
        '#products',
      );
      setActivePage('products');
      setSelectedProductId(null);
      window.scrollTo({ top: 0, behavior: 'instant' });
      return;
    }
    if (productReturnPage === 'totd') {
      if (!TOTD_ENABLED) {
        navigateToHomeSection('#hero');
        return;
      }
      setActivePage('totd');
      window.history.replaceState(null, '', '#totd');
      window.scrollTo({ top: 0, behavior: 'smooth' });
      return;
    }
    if (productReturnPage === 'customize') {
      openCustomizePage();
      return;
    }
    navigateToHomeSection('#hero');
  }, [navigateToHomeSection, openCustomizePage, productReturnPage]);

  const exitAdmin = useCallback(() => {
    setActivePage('home');
    setSelectedProductId(null);
    setSelectedCatalogFilter(null);
    window.history.pushState(null, '', mainWebsiteSectionPath('#hero'));
    scheduleHomeSectionScroll('#hero');
  }, [scheduleHomeSectionScroll]);

  return {
    activePage,
    selectedProductId,
    selectedCatalogFilter,
    productReturnPage,
    paymentReturnOrderId,
    openProductPage,
    openCheckoutPage,
    openCustomizePage,
    openProductDetail,
    navigateToHomeSection,
    closeProductDetail,
    exitAdmin,
  };
}
