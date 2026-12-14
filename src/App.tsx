import { useMemo, useState } from 'react';
import { CUSTOMIZER_ENABLED, TOTD_ENABLED } from './config/features';
import { About } from './components/About';
import { AdminPortal } from './components/AdminPortal';
import { CartDrawer } from './components/CartDrawer';
import { CheckoutPage } from './components/CheckoutPage';
import { CookieConsent } from './components/CookieConsent';
import { Collections } from './components/Collection';
import { Customize } from './components/Customize';
import { Footer } from './components/Footer';
import { Hero } from './components/Hero';
import { LatestDrop } from './components/LatestDrop';
import { LiquidCanvas } from './components/LiquidCanvas';
import { Lookbook } from './components/Lookbook';
import { Navbar } from './components/Navbar';
import { NotFoundPage } from './components/NotFoundPage';
import { ProductDetailsPage } from './components/ProductDetailsPage';
import { ProductViewingPage } from './components/ProductViewingPage';
import { PaymentReturnPage } from './components/PaymentReturnPage';
import { PolicyPage } from './components/PolicyPage';
import { SearchDrawer } from './components/SearchDrawer';
import { SizeGuideModal } from './components/SizeGuideModal';
import { TOTD } from './components/TOTD';
import { TOTDProductDetailsPage } from './components/TOTDProductDetailsPage';
import { TShirtCustomizer } from './features/tshirt-customizer/TShirtCustomizer';
import { useCart } from './hooks/useCart';
import { useCatalog } from './hooks/useCatalog';
import { useRouter } from './hooks/useRouter';
import { useCustomerAuth } from './hooks/useCustomerAuth';
import { CustomerAccount } from './components/CustomerAccount';
import { cartCanCheckout, cartSubtotal, resolveCartLines } from './utils/cartCatalog';
import { scrollToHash } from './utils/scroll';
import { mainWebsiteSectionPath } from './utils/sitePaths';

// ============================================================================
// App — thin composition shell
// ============================================================================
// All business logic lives in focused custom hooks:
//   • useCart()    — cart state, cookie persistence, Firestore sync
//   • useCatalog() — real-time product subscriptions
//   • useRouter()  — hash-based routing and navigation
//
// This component is purely a composition layer that wires hooks to UI.
// ============================================================================

