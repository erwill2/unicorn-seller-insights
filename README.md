# Unicorn Seller Insights+

Chrome extension for [unicornauctions.com](https://www.unicornauctions.com) that enhances the **Seller Insights** strip across live and ended auctions (Current Sales / Total Sales / Total Lots / Total Bids / Sell-Through).

## What it changes

### Replaces **Total Bids** with **Est. Fees**

```
Est. Fees = (5% × Total Sales) + (Total Sold × $11)
```

On live auctions, **Current Sales** is used for the 5% and **Total Sold** is `Total Lots × Sell-Through`.

Example:

| Input | Value |
| --- | --- |
| Total Sales | $3,510 |
| Total Sold | 80 |
| **Est. Fees** | **(0.05 × 3510) + (80 × 11) = $175.50 + $880 = $1,055.50 → $1,056** |

A short subtitle under the number shows the formula inputs.

The original four site cards stay in place. Extra metrics:

| Card | Meaning |
| --- | --- |
| **Total Sold** (subtitle) | Unsold lot count on the same tile |
| **All Time Bids / Total Bids** (subtitle) | **bids/lot** and **avg/sold** on the same tile |
| **Est. Fees** | `(5% × sales) + ($11 × Total Sold)` |
| **Net After Fees** | Sales − Est. Fees |
| **Fee Rate** | Est. Fees ÷ Sales |

Cards added by the extension are lightly highlighted and tagged with an **ext** badge.

## Install (unpacked)

1. Open Chrome → `chrome://extensions`
2. Enable **Developer mode**
3. **Load unpacked** → select this extension folder
4. Open a seller/collection page on `unicornauctions.com` that shows **View Seller Insights**
5. Confirm **Est. Fees** and the extra cards appear

Reload the extension after editing `content.js` or `styles.css`.

## Files

| File | Role |
| --- | --- |
| `manifest.json` | MV3 config, host matches |
| `content.js` | Finds insights row, parses numbers, rewrites/adds cards |
| `styles.css` | Highlight + badge styles |
| `icons/` | Toolbar icons |

## Notes

- Works with Next.js client navigations via `MutationObserver` + history hooks.
- Original **Total Bids** is stored on the card and shown again as its own metric so you do not lose engagement data.
- Fee math is a local estimate only; it is not official Unicorn accounting.
- Scope is limited to `unicornauctions.com` / `www.unicornauctions.com`.

## Customize

Edit constants at the top of `content.js`:

```js
const LOT_FEE = 11;        // $ per sold lot
const SALES_FEE_RATE = 0.05; // 5% of total/current sales
```
