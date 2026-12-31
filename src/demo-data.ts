import type { Card, Offer } from './reward-calculations';
export type Store = { cards: Card[]; offers: Offer[]; demoVersion?: number };
export const demoData: Store = {
  demoVersion: 3,
  cards: [
    {
      id: 'card-cedar', nickname: 'Sample Everyday Cash',
      rates: { Dining: 3, Drugstores: 3, Groceries: 1.5, Travel: 1.5, 'Chase Travel': 5, Gas: 1.5, 'Online shopping': 1.5, Other: 1.5 },
      demo: true,
    },
    {
      id: 'card-flex', nickname: 'Sample Flex Cash',
      rates: { Dining: 3, Drugstores: 3, Groceries: 1, Travel: 1, 'Chase Travel': 5, Gas: 1, 'Online shopping': 1, Other: 1 },
      caveat: 'Quarterly 5% categories change, require activation, and have a $1,500 combined cap. They are not included here.', demo: true,
    },
    { id: 'card-field', nickname: 'Sample Grocery Card', rates: { Groceries: 3, Gas: 2, Other: 1 }, demo: true },
  ],
  offers: [
    { id: 'offer-cedar', cardId: 'card-field', name: 'Sample dining bonus', type: 'percent', value: 2, minSpend: 25, category: 'Dining', expiry: '', expiryStatus: 'none', stacking: 'stackable', remainingCap: 5, sharedLimit: { group: 'Sample promotion', remaining: 8 }, demo: true },
    { id: 'offer-morrow', cardId: 'card-field', name: 'Sample statement credit', type: 'cash', value: 8, minSpend: 100, category: 'Travel', expiry: '', expiryStatus: 'none', stacking: 'exclusive', sharedLimit: { group: 'Sample promotion', remaining: 8 }, demo: true },
    { id: 'offer-points', cardId: 'card-field', name: 'Welcome points offer', type: 'points', value: 1200, minSpend: 50, category: 'Any category', expiry: '', expiryStatus: 'none', demo: true },
  ],
};
