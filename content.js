(() => {
  "use strict";

  if (window.__usiLoaded) return;
  window.__usiLoaded = true;

  const LOT_FEE = 11; // $ per sold lot
  const SALES_FEE_RATE = 0.05; // 5% of total/current sales
  const CARD_MARK = "data-usi-card";
  const DEBOUNCE_MS = 200;
  const RETRY_MS = [0, 250, 600, 1200, 2000, 3500, 6000];

  // Labels from Unicorn i18n (`sellingStats.*`) plus aliases.
  const TITLE_MATCHERS = {
    sales: ["currentsales", "totalsales"],
    lots: ["totallots"],
    sold: ["totalsold"],
    bids: ["totalbids", "alltimebids"],
    sellThrough: ["sellthrough", "totalsellthrough"],
    fees: ["estfees", "estimatedfees"],
  };

  let debounceTimer = 0;
  let applying = false;
  let pending = false;
  let observer = null;
  const lastSignatureByRow = new WeakMap();

  console.info("[Unicorn Seller Insights+] loaded", location.href);

  function normalizeTitle(text) {
    return String(text || "")
      .toLowerCase()
      .replace(/[^a-z0-9]/g, "");
  }

  function matchesCategory(title, category) {
    const norm = normalizeTitle(title);
    return TITLE_MATCHERS[category]?.includes(norm) ?? false;
  }

  function parseMoney(text) {
    if (!text) return null;
    const cleaned = String(text).replace(/[$,\s]/g, "");
    const n = Number(cleaned);
    return Number.isFinite(n) ? n : null;
  }

  function parseNumber(text) {
    if (!text) return null;
    const cleaned = String(text).replace(/[,\s]/g, "");
    const n = Number(cleaned);
    return Number.isFinite(n) ? n : null;
  }

  function parsePercent(text) {
    if (!text) return null;
    const cleaned = String(text).replace(/[%\s]/g, "");
    const n = Number(cleaned);
    return Number.isFinite(n) ? n : null;
  }

  function formatMoney(n) {
    return (
      "$" +
      Math.round(n).toLocaleString("en-US", { maximumFractionDigits: 0 })
    );
  }

  function formatMoneyExact(n) {
    return (
      "$" +
      n.toLocaleString("en-US", {
        minimumFractionDigits: n % 1 === 0 ? 0 : 2,
        maximumFractionDigits: 2,
      })
    );
  }

  function formatNumber(n, digits = 1) {
    return n.toLocaleString("en-US", {
      maximumFractionDigits: Number.isInteger(n) ? 0 : digits,
    });
  }

  function formatPercent(n) {
    return (
      n.toLocaleString("en-US", {
        minimumFractionDigits: 1,
        maximumFractionDigits: 1,
      }) + "%"
    );
  }

  function getCardTitleEl(card) {
    if (!card || card.nodeType !== 1) return null;
    return (
      card.querySelector("p.font-semibold") ||
      card.querySelector("[class*='font-semibold']") ||
      null
    );
  }

  function getCardValueEl(card) {
    if (!card) return null;
    const titleEl = getCardTitleEl(card);
    const candidate =
      card.querySelector("p.font-bold") ||
      card.querySelector("p.text-2xl") ||
      card.querySelector("[class*='text-2xl']") ||
      card.querySelector("[class*='font-bold']");
    if (candidate && candidate !== titleEl) return candidate;
    return null;
  }

  function removeEl(el) {
    if (!el) return;
    if (typeof el.remove === "function") el.remove();
    else if (el.parentNode) el.parentNode.removeChild(el);
  }

  /** Title text without our badge. */
  function cardTitleText(titleElOrCard) {
    if (!titleElOrCard) return "";
    const el =
      titleElOrCard.tagName === "P" ||
      (typeof titleElOrCard.matches === "function" &&
        titleElOrCard.matches("p.font-semibold, [class*='font-semibold']"))
        ? titleElOrCard
        : getCardTitleEl(titleElOrCard);
    if (!el) return "";

    const clone = el.cloneNode(true);
    if (clone.querySelectorAll) {
      clone.querySelectorAll(".usi-badge").forEach((b) => removeEl(b));
    }
    return (clone.textContent || "").replace(/\s+/g, " ").trim();
  }

  /** One metric tile — not a wrapper that contains the whole insights strip. */
  function isAtomicCard(el) {
    if (!el || el.nodeType !== 1) return false;
    return el.querySelectorAll("p.font-semibold").length === 1;
  }

  function mapCards(row, includeExtras = false) {
    const cards = Array.from(row.children).filter((el) => {
      if (!isAtomicCard(el)) return false;
      if (!includeExtras && el.hasAttribute(CARD_MARK)) return false;
      return true;
    });
    const byTitle = {};
    const byCategory = {};
    for (const card of cards) {
      const key = cardTitleText(card);
      if (!key) continue;
      byTitle[key] = card;
      for (const [cat, list] of Object.entries(TITLE_MATCHERS)) {
        if (list.includes(normalizeTitle(key)) && !byCategory[cat]) {
          byCategory[cat] = card;
        }
      }
    }
    return { cards, byTitle, byCategory };
  }

  function keepInnermostRows(rows) {
    return rows.filter(
      (row) => !rows.some((other) => other !== row && row.contains(other))
    );
  }

  function findInsightsRows() {
    const titles = document.querySelectorAll("p.font-semibold");
    const rows = new Set();

    for (const el of titles) {
      const marked = el.closest(`[${CARD_MARK}]`);
      if (marked && marked.getAttribute(CARD_MARK) !== "est-fees") continue;

      const text = cardTitleText(el);
      if (!matchesCategory(text, "sales")) continue;

      let node = el;
      for (let i = 0; i < 8 && node; i++) {
        node = node.parentElement;
        if (!node || node === document.body) break;

        const mapped = mapCards(node);
        if (
          mapped.byCategory.sales &&
          (mapped.byCategory.lots || mapped.byCategory.sold)
        ) {
          rows.add(node);
          break;
        }
      }
    }

    return keepInnermostRows(Array.from(rows));
  }

  /** Site starts with insights collapsed (`View Seller Insights`). Open once. */
  function expandSellerInsights() {
    const collapses = document.querySelectorAll(".collapse");
    for (const root of collapses) {
      if (root.dataset.usiExpanded === "1") continue;
      const title = root.querySelector(".collapse-title");
      const label = (title?.textContent || "").replace(/\s+/g, " ").trim();
      if (!/view seller insights/i.test(label)) continue;
      title.click();
      root.dataset.usiExpanded = "1";
    }
  }

  function ensureBadge(titleEl) {
    if (titleEl.querySelector(".usi-badge")) return;
    const badge = document.createElement("span");
    badge.className = "usi-badge";
    badge.textContent = "ext";
    badge.title = "Added/updated by Unicorn Seller Insights+";
    titleEl.appendChild(badge);
  }

  function setTooltipText(card, body) {
    const titleEl = getCardTitleEl(card);
    if (titleEl) titleEl.setAttribute("title", body);

    const tipRoot = card.querySelector("[class*='group/tooltip']");
    if (!tipRoot) return;

    const bubble = tipRoot.querySelector(".absolute");
    if (!bubble) return;

    let textHost = bubble.querySelector(".usi-tooltip-body");
    if (!textHost) {
      for (const child of Array.from(bubble.childNodes)) {
        if (child.nodeType === Node.TEXT_NODE && child.textContent.trim()) {
          child.textContent = "";
        }
      }
      textHost = document.createElement("span");
      textHost.className = "usi-tooltip-body";
      bubble.insertBefore(textHost, bubble.firstChild);
    }
    textHost.textContent = body;
  }

  function setCard(card, { title, value, sub, tooltip, mark, showBadge = true }) {
    if (!card) return;
    if (showBadge) card.classList.add("usi-enhanced");
    if (mark) card.setAttribute(CARD_MARK, mark);
    else card.removeAttribute(CARD_MARK);

    const titleEl = getCardTitleEl(card);
    const valueEl = getCardValueEl(card);
    if (!titleEl || !valueEl) return;

    const badge = titleEl.querySelector(".usi-badge");
    const keep = [];
    for (const child of Array.from(titleEl.childNodes)) {
      if (child === badge) continue;
      if (child.nodeType === Node.ELEMENT_NODE) {
        if (
          child.classList?.contains("relative") ||
          child.classList?.contains("usi-badge") ||
          child.tagName === "SVG" ||
          child.querySelector?.("svg") ||
          (child.className && String(child.className).includes("group/tooltip"))
        ) {
          keep.push(child);
        }
      }
    }

    titleEl.textContent = "";
    titleEl.appendChild(document.createTextNode(title));
    for (const el of keep) titleEl.appendChild(el);
    if (showBadge) ensureBadge(titleEl);

    valueEl.textContent = value;

    let subEl = card.querySelector(":scope > .usi-sub") || card.querySelector(".usi-sub");
    if (sub) {
      if (!subEl) {
        subEl = document.createElement("span");
        subEl.className = "usi-sub";
        valueEl.insertAdjacentElement("afterend", subEl);
      }
      subEl.textContent = sub;
    } else if (subEl) {
      removeEl(subEl);
    }

    if (tooltip) setTooltipText(card, tooltip);
  }

  function cloneCardTemplate(templateCard) {
    if (!isAtomicCard(templateCard)) return null;
    const clone = templateCard.cloneNode(true);
    clone.classList.add("usi-enhanced");
    clone.removeAttribute(CARD_MARK);
    delete clone.dataset.usiOriginalBids;
    delete clone.dataset.usiOriginalTitle;
    clone.querySelectorAll(".usi-sub").forEach((el) => removeEl(el));
    clone.querySelectorAll(".usi-badge").forEach((el) => removeEl(el));
    clone
      .querySelectorAll("[class*='group/tooltip'], .relative.inline-block")
      .forEach((el) => {
        if (
          el.closest("p.font-semibold") ||
          el.closest("[class*='font-semibold']") ||
          el.parentElement?.classList.contains("flex")
        ) {
          removeEl(el);
        }
      });
    clone
      .querySelectorAll(".absolute.top-4.right-4, span.hidden.xl\\:block")
      .forEach((el) => removeEl(el));
    return clone;
  }

  function upsertExtraCard(row, templateCard, mark, props) {
    const existing = Array.from(row.querySelectorAll(`[${CARD_MARK}="${mark}"]`));
    let card = existing[0] || null;
    for (let i = 1; i < existing.length; i++) removeEl(existing[i]);
    if (!card) {
      card = cloneCardTemplate(templateCard);
      if (!card) return null;
      card.setAttribute(CARD_MARK, mark);
      row.appendChild(card);
    }
    setCard(card, { ...props, mark });
    return card;
  }

  function setCardSub(card, sub, tooltip) {
    if (!card) return;
    const valueEl = getCardValueEl(card);
    if (!valueEl) return;
    let subEl =
      card.querySelector(":scope > .usi-sub") || card.querySelector(".usi-sub");
    if (sub) {
      if (!subEl) {
        subEl = document.createElement("span");
        subEl.className = "usi-sub";
        valueEl.insertAdjacentElement("afterend", subEl);
      }
      subEl.textContent = sub;
    } else if (subEl) {
      removeEl(subEl);
    }
    if (tooltip) {
      const titleEl = getCardTitleEl(card);
      if (titleEl) titleEl.setAttribute("title", tooltip);
    }
  }

  function pruneDuplicateMarks(row) {
    for (const extra of Array.from(row.querySelectorAll(`[${CARD_MARK}]`))) {
      if (!isAtomicCard(extra)) removeEl(extra);
    }
    for (const mark of ["avg-sold", "unsold", "bids-per-lot"]) {
      row.querySelectorAll(`[${CARD_MARK}="${mark}"]`).forEach((el) => removeEl(el));
    }
    const marks = ["est-fees", "net", "fee-rate", "bids-kept"];
    for (const mark of marks) {
      const cards = row.querySelectorAll(`[${CARD_MARK}="${mark}"]`);
      for (let i = 1; i < cards.length; i++) removeEl(cards[i]);
    }
  }

  function restoreConvertedBids(card, bids, bidsTitle) {
    if (!card) return;
    const title = card.dataset.usiOriginalTitle || bidsTitle || "Total Bids";
    const value =
      parseNumber(card.dataset.usiOriginalBids) ?? bids ?? null;
    delete card.dataset.usiOriginalBids;
    delete card.dataset.usiOriginalTitle;
    setCard(card, {
      title,
      value: value != null ? formatNumber(value) : getCardValueEl(card)?.textContent,
      showBadge: false,
    });
    card.classList.remove("usi-enhanced");
    card.querySelectorAll(".usi-badge").forEach((el) => removeEl(el));
  }

  function enhanceRow(row) {
    if (row.closest(`[${CARD_MARK}]`)) return false;

    row.classList.add("usi-row-wrap");
    row.classList.remove("hidden");
    pruneDuplicateMarks(row);

    const collapse = row.closest(".collapse");
    if (collapse) collapse.classList.add("usi-collapse-open");

    // Restore All Time Bids if we previously overwrote that native tile.
    for (const child of Array.from(row.children)) {
      if (child.getAttribute(CARD_MARK) !== "est-fees") continue;
      if (!child.dataset.usiOriginalTitle) continue;
      const extrasStarted = child.previousElementSibling?.hasAttribute(CARD_MARK);
      if (extrasStarted) continue;
      restoreConvertedBids(
        child,
        parseNumber(child.dataset.usiOriginalBids),
        child.dataset.usiOriginalTitle
      );
    }

    const { byTitle, byCategory } = mapCards(row, false);

    const salesCard =
      byCategory.sales ||
      byTitle["Current Sales"] ||
      byTitle["Total Sales"] ||
      byTitle["Final Sales"];
    const lotsCard = byCategory.lots || byTitle["Total Lots"];
    const soldCard = byCategory.sold || byTitle["Total Sold"];
    const sellThroughCard =
      byCategory.sellThrough ||
      byTitle["Sell-Through"] ||
      byTitle["Total Sell-Through"];
    let bidsCard =
      byCategory.bids || byTitle["Total Bids"] || byTitle["All Time Bids"];

    if (!salesCard || (!lotsCard && !soldCard)) return false;

    const sales = parseMoney(getCardValueEl(salesCard)?.textContent);
    const catalogLots = lotsCard
      ? parseNumber(getCardValueEl(lotsCard)?.textContent)
      : null;
    const soldFromCard = soldCard
      ? parseNumber(getCardValueEl(soldCard)?.textContent)
      : null;
    const sellThrough = sellThroughCard
      ? parsePercent(getCardValueEl(sellThroughCard)?.textContent)
      : null;

    const soldLots =
      soldFromCard != null
        ? soldFromCard
        : catalogLots != null && sellThrough != null
          ? catalogLots * sellThrough / 100
          : null;
    const soldForFee = soldLots == null ? null : Math.round(soldLots);

    if (sales == null || soldForFee == null) return false;
    if (sales <= 0 && (catalogLots == null || catalogLots <= 0) && soldForFee <= 0) {
      return false;
    }

    const salesLabel = cardTitleText(salesCard) || "Sales";

    const extraFees = row.querySelector(`[${CARD_MARK}="est-fees"]`);
    const extraBids = row.querySelector(`[${CARD_MARK}="bids-kept"]`);
    let bids = bidsCard
      ? parseNumber(getCardValueEl(bidsCard)?.textContent)
      : extraBids
        ? parseNumber(getCardValueEl(extraBids)?.textContent) ??
          parseNumber(extraBids.dataset.usiOriginalBids)
        : extraFees
          ? parseNumber(extraFees.dataset.usiOriginalBids)
          : null;
    const bidsTitle =
      (bidsCard ? cardTitleText(bidsCard) : null) ||
      extraBids?.dataset.usiOriginalTitle ||
      extraFees?.dataset.usiOriginalTitle ||
      "Total Bids";

    const estFees = sales * SALES_FEE_RATE + soldForFee * LOT_FEE;
    const netAfterFees = sales - estFees;
    const feeRate = sales > 0 ? (estFees / sales) * 100 : 0;

    let unsoldLots = null;
    if (catalogLots != null) {
      unsoldLots = Math.max(0, catalogLots - soldForFee);
    } else if (sellThrough != null && sellThrough > 0) {
      unsoldLots = Math.max(0, soldForFee / (sellThrough / 100) - soldForFee);
    } else {
      unsoldLots = 0;
    }

    const avgPerSold =
      soldLots && soldLots > 0 ? sales / soldLots : null;
    const avgBidPerLot =
      bids != null && soldForFee > 0 ? bids / soldForFee : null;

    const bidsSubParts = [];
    if (avgBidPerLot != null) {
      bidsSubParts.push(
        `${formatNumber(Math.round(avgBidPerLot * 10) / 10)} bids/lot`
      );
    }
    if (avgPerSold != null) {
      bidsSubParts.push(`${formatMoney(avgPerSold)} avg/sold`);
    }
    const bidsSub = bidsSubParts.join(" · ");
    const bidsTooltip = [
      bidsTitle,
      avgBidPerLot != null
        ? `${formatNumber(Math.round(avgBidPerLot * 10) / 10)} bids per sold lot.`
        : "",
      avgPerSold != null
        ? `${formatMoney(avgPerSold)} average ${salesLabel.toLowerCase()} per sold lot.`
        : "",
    ]
      .filter(Boolean)
      .join(" ");

    const template = salesCard;
    const nativeBidsPresent = !!bidsCard;

    if (nativeBidsPresent && extraBids) removeEl(extraBids);

    if (!nativeBidsPresent && bids != null) {
      const placed = upsertExtraCard(row, template, "bids-kept", {
        title: bidsTitle,
        value: formatNumber(bids),
        sub: bidsSub || "From site",
        tooltip: bidsTooltip,
      });
      if (placed && sellThroughCard) {
        row.insertBefore(placed, sellThroughCard);
      }
    } else if (nativeBidsPresent) {
      setCardSub(bidsCard, bidsSub, bidsTooltip);
    }

    const soldHost = soldCard || lotsCard;
    if (soldHost && unsoldLots != null) {
      setCardSub(
        soldHost,
        `${formatNumber(Math.round(unsoldLots))} unsold`,
        `Sold ${formatNumber(soldForFee)}. Unsold ${formatNumber(Math.round(unsoldLots))}.`
      );
    }

    upsertExtraCard(row, template, "est-fees", {
      title: "Est. Fees",
      value: formatMoney(estFees),
      sub: `${SALES_FEE_RATE * 100}% sales + ${soldForFee}×$${LOT_FEE}`,
      tooltip: `Estimated platform cost: (${SALES_FEE_RATE * 100}% of ${salesLabel}) + (Total Sold × $${LOT_FEE}). (${SALES_FEE_RATE * 100}% × ${formatMoneyExact(sales)}) + (${soldForFee} × $${LOT_FEE}) = ${formatMoneyExact(estFees)}.`,
    });

    upsertExtraCard(row, template, "net", {
      title: "Net After Fees",
      value: formatMoney(netAfterFees),
      sub: `${salesLabel} − est. fees`,
      tooltip: `${salesLabel} minus estimated fees (5% of sales + $11 × Total Sold). Approximate proceeds before shipping and other costs.`,
    });

    upsertExtraCard(row, template, "fee-rate", {
      title: "Fee Rate",
      value: formatPercent(feeRate),
      sub: "Est. fees ÷ sales",
      tooltip: `Estimated fees as a percentage of ${salesLabel}.`,
    });

    lastSignatureByRow.set(row, [
      sales,
      soldForFee,
      bids ?? "",
      sellThrough ?? "",
      Math.round(estFees * 100),
      row.querySelectorAll(`[${CARD_MARK}="est-fees"]`).length,
      nativeBidsPresent ? "native" : "extra",
      soldHost?.querySelector(".usi-sub")?.textContent || "",
    ].join("|"));

    console.log(
      `[Unicorn Seller Insights+] Enhanced row: ${salesLabel}=${formatMoney(sales)}, Sold=${soldForFee}, EstFees=${formatMoney(estFees)}, Net=${formatMoney(netAfterFees)}`
    );

    return true;
  }

  function enhance() {
    if (applying) {
      pending = true;
      return;
    }

    expandSellerInsights();
    const rows = findInsightsRows();
    if (!rows.length) return;

    applying = true;
    try {
      if (observer) observer.disconnect();
      for (const row of rows) {
        enhanceRow(row);
      }
    } finally {
      applying = false;
      if (observer) {
        observer.observe(document.documentElement, {
          childList: true,
          subtree: true,
        });
      }
      if (pending) {
        pending = false;
        scheduleEnhance();
      }
    }
  }

  function scheduleEnhance() {
    pending = true;
    if (applying) return;
    window.clearTimeout(debounceTimer);
    debounceTimer = window.setTimeout(() => {
      pending = false;
      try {
        enhance();
      } catch (err) {
        console.warn("[Unicorn Seller Insights+]", err);
      }
    }, DEBOUNCE_MS);
  }

  function hookHistory() {
    const wrap = (fn) =>
      function (...args) {
        const result = fn.apply(this, args);
        scheduleEnhance();
        RETRY_MS.forEach((ms) => window.setTimeout(scheduleEnhance, ms));
        return result;
      };
    try {
      history.pushState = wrap(history.pushState.bind(history));
      history.replaceState = wrap(history.replaceState.bind(history));
    } catch (err) {
      console.warn("[Unicorn Seller Insights+] history hook", err);
    }
  }

  function start() {
    if (window.__usiStarted) return;
    window.__usiStarted = true;

    observer = new MutationObserver(() => scheduleEnhance());
    observer.observe(document.documentElement, {
      childList: true,
      subtree: true,
    });

    hookHistory();
    window.addEventListener("popstate", scheduleEnhance);
    window.addEventListener("pageshow", scheduleEnhance);

    document.addEventListener(
      "click",
      (event) => {
        const t = event.target;
        if (!(t instanceof Element)) return;
        const interesting =
          t.closest(".collapse-title, .collapse, a, button, [role='tab']") ||
          /selling|insight/i.test(t.textContent || "");
        if (!interesting) return;
        window.setTimeout(scheduleEnhance, 50);
        window.setTimeout(scheduleEnhance, 400);
        window.setTimeout(scheduleEnhance, 1000);
      },
      true
    );

    RETRY_MS.forEach((ms) => window.setTimeout(scheduleEnhance, ms));
    window.setInterval(scheduleEnhance, 2000);
    scheduleEnhance();
  }

  start();
})();
