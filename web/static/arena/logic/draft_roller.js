const TIER_ORDER = { A: 0, S: 1, SS: 2, SSR: 3 };

function pickWeighted(items, getWeight, rng) {
  let total = 0;
  for (const item of items) {
    total += Math.max(0, getWeight(item));
  }
  if (total <= 0) return items[0] || null;
  let roll = rng() * total;
  for (const item of items) {
    const w = Math.max(0, getWeight(item));
    roll -= w;
    if (roll <= 0) return item;
  }
  return items[items.length - 1] || null;
}

export function computeEffectiveRates(dropRates, context = {}) {
  const poolKey = context.won === false ? 'loser_revenge' : 'winner';
  const pool = dropRates.pools[poolKey] || dropRates.pools.winner;
  const tiers = dropRates.tiers || ['A', 'S', 'SS', 'SSR'];

  const rawProbs = {};
  tiers.forEach((t) => {
    rawProbs[t] = Number(pool.tier_probs[t] || 0);
  });

  let chaosMultiplier = Number(pool.category_multipliers?.chaos ?? 1.0);
  const imeMultiplier = Number(pool.category_multipliers?.ime_assist ?? 1.0);
  let guaranteeMinTier = null;
  let pityTriggered = false;

  const rb = dropRates.rubber_banding || {};

  if (context.rankBottomHalf && rb.rank_bottom_50_pct) {
    tiers.forEach((t) => {
      rawProbs[t] += Number(rb.rank_bottom_50_pct.tier_deltas?.[t] || 0);
    });
    chaosMultiplier *= Number(rb.rank_bottom_50_pct.chaos_weight_mul ?? 1.0);
  }

  if ((context.loseStreak || 0) >= 2 && rb.lose_streak_2_plus) {
    tiers.forEach((t) => {
      rawProbs[t] += Number(rb.lose_streak_2_plus.tier_deltas?.[t] || 0);
    });
    chaosMultiplier *= Number(rb.lose_streak_2_plus.chaos_weight_mul ?? 1.0);
    guaranteeMinTier = rb.lose_streak_2_plus.guarantee_min_tier || guaranteeMinTier;
  }

  if ((context.winStreak || 0) >= 3 && rb.win_streak_3_plus) {
    tiers.forEach((t) => {
      rawProbs[t] += Number(rb.win_streak_3_plus.tier_deltas?.[t] || 0);
    });
    chaosMultiplier *= Number(rb.win_streak_3_plus.chaos_weight_mul ?? 1.0);
  }

  const pityRules = dropRates.rules || {};
  if ((context.roundsSinceSsr || 0) >= (pityRules.ssr_pity_after_rounds ?? 999)) {
    rawProbs.SSR *= Number(pityRules.ssr_pity_multiplier ?? 2.0);
    pityTriggered = true;
  }

  // Clamp >= 0 and normalize to 100
  let sum = 0;
  tiers.forEach((t) => {
    rawProbs[t] = Math.max(0, rawProbs[t]);
    sum += rawProbs[t];
  });
  const tierProbs = {};
  if (sum <= 0) {
    tiers.forEach((t) => { tierProbs[t] = 100 / tiers.length; });
  } else {
    tiers.forEach((t) => {
      tierProbs[t] = Number(((rawProbs[t] / sum) * 100).toFixed(2));
    });
  }

  return {
    poolKey,
    poolLabel: pool.label,
    choices: pool.choices,
    tierProbs,
    categoryMultipliers: {
      ime_assist: imeMultiplier,
      chaos: chaosMultiplier
    },
    guaranteeMinTier,
    pityTriggered
  };
}

export function rollDraft({ cardsConfig, dropRates, context = {}, rng = Math.random }) {
  const ratesInfo = computeEffectiveRates(dropRates, context);
  const rules = dropRates.rules || {};
  const allCards = cardsConfig.cards || [];
  const ownedLevels = context.ownedLevels || {};
  const maxCardLevel = context.maxCardLevel || 3;
  const tiers = dropRates.tiers || ['A', 'S', 'SS', 'SSR'];

  const picked = [];
  const pickedIds = new Set();
  let ssrCount = 0;
  const maxSsr = Number(rules.max_ssr_per_draft ?? 1);

  for (let slot = 0; slot < ratesInfo.choices; slot++) {
    const eligibleCards = allCards.filter((c) => {
      if (rules.no_duplicate_within_draft && pickedIds.has(c.id)) return false;
      if (c.tier === 'SSR' && ssrCount >= maxSsr) return false;
      if (c.slot_type === 'passive' && (ownedLevels[c.id] || 0) >= maxCardLevel) return false;
      if (slot === 0 && ratesInfo.guaranteeMinTier) {
        if (TIER_ORDER[c.tier] < TIER_ORDER[ratesInfo.guaranteeMinTier]) return false;
      }
      return true;
    });

    const poolToUse = eligibleCards.length > 0 ? eligibleCards : allCards.filter((c) => !pickedIds.has(c.id));
    const availableTiers = tiers.filter((t) => poolToUse.some((c) => c.tier === t));

    const chosenTier = pickWeighted(
      availableTiers,
      (t) => ratesInfo.tierProbs[t] || 0,
      rng
    );

    const tierCards = poolToUse.filter((c) => c.tier === chosenTier);
    const card = pickWeighted(
      tierCards,
      (c) => {
        let w = Number(c.weight || 100);
        w *= Number(ratesInfo.categoryMultipliers[c.category] ?? 1.0);
        if (c.slot_type === 'passive' && (ownedLevels[c.id] || 0) > 0) {
          w *= Number(rules.owned_passive_upgrade_weight_mul ?? 1.25);
        }
        return w;
      },
      rng
    );

    if (card) {
      picked.push(card);
      pickedIds.add(card.id);
      if (card.tier === 'SSR') ssrCount += 1;
    }
  }

  return { ratesInfo, cards: picked };
}
