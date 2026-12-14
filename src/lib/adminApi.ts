import { paymentApiPath } from './paymentApi';
import { auth } from './firebase';

type AdminSessionResponse = {
  success: boolean;
  message?: string;
};

export class AdminRateLimitError extends Error {
  constructor(readonly retryAt: number) {
    super(`Request limit reached. Retry at ${new Date(retryAt).toLocaleTimeString()}.`);
  }
}

function checkQuota(response: Response, fallback?: number) {
  if (response.status !== 429) return;
  const header = response.headers.get('Retry-After');
  const seconds = header === null ? fallback : Number(header);
  const until = seconds != null && Number.isFinite(seconds) ? Date.now() + seconds * 1000 : Date.parse(header || '');
  throw new AdminRateLimitError(Number.isFinite(until) ? until : Date.now() + 60000);
}

export async function verifyAdminSession(idToken: string): Promise<void> {
  const response = await fetch(paymentApiPath('/admin/session'), {
    headers: { Authorization: `Bearer ${idToken}` },
  });

  checkQuota(response);
  const body = (await response.json().catch(() => null)) as AdminSessionResponse | null;
  if (!response.ok || !body?.success) {
    throw new Error(body?.message || 'Your administrator session could not be verified.');
  }
}

export type HeroContent = {
  heroLabel: string;
  heroHeadline: string;
  heroDescription: string;
  heroCtaText: string;
  heroCtaUrl: string;
  heroVideo: HeroAsset | null;
  heroPoster: HeroAsset | null;
};

export type HeroAsset = { storagePath: string; downloadUrl: string };

export async function fetchHeroContent(signal?: AbortSignal): Promise<HeroContent> {
  const { body } = await adminFetch('/admin/hero', { signal });
  const result = body as { success?: boolean; content?: HeroContent; message?: string } | null;
  if (!result?.success || !result.content) throw new Error(result?.message || 'Unable to load hero content.');
  return result.content;
}

export async function saveHeroContent(content: HeroContent): Promise<HeroContent> {
  const payload = { ...content };
  if (!payload.heroVideo) delete (payload as Partial<HeroContent>).heroVideo;
  if (!payload.heroPoster) delete (payload as Partial<HeroContent>).heroPoster;
  const { body } = await adminFetch('/admin/hero', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
  const result = body as { success?: boolean; content?: HeroContent; message?: string } | null;
  if (!result?.success || !result.content) throw new Error(result?.message || 'Unable to save hero content.');
  return result.content;
}

export type FulfillmentStatus = 'production' | 'out_for_delivery' | 'delivered';
export type AdminOrderFilter = FulfillmentStatus | 'pending';

export type AdminOrder = {
  orderId: string;
  customer: {
    name?: string;
    firstName?: string;
    lastName?: string;
    email?: string;
    phone?: string;
  };
  shipping: {
    doorNo?: string;
    addressLine1?: string;
    addressLine2?: string;
    address?: string;
    apartment?: string;
    city?: string;
    state?: string;
    pinCode?: string;
    country?: string;
  };
  items: Array<{
    id?: string;
    name?: string;
    image?: string;
    price?: number;
    quantity?: number;
    size?: string;
    couple?: boolean;
    mensSize?: string;
    womensSize?: string;
    color?: string;
  }>;
  pricing: {
    subtotal?: number;
    tax?: number;
    shipping?: number;
    total?: number;
  };
  payment: {
    gateway?: string;
    method?: 'cash' | 'other' | string;
    otherMethod?: string;
    razorpayOrderId?: string;
    /** Retained so older orders remain visible in the admin export. */
    cashfreeOrderId?: string;
    transactionId?: string;
    paymentStatus?: string;
  };
  paymentStatus: string | null;
  orderType?: 'walk-in' | string;
  fulfillmentStatus: FulfillmentStatus;
  trackingId?: string;
  createdAt: string | null;
  isPending?: boolean;
  canResendEmail?: boolean;
  inventoryConflict?: boolean;
};

type OrdersResponse = {
  success: boolean;
  orders?: AdminOrder[];
  message?: string;
};

export type WalkInOrderItem = {
  id: string;
  quantity: number;
  size?: string;
  mensSize?: string;
  womensSize?: string;
  color?: string;
};

export type WalkInOrderPayload = {
  clientRequestId: string;
  customer: { name: string; email?: string; phone?: string };
  shipping?: {
    address?: string;
    doorNo?: string;
    addressLine1?: string;
    addressLine2?: string;
    city?: string;
    state?: string;
    pinCode?: string;
    country?: string;
  };
  payment: { method: 'cash' | 'other'; otherMethod?: string; received: boolean };
  items: WalkInOrderItem[];
};

export type WalkInOrderResult = {
  success: boolean;
  duplicate?: boolean;
  orderId: string;
  order: AdminOrder;
  message?: string;
};

export type FulfillmentSaveResult = {
  success: boolean;
  successful: Array<{ orderId: string; fulfillmentStatus: FulfillmentStatus; previousStatus: FulfillmentStatus; outForDeliveryEmail?: string }>;
  failed: Array<{ orderId: string | null; message: string }>;
};

export const INVENTORY_STOCK_SIZES = ['XXS', 'XS', 'S', 'M', 'L', 'XL', 'XXL', 'XXXL'] as const;
export type InventoryStockSize = (typeof INVENTORY_STOCK_SIZES)[number];
export type InventoryStockType = { id: string; name: string; sortOrder: number; version: number; totalStock: number; deleting?: boolean };
export type InventoryStockColor = { id: string; name: string; quantities: Record<InventoryStockSize, number>; version: number };

export async function fetchInventoryStockTypes() {
  const { body } = await adminFetch('/admin/inventory-stocks');
  const result = body as { success?: boolean; types?: InventoryStockType[]; orderVersion?: number } | null;
  if (!result?.success || !Array.isArray(result.types) || !Number.isSafeInteger(result.orderVersion)) throw new Error('Unable to load Inventory-Stocks.');
  return { types: result.types, orderVersion: result.orderVersion! };
}

export async function createInventoryStockType(name: string) {
  return adminFetch('/admin/inventory-stocks', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name }) });
}

