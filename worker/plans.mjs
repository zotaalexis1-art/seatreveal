// Plan catalog metadata only. Paddle stays manual: no products, keys, prices or
// live checkout are created here. Price IDs are filled in by the owner in Paddle
// and referenced via env vars (never committed). A plan with paddlePriceId null
// is metadata-only and cannot be purchased in-app.
export const PLANS = [
  {
    id: 'free',
    name: 'Free',
    interval: null,
    features: ['seat_lookup', 'compare_two', 'save_local', 'share_card_png'],
    limits: { guestUses: 3 },
    paddlePriceId: null
  },
  {
    id: 'monthly',
    name: 'SeatReveal Plus — monthly',
    interval: 'month',
    features: ['seat_lookup', 'compare_two', 'premium_export', 'reports', 'api_access', 'unlimited_history'],
    limits: { guestUses: null },
    paddlePriceId: null
  },
  {
    id: 'annual',
    name: 'SeatReveal Plus — annual',
    interval: 'year',
    features: ['seat_lookup', 'compare_two', 'premium_export', 'reports', 'api_access', 'unlimited_history'],
    limits: { guestUses: null },
    paddlePriceId: null
  },
  {
    id: 'lifetime',
    name: 'SeatReveal Lifetime',
    interval: 'lifetime',
    features: ['seat_lookup', 'compare_two', 'premium_export', 'reports', 'api_access', 'unlimited_history'],
    limits: { guestUses: null },
    paddlePriceId: null
  },
  {
    id: 'credits_10',
    name: 'Credit pack — 10 exports/reports',
    interval: 'one_time',
    features: ['credits'],
    credits: 10,
    paddlePriceId: null
  },
  {
    id: 'export_single',
    name: 'Single premium export',
    interval: 'one_time',
    features: ['premium_export_single'],
    paddlePriceId: null
  }
];

export const FEATURE_PLANS = {
  premium_export: ['monthly', 'annual', 'lifetime'],
  premium_export_single: ['export_single'],
  reports: ['monthly', 'annual', 'lifetime'],
  api_access: ['monthly', 'annual', 'lifetime'],
  unlimited_history: ['monthly', 'annual', 'lifetime'],
  credits: ['credits_10']
};

export const FREE_FEATURES = ['seat_lookup', 'compare_two', 'save_local', 'share_card_png'];

export function planById(id) {
  return PLANS.find(plan => plan.id === id) || null;
}

export function publicPlans() {
  return {
    plans: PLANS.map(plan => ({
      id: plan.id,
      name: plan.name,
      interval: plan.interval,
      features: plan.features,
      limits: plan.limits,
      credits: plan.credits || null,
      purchasable: Boolean(plan.paddlePriceId)
    })),
    note: 'Pricing is configured manually by the owner in Paddle. No live checkout is enabled from this app; the in-app buttons stay disabled until the owner supplies the approved Paddle setup.'
  };
}
