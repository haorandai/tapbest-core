// Zero-external-dependency pure selection and decision surface.
// Never export statement-import (or anything importing csv-parse, ofx-js, node:*, or browser/DOM APIs) here.
export * from './decision-primitives';
export * from './shared-helpers';
export * from './reward-calculations';
export * from './demo-data';
export * from './wallet';
export * from './decision-advice';
export * from './bank-issuers';
export * from './merchant-host';
export * from './bank-offer-review';
export * from './reward-ranges';
export * from './cash-card-selection';
export * from './payment-paths';
export * from './category-what-if';
export * from './site-detection';
export * from './category-overrides';
export * from './merchant-classifier';
export * from './quiet-reminders';
export * from './result-summary';
export * from './starter-cards';
export * from './instant-ranking';
export * from './live-activity';
export * from './statement-credits';
export * from './sub-tracker';
export * from './catalog-feed';
export * from './savings-summary';