export async function renameInventoryStockType(type: InventoryStockType, name: string) {
  return adminFetch(`/admin/inventory-stocks/${encodeURIComponent(type.id)}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name, version: type.version }) });
}

export async function reorderInventoryStockTypes(typeIds: string[], orderVersion: number) {
  return adminFetch('/admin/inventory-stocks/order', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ typeIds, orderVersion }) });
}

export async function deleteInventoryStockType(type: InventoryStockType) {
  return adminFetch(`/admin/inventory-stocks/${encodeURIComponent(type.id)}`, { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ version: type.version }) });
}

export async function fetchInventoryStockColors(typeId: string, signal?: AbortSignal) {
  const { body } = await adminFetch(`/admin/inventory-stocks/${encodeURIComponent(typeId)}/colors`, { signal });
  const result = body as { success?: boolean; colors?: InventoryStockColor[]; type?: InventoryStockType } | null;
  if (!result?.success || !Array.isArray(result.colors) || !result.type) throw new Error('Unable to load color stock.');
  return { type: result.type, colors: result.colors };
}

export async function saveInventoryStockColors(typeId: string, changes: Array<{ id?: string; version?: number; name: string; quantities: Record<InventoryStockSize, number> }>) {
  const { body } = await adminFetch(`/admin/inventory-stocks/${encodeURIComponent(typeId)}/colors`, {
    method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ changes }),
  });
  const result = body as { success?: boolean; colors?: InventoryStockColor[] } | null;
  if (!result?.success || !Array.isArray(result.colors)) throw new Error('Unable to save Inventory-Stocks changes.');
  return result.colors;
}

export async function deleteInventoryStockColor(typeId: string, color: InventoryStockColor) {
  return adminFetch(`/admin/inventory-stocks/${encodeURIComponent(typeId)}/colors/${encodeURIComponent(color.id)}`, {
    method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ version: color.version }),
  });
}

const cooldowns = new Map<string, number>();

async function adminFetch(path: string, init: RequestInit = {}) {
  const user = auth.currentUser;
  if (!user) throw new Error('Your administrator session has expired. Please sign in again.');

  const group = path.split('?')[0];
  const operation = [user.uid, init.method || 'GET', group, path.includes('export=1')].join('|');
  const deadline = cooldowns.get(operation) || 0;
  if (deadline > Date.now()) throw new AdminRateLimitError(deadline);
  cooldowns.delete(operation);
  const idToken = await user.getIdToken();
  init.signal?.throwIfAborted();
  const response = await fetch(paymentApiPath(path), {
    ...init,
    headers: {
      Authorization: `Bearer ${idToken}`,
      ...init.headers,
    },
  });
  const responseBody = await response.text();
  let body: { message?: string } | null = null;
  try {
    body = responseBody ? JSON.parse(responseBody) as { message?: string } : null;
  } catch {
    // Hosting fallback pages and proxy errors are HTML, not API JSON.
  }

  try {
    checkQuota(response, (body as { retryAfter?: number } | null)?.retryAfter);
  } catch (error) {
    if (error instanceof AdminRateLimitError) {
      cooldowns.set(operation, error.retryAt);
      if (group !== '/admin/orders' || path.includes('export=1')) {
        window.dispatchEvent(new CustomEvent('admin-quota', { detail: error.retryAt }));
      }
    }
    throw error;
  }
  if (!response.ok && response.status !== 207) {
    throw new Error(
      body?.message || `Administrator API request failed (${response.status}) at ${paymentApiPath(path)}. Restart or redeploy the API if this route is new.`,
    );
  }

  return { response, body };
}

export async function fetchOrdersPage(status: AdminOrderFilter, cursor: string | null, signal?: AbortSignal, exporting = false) {
  const params = new URLSearchParams({ status, page: '1' });
  if (exporting) params.set('export', '1');
  if (cursor) params.set('cursor', cursor);
  const { body } = await adminFetch(`/admin/orders?${params}`, { signal });
  const page = body as (OrdersResponse & {nextCursor: string | null}) | null;
  if (!page?.success || !Array.isArray(page.orders)) throw new Error('Unable to load orders.');
  return { orders: page.orders, nextCursor: page.nextCursor };
}

export async function createWalkInOrder(payload: WalkInOrderPayload): Promise<WalkInOrderResult> {
  const { body } = await adminFetch('/admin/orders/walk-in', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const result = body as WalkInOrderResult | null;
  if (!result?.success || !result.orderId || !result.order) {
    throw new Error(result?.message || 'Unable to create walk-in order.');
  }
  return result;
}

export async function recoverAdminOrder(order: AdminOrder): Promise<string> {
  const action = order.isPending ? 'recover' : 'resend-email';
  const { body } = await adminFetch(`/admin/orders/${encodeURIComponent(order.orderId)}/${action}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ resolveInventory: order.inventoryConflict === true }),
  });
  if (!body?.message) throw new Error('No recovery result received. Refresh this order.');
  return body.message;
}

