import type { PurchaseCandidate } from '../domain/purchase-candidate.js';
import type { ReviewStore } from './store.js';

export function purchaseList(store: ReviewStore, sourceChannel: string) {
  const route = store.configuration().pairs.find((p) => p.source === sourceChannel);
  if (!route) return;
  const items: PurchaseCandidate[] = [];
  for (const { id, draft, source, status } of store.list(sourceChannel)) {
    if (status !== 'approved') continue;
    draft.products.forEach((product, i) => {
      if (product.quantity === null || product.price === null) return;
      items.push({
        id: id + '-' + i,
        selected: true,
        location: draft.location,
        circleName: draft.circle,
        productName: product.name,
        quantity: product.quantity,
        unitPrice: product.price,
        url: source.urls.find((u) =>
          /^https:\/\/(?:www\.)?(?:vxtwitter|twitter|x|fxtwitter|fixupx|fixvx)\.com\//i.test(u),
        ),
      });
    });
  }
  items.sort((a, b) => a.location.localeCompare(b.location, 'ja', { numeric: true }));
  return { route, items };
}