export default function App() {
  const cart = useCart();
  const catalog = useCatalog();
  const router = useRouter();
  const customerSession = useCustomerAuth();
  const [searchOpen, setSearchOpen] = useState(false);
  const [sizeGuideOpen, setSizeGuideOpen] = useState(false);
  const [checkoutPending, setCheckoutPending] = useState(false);

  const displayCartLines = useMemo(
    () => resolveCartLines(cart.cartLines, catalog),
    [
      cart.cartLines,
      catalog.catalogProducts,
      catalog.catalogStatus,
      catalog.totdProducts,
      catalog.totdStatus,
    ],
  );
  const displayCartSubtotal = useMemo(() => cartSubtotal(displayCartLines), [displayCartLines]);
  const canCheckout = useMemo(() => cartCanCheckout(displayCartLines), [displayCartLines]);

  // ---- Cross-concern derived value: selected product from both catalogs ----
  const selectedProduct = useMemo(
    () =>
      catalog.catalogProducts.find((p) => p.id === router.selectedProductId) ||
      (TOTD_ENABLED ? catalog.totdProducts.find((p) => p.id === router.selectedProductId) : undefined),
    [catalog.catalogProducts, catalog.totdProducts, router.selectedProductId],
  );

  const isTotdProduct = useMemo(() => {
    if (!TOTD_ENABLED || !selectedProduct) return TOTD_ENABLED && router.productReturnPage === 'totd';
    return (
      catalog.totdProducts.some((p) => p.id === selectedProduct.id) ||
      router.productReturnPage === 'totd'
    );
  }, [selectedProduct, catalog.totdProducts, router.productReturnPage]);

  const selectedProductStatus = router.selectedProductId?.startsWith('totd-')
    ? catalog.totdStatus
    : catalog.catalogStatus;
  const selectedProductIsMissing = router.activePage === 'productDetail'
    && !selectedProduct
    && selectedProductStatus === 'ready';

  if (router.activePage === 'notFound' || selectedProductIsMissing) {
    return <NotFoundPage />;
  }

  // ---- Cross-concern handler: checkout closes cart drawer, then navigates --
  const handleOpenCheckout = () => {
    if (!canCheckout) return;
    // The cart's fixed exit layer covers the viewport until its motion exit
    // completes. Navigate only after that layer unmounts so it cannot capture
    // pointer or focus events intended for checkout fields.
    setCheckoutPending(true);
    cart.setCartOpen(false);
  };

  const handleCartExitComplete = () => {
    if (!checkoutPending) return;
    setCheckoutPending(false);
    router.openCheckoutPage();
  };

  const effectiveActivePage =
    isTotdProduct && router.activePage === 'productDetail' ? 'totd' : router.activePage;
  const catalogueIsVisible = router.activePage === 'products';
  const checkoutIsVisible = router.activePage === 'checkout';
  const keepCheckoutMounted = checkoutIsVisible || (router.activePage === 'login'
    && new URLSearchParams(window.location.hash.split('?')[1]).get('next') === '#checkout');
  const keepCatalogueMounted = catalogueIsVisible || (
    router.activePage === 'productDetail' && router.productReturnPage === 'products'
  );

  const navigateFromPolicy = (href: string) => {
    if (router.activePage === 'terms-and-conditions' || router.activePage === 'privacy-policy' || router.activePage === 'refund-policy' || router.activePage === 'shipping-policy') {
      window.location.href = mainWebsiteSectionPath(href);
      return;
    }
    router.navigateToHomeSection(href);
  };

  if (router.activePage === 'admin') {
    return (
      <>
        <LiquidCanvas />
        <AdminPortal onExit={router.exitAdmin} />
      </>
    );
  }

  // ---- Render --------------------------------------------------------------
  return (
    <>
      <LiquidCanvas />

      {router.activePage !== 'checkout' && router.activePage !== 'paymentReturn' && (
        <Navbar
          customerSession={customerSession}
          cartCount={cart.cartCount}
          onCartOpen={() => cart.setCartOpen(true)}
          onSearchOpen={() => setSearchOpen(true)}
          onSizeGuideOpen={() => setSizeGuideOpen(true)}
          onNavigate={navigateFromPolicy}
          activePage={effectiveActivePage}
        />
      )}

      <main className="relative z-[1] overflow-x-hidden">
        {keepCheckoutMounted && <div hidden={!checkoutIsVisible} aria-hidden={!checkoutIsVisible}>
          <CheckoutPage
            session={customerSession}
            lines={displayCartLines}
            onClearCart={cart.clearCart}
            onBack={() => router.navigateToHomeSection('#hero')}
          />
        </div>}
        {keepCatalogueMounted && (
          <div hidden={!catalogueIsVisible} aria-hidden={!catalogueIsVisible}>
            <ProductViewingPage
              products={catalog.catalogProducts}
              status={catalog.catalogStatus}
              initialFilter={router.selectedCatalogFilter}
              onAddToCart={cart.addToCart}
              onOpenProduct={router.openProductDetail}
              onBack={() => router.navigateToHomeSection('#hero')}
            />
          </div>
        )}

        {router.activePage === 'login' || router.activePage === 'account' || router.activePage === 'orders' ? (
          <CustomerAccount session={customerSession} page={router.activePage} />
        ) : router.activePage === 'terms-and-conditions' || router.activePage === 'privacy-policy' || router.activePage === 'refund-policy' || router.activePage === 'shipping-policy' ? (
          <PolicyPage slug={router.activePage} />
        ) : router.activePage === 'paymentReturn' ? (
          <PaymentReturnPage
            orderId={router.paymentReturnOrderId}
            onBack={() => {
              router.navigateToHomeSection('#hero');
            }}
          />
        ) : router.activePage === 'checkout' ? null : router.activePage === 'productDetail' ? (
          TOTD_ENABLED && isTotdProduct ? (
            <TOTDProductDetailsPage
              product={selectedProduct}
              products={catalog.totdProducts}
              status={catalog.totdStatus}
              onAddToCart={cart.addToCart}
              onOpenProduct={router.openProductDetail}
              onBack={router.closeProductDetail}
            />
          ) : (
            <ProductDetailsPage
              product={selectedProduct}
              products={catalog.catalogProducts}
              status={catalog.catalogStatus}
              onAddToCart={cart.addToCart}
              onOpenProduct={router.openProductDetail}
              onBack={router.closeProductDetail}
            />
          )
        ) : router.activePage === 'products' ? null : TOTD_ENABLED && router.activePage === 'totd' ? (
          <TOTD
            products={catalog.totdProducts}
            status={catalog.totdStatus}
            onAddToCart={cart.addToCart}
            onOpenProduct={router.openProductDetail}
            onBack={() => router.navigateToHomeSection('#hero')}
          />
        ) : CUSTOMIZER_ENABLED && router.activePage === 'customize' ? (
          <TShirtCustomizer
            onBack={() => router.navigateToHomeSection('#hero')}
          />
        ) : (
          <>
            <Hero products={catalog.catalogProducts} onOpenProduct={router.openProductDetail} />
            <LatestDrop
              products={catalog.catalogProducts}
              status={catalog.catalogStatus}
              onAddToCart={cart.addToCart}
              onOpenProduct={router.openProductDetail}
              onViewAll={() => router.openProductPage()}
            />
            <Collections
              products={catalog.catalogProducts}
              status={catalog.catalogStatus}
              onViewAll={router.openProductPage}
            />
            <Lookbook
              products={catalog.catalogProducts}
              status={catalog.catalogStatus}
              onAddToCart={cart.addToCart}
              onOpenProduct={router.openProductDetail}
              onViewAll={() => router.openProductPage()}
            />
            {CUSTOMIZER_ENABLED && <Customize />}
            <About />
          </>
        )}
      </main>

      {router.activePage !== 'checkout' && router.activePage !== 'paymentReturn' && router.activePage !== 'customize' && (
        <Footer
          activePage={effectiveActivePage}
          onNavigate={navigateFromPolicy}
          onSizeGuideOpen={() => setSizeGuideOpen(true)}
        />
      )}

      <CartDrawer
        isOpen={cart.cartOpen}
        lines={displayCartLines}
        subtotal={displayCartSubtotal}
        canCheckout={canCheckout}
        onClose={() => cart.setCartOpen(false)}
        onIncrement={cart.increment}
        onDecrement={cart.decrement}
        onRemove={cart.remove}
        onCheckout={handleOpenCheckout}
        onExitComplete={handleCartExitComplete}
        checkoutPending={checkoutPending}
      />
      <SearchDrawer
        isOpen={searchOpen}
        onClose={() => setSearchOpen(false)}
        products={catalog.catalogProducts}
        onOpenProduct={router.openProductDetail}
      />
      <CookieConsent />
      <SizeGuideModal open={sizeGuideOpen} onClose={() => setSizeGuideOpen(false)} />
    </>
  );
}