export async function deleteAdminOrder(orderId: string): Promise<void> {
  const { body } = await adminFetch(`/admin/orders/${encodeURIComponent(orderId)}`, { method: 'DELETE' });
  if (!(body as { success?: boolean } | null)?.success) throw new Error((body as { message?: string } | null)?.message || 'Unable to delete this order.');
}

export async function deletePendingOrder(orderId: string): Promise<void> {
  const { body } = await adminFetch(`/admin/pending-fulfillment/${encodeURIComponent(orderId)}`, { method: 'DELETE' });
  if (!(body as { success?: boolean } | null)?.success) {
    throw new Error((body as { message?: string } | null)?.message || 'Unable to delete this pending order.');
  }
}

export async function saveFulfillmentStatuses(
  updates: Array<{ orderId: string; fulfillmentStatus: FulfillmentStatus; trackingId?: string }>,
): Promise<FulfillmentSaveResult> {
  const { body } = await adminFetch('/admin/orders/fulfillment-status', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ updates }),
  });
  const result = body as FulfillmentSaveResult | null;
  if (!result || !Array.isArray(result.successful) || !Array.isArray(result.failed)) {
    throw new Error('Unable to save fulfillment statuses.');
  }
  return result;
}

export const INVENTORY_SIZES = ['XXS', 'XS', 'S', 'M', 'L', 'XL', 'XXL', 'XXXL'] as const;
export type InventorySize = (typeof INVENTORY_SIZES)[number];

