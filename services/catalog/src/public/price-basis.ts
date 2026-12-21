/*
 * WHAT KIND OF PRICE IS THIS.
 *
 * 155 of the 212 live offers carry a sale price below their list price —
 * 73%. A site that printed "was $X, now $Y" on all of them would be
 * repeating the merchant's claim as its own finding, and this one cannot.
 *
 * The feed gives four fields: price, salePrice, shippingPrice,
 * availability. There is NO coupon field, NO membership field and NO
 * promotion-window field. That absence is the important part. It does not
 * mean no coupon applies; it means we were not told. Those two must never
 * be rendered the same way.
 *
 * What we CAN tell apart, from data we hold:
 *
 *   unconditional       the merchant states one price and claims no
 *                       reduction from it.
 *
 *   recorded_reduction  the merchant states a reduction AND we ourselves
 *                       recorded the higher price being the price, on a
 *                       date we can name. Measured: 110 of the 155.
 *
 *   claimed_reduction   the merchant states a reduction and we have never
 *                       seen the higher price charged. Measured: 45 of the
 *                       155. The claim may be perfectly true; it is just
 *                       not ours, and must not be dressed as ours.
 *
 *   unknown             a price is missing. Not zero, not free.
 *
 * The 110/45 split is the whole point of the type. Without it the only
 * honest option is to publish no reduction at all, which throws away a
 * fact about 110 products that we did the work to observe.
 */

export type PriceBasis =
  | { readonly kind: 'unconditional'; readonly minor: number }
  | {
      readonly kind: 'recorded_reduction';
      readonly minor: number;
      readonly fromMinor: number;
      readonly observedAt: string;
    }
  | { readonly kind: 'claimed_reduction'; readonly minor: number; readonly claimedMinor: number }
  | { readonly kind: 'unknown' };

/**
 * A price we observed being charged, from this offer's own history.
 * `atOrAbove` is the highest price we recorded, with the date we saw it.
 */
export interface ObservedHigh {
  readonly minor: number;
  readonly at: string;
}

/**
 * Classify one offer's price.
 *
 * `observed` is the highest price this pipeline ever RECORDED as the
 * payable price for this offer, or null when it has no history above the
 * current price. Passing the merchant's own list price here would defeat
 * the entire distinction, so it is deliberately a separate argument that
 * the caller must fetch from price history.
 */
export function priceBasis(
  listMinor: number | null,
  saleMinor: number | null,
  observed: ObservedHigh | null,
): PriceBasis {
  if (saleMinor === null || !Number.isFinite(saleMinor) || saleMinor < 0) {
    return { kind: 'unknown' };
  }

  // No list price, or a list price that is not above what you pay, is not a
  // reduction. A list price BELOW the sale price is a feed fault, and
  // calling it "unconditional" states only what we are sure of: this is the
  // price, and we claim no reduction.
  if (listMinor === null || !Number.isFinite(listMinor) || listMinor <= saleMinor) {
    return { kind: 'unconditional', minor: saleMinor };
  }

  if (observed !== null && observed.minor > saleMinor) {
    return {
      kind: 'recorded_reduction',
      minor: saleMinor,
      fromMinor: observed.minor,
      observedAt: observed.at,
    };
  }

  return { kind: 'claimed_reduction', minor: saleMinor, claimedMinor: listMinor };
}

/*
 * CONDITIONS WE WERE NOT TOLD ABOUT.
 *
 * Whether a code, a membership, a bundle or a minimum basket changes this
 * price is not in the feed. "No coupon required" would be an invented
 * commercial fact, and the opposite of what this site is for.
 *
 * It is a constant rather than a field because there is nothing to vary:
 * every offer from every current source is equally silent. When a source
 * does carry the information, this becomes a function of the offer and
 * every caller already handles the unknown case.
 */
export const CONDITIONS_UNKNOWN =
  'We do not know whether a code, a membership or a minimum basket changes this price. ' +
  'The merchant does not say, and we will not guess either way.';