export type InventoryProduct = {
  productId: string;
  collectionName: string;
  documentId: string;
  name: string;
  nameField: 'name' | 'title' | null;
  image: string;
  isVisible: boolean;
  price: number | null;
  flags: {
    latest: boolean;
    hero: boolean;
    couple: boolean;
  };
  version: string | null;
  schema: string;
  editable: boolean;
  sizes: Record<InventorySize, number | null>;
  mensSizes?: Record<InventorySize, number | null>;
  womensSizes?: Record<InventorySize, number | null>;
};

type InventoryResponse = {
  success: boolean;
  products?: InventoryProduct[];
  message?: string;
};

export type InventorySaveResult = {
  success: boolean;
  successful: Array<{
    productId: string;
    changes: Partial<Record<InventorySize, number>>;
    metadata?: Partial<{ name: string; price: number; latest: boolean; hero: boolean; couple: boolean }>;
  }>;
  failed: Array<{ productId: string | null; message: string; code?: string }>;
};

export async function fetchInventory(signal?: AbortSignal): Promise<InventoryProduct[]> {
  const { body } = await adminFetch('/admin/inventory', { signal });
  const result = body as InventoryResponse | null;
  if (!result?.success || !Array.isArray(result.products)) {
    throw new Error(result?.message || 'Unable to load inventory.');
  }
  return result.products;
}

export async function saveInventory(
  updates: Array<{
    productId: string;
    version: string;
    changes?: Partial<Record<InventorySize, number>>;
    metadata?: Partial<{ name: string; price: number; latest: boolean; hero: boolean; couple: boolean }>;
  }>,
): Promise<InventorySaveResult> {
  const { body } = await adminFetch('/admin/inventory', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ updates }),
  });
  const result = body as InventorySaveResult | null;
  if (!result || !Array.isArray(result.successful) || !Array.isArray(result.failed)) {
    throw new Error('Unable to save inventory changes.');
  }
  return result;
}

export async function setProductVisibility(productId: string, isVisible: boolean): Promise<void> {
  const { body } = await adminFetch('/admin/inventory/visibility', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ productId, isVisible }),
  });
  if (!(body as { success?: boolean } | null)?.success) {
    throw new Error((body as { message?: string } | null)?.message || 'Unable to update product visibility.');
  }
}

type ProductCollectionsResponse = { success: boolean; collections?: string[]; message?: string };
type CreateProductResponse = { success: boolean; productId?: string; message?: string };

export type NewProductPayload = {
  name: string;
  price: number;
  collectionName: string;
  documentId: string;
  latest: boolean;
  hero: boolean;
  couple: boolean;
  imageUrls: string[];
  sizes?: Partial<Record<InventorySize, number>>;
  mensSizes?: Partial<Record<InventorySize, number>>;
  womensSizes?: Partial<Record<InventorySize, number>>;
};

export async function fetchProductCollections(signal?: AbortSignal): Promise<string[]> {
  const { body } = await adminFetch('/admin/product-collections', { signal });
  const result = body as ProductCollectionsResponse | null;
  if (!result?.success || !Array.isArray(result.collections)) throw new Error(result?.message || 'Unable to load product collections.');
  return result.collections;
}

export async function createProductCollection(name: string): Promise<{ collectionName: string; created: boolean }> {
  const { body } = await adminFetch('/admin/product-collections', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name }),
  });
  const result = body as { success?: boolean; collectionName?: string; created?: boolean; message?: string } | null;
  if (!result?.success || !result.collectionName) throw new Error(result?.message || 'Unable to create collection.');
  return { collectionName: result.collectionName, created: result.created === true };
}

export async function deleteInventoryProduct(product: InventoryProduct): Promise<void> {
  const { body } = await adminFetch(`/admin/products/${encodeURIComponent(product.collectionName)}/${encodeURIComponent(product.documentId)}`, { method: 'DELETE' });
  if (!(body as { success?: boolean } | null)?.success) throw new Error('Unable to delete product.');
}

export async function createProduct(payload: NewProductPayload): Promise<string> {
  const { body } = await adminFetch('/admin/products', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const result = body as CreateProductResponse | null;
  if (!result?.success || !result.productId) throw new Error(result?.message || 'Unable to save product.');
  return result.productId;
}
