"use client";

import { useEffect, useRef, useState } from "react";
import ShopperVoucherDashboard from "./ShopperVoucherDashboard";
import ConnectedShopBrowsePane, { ConnectedPagination } from "./ConnectedShopBrowsePane";
import { ClaimOfferAction } from "./ShopperClaimsClient";
import { inspectShopperReply } from "@/lib/retail-rewards/checkout-ui.mjs";
import { connectedRequest, connectedVoucherCard, connectedVoucherCards, connectedVoucherKey, connectedWalletCards, connectedSavingsPill } from "@/lib/retail-rewards/connected-voucher-ui.mjs";
import { shopperReadPath, shopperCouponSummary, shopperVoucherUsage } from "@/lib/retail-rewards/shopper-ui.mjs";
import { REWARD_CATEGORIES } from "@/lib/retail-rewards/offer-contracts.mjs";
import styles from "./connected-shopper.module.css";

const defaultTransport = (path, options) => fetch(path, options);
const emptyLocations = { locations: [], page: 1, hasMore: false };
const emptyShops = { shops: [], page: 1, hasMore: false };
const emptyWallet = { items: [], page: 1, hasMore: false, savedCount: 0 };
const initialBrowse = () => ({ step: "locations", location: null, category: null, locationSearch: "", shopSearch: "", voucherSearch: "", shopSlug: "" });
const unavailable = "We couldn’t load this right now. Please try again.";
const accessDeniedCodes = new Set(["UNAUTHENTICATED", "FORBIDDEN", "NOT_ENTITLED", "FEATURE_DISABLED"]);

// Keep weekday changes and exact offer expiries in sync without polling.
function useVoucherClock(enabled, nextExpiry) {
  const [, tick] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    let timer;
    function schedule() {
      if (document.hidden) return;
      const now = Date.now();
      const untilMinute = 60_000 - (now % 60_000);
      timer = setTimeout(update, Math.min(untilMinute, Math.max(0, nextExpiry - now)));
    }
    function update() {
      clearTimeout(timer);
      if (document.hidden) return;
      tick(value => value + 1);
      // Crossing the expiry changes nextExpiry on the following render.
      if (Date.now() < nextExpiry) schedule();
    }
    schedule();
    document.addEventListener("visibilitychange", update);
    return () => { clearTimeout(timer); document.removeEventListener("visibilitychange", update); };
  }, [enabled, nextExpiry]);
}

function CheckoutDialog({ checkout, expired, enableClaims, qrTestOnly, reviewOnly, transport, onClose }) {
  const panel = useRef(null), close = useRef(null);
  useEffect(() => {
    const previous = document.activeElement;
    close.current?.focus();
    const key = event => {
      if (event.key === "Escape") { event.preventDefault(); onClose(); }
      if (event.key !== "Tab") return;
      const nodes = [...(panel.current?.querySelectorAll('button:not(:disabled),a[href],input:not(:disabled),summary,[tabindex="0"]') || [])].filter(node => node.getClientRects().length);
      if (!nodes.length) { event.preventDefault(); panel.current?.focus(); return; }
      const first = nodes[0], last = nodes[nodes.length - 1];
      if (event.shiftKey && (document.activeElement === first || !panel.current?.contains(document.activeElement))) { event.preventDefault(); last.focus(); }
      if (!event.shiftKey && (document.activeElement === last || !panel.current?.contains(document.activeElement))) { event.preventDefault(); first.focus(); }
    };
    document.addEventListener("keydown", key);
    return () => { document.removeEventListener("keydown", key); previous?.isConnected && previous.focus(); };
  }, []);
  const { shop, offer } = checkout, summary = offer ? shopperCouponSummary(offer.terms) : null;
  const usage = offer ? shopperVoucherUsage(offer) : null;
  const checkoutEnabled = enableClaims && !expired && !(summary?.offDay ?? checkout.card.offDay);
  return <div className={styles.overlay}><section className={styles.dialog} role="dialog" aria-modal="true" aria-labelledby="connected-checkout-title" ref={panel} tabIndex={-1}><div className={styles.dialogTop}><div><small>{shop?.name || checkout.card.shopName}</small><h2 id="connected-checkout-title">{offer?.terms.title || (checkoutEnabled ? "Prepare your voucher" : "Voucher terms")}</h2></div><button type="button" ref={close} onClick={onClose} aria-label={checkoutEnabled ? "Close voucher checkout" : "Close voucher terms"}>Close</button></div>
    {checkout.loading && <p role="status">Checking the current offer and your uses…</p>}{checkout.error && <p className={styles.notice} role="alert">{checkout.error}</p>}
    {offer && <><p><strong>{summary.benefit}</strong> · {summary.spend}</p><p>{usage.label} · {summary.daily}</p><p>Valid {summary.starts} to {summary.ends} ({offer.terms.timezone}).</p>
      {summary.weekdays && <p className={styles.notice}>{summary.offDay && <strong>Not valid today. </strong>}Valid only on {summary.weekdays}.</p>}
      <details open={summary.offDay || (!qrTestOnly && !reviewOnly)}><summary>Terms and conditions</summary><p className={styles.terms}>{offer.terms.legalTerms}</p>{offer.terms.exclusions && <p className={styles.terms}><strong>Exclusions: </strong>{offer.terms.exclusions}</p>}<p>{summary.combinable}. {summary.pause}</p></details>
      {expired ? <p className={styles.notice} role="status">This offer has expired.</p> : usage.exhausted ? <p className={styles.notice}>You’ve used all your redemptions for this offer.</p> : checkoutEnabled ? <ClaimOfferAction qrTestOnly={qrTestOnly} reviewOnly={reviewOnly} key={`${shop.slug}:${offer.slug}:${offer.revision}:${qrTestOnly}:${reviewOnly}`} shopSlug={shop.slug} offer={offer} transport={transport} /> : !enableClaims && <p className={styles.notice}>Checkout is not available right now. You can still browse offers and save vouchers.</p>}
    </>}
  </section></div>;
}

/** Real same-origin shopper services. No fixture data or browser-stored wallet
 * is used here; saving does not issue a claim or record a redemption. */
export default function ConnectedShopperDashboard({ initialData, initialWallet = null, initialSavings = null, transport = defaultTransport, enableSignOut = false, enableClaims = false, qrTestOnly = false, reviewOnly = false, enableBilling = false, onNavigate, onSignOut }) {
  const [browse, setBrowse] = useState(initialBrowse), [locationsData, setLocationsData] = useState(initialData?.ok === true ? initialData : emptyLocations);
  const [shopsData, setShopsData] = useState(emptyShops), [shopData, setShopData] = useState(null);
  const [browseBusy, setBrowseBusy] = useState(false), [browseError, setBrowseError] = useState("");
  const [wallet, setWallet] = useState(initialWallet?.ok ? initialWallet : emptyWallet), [walletReady, setWalletReady] = useState(Boolean(initialWallet?.ok));
  const [walletBusy, setWalletBusy] = useState(false), [walletError, setWalletError] = useState("");
  const [walletChanging, setWalletChanging] = useState(false);
  const [savedStatus, setSavedStatus] = useState({}), [statusReady, setStatusReady] = useState(false);
  const [savings, setSavings] = useState(initialSavings), [checkout, setCheckout] = useState(null);
  const [signingOut, setSigningOut] = useState(false), [signedOut, setSignedOut] = useState(false), [accountError, setAccountError] = useState("");
  const [accessUnavailable, setAccessUnavailable] = useState(false), accessLost = useRef(false);
  const lanes = useRef(new Map()), alive = useRef(true), generation = useRef(0), saving = useRef(false), signingOutRef = useRef(false), retry = useRef(() => {});
  const browseRef = useRef(browse), walletRef = useRef(wallet), shopRef = useRef(shopData), statusRef = useRef(savedStatus), accountPanel = useRef(null);
  const activeShop = useRef(null), returnTimer = useRef(null);
  const refreshAfterSave = useRef(false), walletPage = useRef(wallet.page || 1);
  browseRef.current = browse; walletRef.current = wallet; shopRef.current = shopData; statusRef.current = savedStatus;
  function cancel(lane) { const previous = lanes.current.get(lane); previous?.controller.abort(); if (previous) clearTimeout(previous.timer); lanes.current.delete(lane); }
  function cancelAll() { clearTimeout(returnTimer.current); saving.current = false; refreshAfterSave.current = false; for (const lane of [...lanes.current.keys()]) cancel(lane); generation.current++; }
  function begin(lane) {
    cancel(lane); const controller = new AbortController(), epoch = generation.current;
    const entry = { controller, timer: setTimeout(() => controller.abort(), 15000) }; lanes.current.set(lane, entry);
    return { signal: controller.signal, current: () => alive.current && !accessLost.current && !signingOutRef.current && generation.current === epoch && lanes.current.get(lane) === entry,
      finish: () => { clearTimeout(entry.timer); if (lanes.current.get(lane) === entry) lanes.current.delete(lane); } };
  }
  const navigate = path => onNavigate ? onNavigate(path) : window.location.assign(path);
  function clearDeniedAccess(problem) {
    if (!accessDeniedCodes.has(problem?.code)) return false;
    // All private projections share one shopper authority. A revoked membership
    // must invalidate every lane, including a checkout child and late responses.
    accessLost.current = true; cancelAll(); setAccessUnavailable(true);
    setWallet(emptyWallet); setWalletReady(false); setWalletBusy(false); setWalletChanging(false); setWalletError("");
    setSavedStatus({}); setStatusReady(false); setSavings(null); setCheckout(null);
    setBrowse(initialBrowse()); setLocationsData(emptyLocations); setShopsData(emptyShops); setShopData(null); setBrowseBusy(false); setBrowseError("");
    setAccountError("Shopper access is no longer available. Please sign in again.");
    return true;
  }
  async function guardedCheckoutTransport(path, options) {
    const epoch = generation.current;
    const response = await transport(path, options);
    if (response?.status === 401 || response?.status === 403) {
      if (alive.current && !accessLost.current && !signingOutRef.current && generation.current === epoch) clearDeniedAccess({ code: response.status === 401 ? "UNAUTHENTICATED" : "FORBIDDEN" });
      return response;
    }
    const { value, reply } = await inspectShopperReply(response, options);
    if (alive.current && !accessLost.current && !signingOutRef.current && generation.current === epoch && value?.ok === false) clearDeniedAccess(value);
    return reply;
  }
  function setStatusRows(rows) {
    setSavedStatus(previous => { const next = { ...previous }; for (const row of rows) { const key = connectedVoucherKey(row.shopSlug, row.offerSlug); if (key) next[key] = row.savedId; } return next; });
  }
  async function refreshStatus(shop, offers, allowDuringSave = false) {
    if (accessLost.current || saving.current && !allowDuringSave || signingOutRef.current || signedOut) return;
    setStatusReady(false); const job = begin("status");
    try {
      const references = offers.map(offer => ({ shopSlug: shop.slug, offerSlug: offer.slug }));
      if (!references.length) { if (job.current()) setStatusReady(true); return; }
      const body = await connectedRequest(transport, "/api/rewards/saved-wallet/status", { method: "POST", body: { offers: references }, signal: job.signal });
      if (!job.current()) return;
      if (!Array.isArray(body.items) || body.items.length !== references.length || references.some(ref => !body.items.some(row => row.shopSlug === ref.shopSlug && row.offerSlug === ref.offerSlug))) throw new Error("Invalid saved status");
      setStatusRows(body.items); setStatusReady(true);
    } catch (problem) { if (job.current() && !clearDeniedAccess(problem)) setWalletError("Saved status is unavailable. Refresh your wallet before saving another voucher."); }
    finally { job.finish(); }
  }
  async function refreshWallet(page = walletPage.current, allowDuringSave = false, syncStatus = true) {
    if (accessLost.current || signingOutRef.current || signedOut || saving.current && !allowDuringSave) return;
    // A tab return can arrive before the newly selected page has rendered.
    walletPage.current = page;
    const job = begin("wallet"); setWalletBusy(true); setWalletError("");
    try {
      const body = await connectedRequest(transport, `/api/rewards/saved-wallet?page=${page}`, { signal: job.signal });
      if (!job.current()) return;
      if (!Array.isArray(body.items) || body.items.length > 25 || !Number.isSafeInteger(body.savedCount)) throw new Error("Invalid wallet");
      setWallet(body); setWalletReady(true);
      setStatusRows(body.items.filter(row => row.status === "AVAILABLE").map(row => ({ shopSlug: row.shop.slug, offerSlug: row.offer.slug, savedId: row.id })));
      if (syncStatus && !saving.current && shopRef.current) await refreshStatus(shopRef.current.shop, shopRef.current.offers);
    } catch (problem) { if (job.current() && !clearDeniedAccess(problem)) {
      setWalletError("Your saved wallet could not be refreshed. Please try again."); setWalletReady(false); setWallet(emptyWallet); setSavedStatus({}); setStatusReady(false);
    } }
    finally { if (job.current()) setWalletBusy(false); job.finish(); }
  }
  async function refreshSavings() {
    if (accessLost.current || signingOutRef.current || signedOut) return;
    const job = begin("savings");
    try { const body = await connectedRequest(transport, "/api/rewards/savings", { signal: job.signal }); if (job.current()) setSavings(body); }
    catch (problem) { if (job.current() && !clearDeniedAccess(problem)) setSavings(null); }
    finally { job.finish(); }
  }
  function refreshDashboard() {
    clearTimeout(returnTimer.current);
    if (!alive.current || accessLost.current || signingOutRef.current || signedOut) return;
    // Preserve the mutation's final status read. Multiple return events only
    // need one refresh after the saved entries and page have settled.
    if (saving.current) { refreshAfterSave.current = true; return; }
    // Bookmark status doesn't include uses. Read the shop page too, even for
    // unsaved vouchers. Only the server knows whether staff redeemed a code.
    const query = activeShop.current;
    if (query) readShop(query);
    refreshWallet(undefined, false, !query);
    refreshSavings();
  }
  function beginSave() {
    saving.current = true; setWalletChanging(true);
    cancel("wallet"); cancel("status"); setWalletBusy(false); setStatusReady(false);
    return begin("save");
  }
  function finishSave(job) {
    if (!job.current()) { job.finish(); return; }
    job.finish();
    saving.current = false; setWalletChanging(false);
    if (refreshAfterSave.current) {
      refreshAfterSave.current = false;
      refreshDashboard();
    }
  }
  useEffect(() => {
    alive.current = true; if (!initialWallet) refreshWallet(1); if (!initialSavings) refreshSavings();
    // A single tab return can trigger several browser events. Coalesce them
    // without polling or issuing another claim or checkout credential.
    const visible = () => {
      clearTimeout(returnTimer.current);
      if (!document.hidden) returnTimer.current = setTimeout(refreshDashboard, 50);
    };
    const restored = event => { if (event.persisted) visible(); };
    document.addEventListener("visibilitychange", visible);
    window.addEventListener("focus", visible);
    window.addEventListener("pageshow", restored);
    return () => {
      alive.current = false; cancelAll();
      document.removeEventListener("visibilitychange", visible);
      window.removeEventListener("focus", visible);
      window.removeEventListener("pageshow", restored);
    };
  }, []);
  useEffect(() => {
    const focusAccount = () => { if (window.location.hash === "#account") accountPanel.current?.focus(); };
    focusAccount(); window.addEventListener("hashchange", focusAccount);
    return () => window.removeEventListener("hashchange", focusAccount);
  }, []);
  useEffect(() => { if (accessUnavailable) accountPanel.current?.focus(); }, [accessUnavailable]);
  async function readBrowse(path, onSuccess, rerun, onFailure) {
    if (accessLost.current || signingOutRef.current || signedOut) return;
    retry.current = rerun; const job = begin("browse"); setBrowseBusy(true); setBrowseError("");
    try { const body = await connectedRequest(transport, path, { signal: job.signal }); if (job.current()) onSuccess(body); }
    catch (problem) { if (job.current() && !clearDeniedAccess(problem)) { onFailure?.(); setBrowseError(unavailable); } }
    finally { if (job.current()) setBrowseBusy(false); job.finish(); }
  }
  function resetShop() {
    activeShop.current = null; shopRef.current = null;
    cancel("status"); setStatusReady(false); setShopData(null);
  }
  function showLocations(query = "", page = 1) {
    if (typeof query !== "string") query = "";
    resetShop(); setShopsData(emptyShops); setLocationsData(emptyLocations);
    setBrowse({ ...initialBrowse(), locationSearch: query });
    return readBrowse(shopperReadPath("/api/rewards/discovery", { locations: true, search: query, page }), setLocationsData, () => showLocations(query, page));
  }
  function chooseLocation(location) { cancel("browse"); resetShop(); setBrowseBusy(false); setBrowseError(""); setShopsData(emptyShops); setBrowse({ ...initialBrowse(), step: "categories", location }); }
  function showCategories() { if (browseRef.current.location) chooseLocation(browseRef.current.location); else showLocations(); }
  function showShops(page = 1, search = browseRef.current.shopSearch, category = browseRef.current.category) {
    const location = browseRef.current.location; if (!location || category === null) return;
    resetShop(); setShopsData(emptyShops);
    setBrowse(current => ({ ...current, step: "shops", category, shopSearch: search, voucherSearch: "", shopSlug: "" }));
    return readBrowse(shopperReadPath("/api/rewards/discovery", { ...location, category, search, page }), setShopsData, () => showShops(page, search, category));
  }
  function chooseCategory(category) { if (category !== "" && !REWARD_CATEGORIES.some(row => row.value === category)) return; return showShops(1, "", category); }
  function openShop(slug, page = 1, search = "") {
    resetShop();
    setBrowse(current => ({ ...current, step: "shop", shopSlug: slug, voucherSearch: search }));
    return readShop({ shopSlug: slug, page, search });
  }
  function readShop(query) {
    // Reuse the submitted search and page, leaving any draft text untouched.
    // Navigation and automatic refresh share a lane so the latest request wins.
    cancel("status"); setStatusReady(false);
    return readBrowse(shopperReadPath("/api/rewards/discovery", query), body => {
      if (body.shop?.slug !== query.shopSlug || !Array.isArray(body.offers) || body.page !== query.page) throw new Error("Invalid shop page");
      activeShop.current = query; shopRef.current = body;
      setShopData(body); refreshStatus(body.shop, body.offers);
    }, () => readShop(query), resetShop);
  }
  const cards = connectedVoucherCards(shopData?.shop, shopData?.offers);
  const now = new Date();
  const walletCards = connectedWalletCards(wallet.items, now);
  const dialogDays = checkout?.offer?.terms?.eligibleWeekdays;
  const dialogEnd = Date.parse(checkout?.offer?.terms?.endsAt);
  const nextExpiry = Math.min(dialogEnd > now.getTime() ? dialogEnd : Infinity,
    ...walletCards.map(card => Date.parse(card.expiresAt)));
  useVoucherClock(!signingOut && !signedOut && !accessUnavailable &&
    (cards.some(card => card.weekdays) || Number.isFinite(nextExpiry) || dialogDays?.length < 7), nextExpiry);
  const savedIds = [...new Set([...Object.entries(savedStatus).filter(([, id]) => Boolean(id)).map(([key]) => key), ...walletCards.map(card => card.id)])];
  async function toggleSave(id) {
    if (accessLost.current || saving.current || signingOutRef.current || signedOut) return false;
    const card = [...cards, ...walletCards].find(row => row.id === id); if (!card) return false;
    const savedId = statusRef.current[id] || card.savedId;
    if (!savedId && !statusReady) return false;
    const job = beginSave();
    try {
      const body = await connectedRequest(transport, savedId ? `/api/rewards/saved-wallet/${encodeURIComponent(savedId)}` : "/api/rewards/saved-wallet", { method: savedId ? "DELETE" : "POST", body: savedId ? {} : { shopSlug: card.shopSlug, offerSlug: card.offerSlug }, signal: job.signal });
      if (!job.current()) return false;
      if (!savedId && !body.item?.id) throw new Error("Save unavailable");
      setSavedStatus(current => ({ ...current, [id]: savedId ? null : body.item.id }));
      setWallet(current => ({ ...current, items: savedId ? current.items.filter(item => item.id !== savedId) : current.items }));
      await refreshWallet(savedId && walletRef.current.items.length === 1 && walletRef.current.page > 1 ? walletRef.current.page - 1 : walletRef.current.page, true);
      if (job.current() && shopRef.current) await refreshStatus(shopRef.current.shop, shopRef.current.offers, true);
      return true;
    } catch (problem) { if (job.current() && !clearDeniedAccess(problem)) { setWalletError("That wallet change could not be confirmed. Refresh before trying again."); setStatusReady(false); } throw new Error("Wallet change unavailable"); }
    finally { finishSave(job); }
  }
  async function removeUnavailable(id) {
    if (accessLost.current || saving.current || signingOutRef.current) return;
    const job = beginSave();
    try { await connectedRequest(transport, `/api/rewards/saved-wallet/${encodeURIComponent(id)}`, { method: "DELETE", body: {}, signal: job.signal }); if (job.current()) { await refreshWallet(walletRef.current.page > 1 && walletRef.current.items.length === 1 ? walletRef.current.page - 1 : walletRef.current.page, true); if (shopRef.current) await refreshStatus(shopRef.current.shop, shopRef.current.offers, true); } }
    catch (problem) { if (job.current() && !clearDeniedAccess(problem)) setWalletError("That removal could not be confirmed. Refresh and try again."); }
    finally { finishSave(job); }
  }
  async function openRedeem(card) {
    if (accessLost.current || signingOutRef.current || signedOut) return;
    const job = begin("checkout"); setCheckout({ card, loading: true });
    try {
      const body = await connectedRequest(transport, shopperReadPath("/api/rewards/discovery", { shopSlug: card.shopSlug, offerSlug: card.offerSlug }), { signal: job.signal });
      if (!job.current()) return;
      if (body.shop?.slug !== card.shopSlug || body.offer?.slug !== card.offerSlug || !connectedVoucherCard(body.shop, body.offer)) throw new Error("Offer changed");
      setCheckout({ card, shop: body.shop, offer: body.offer, loading: false });
    } catch (problem) { if (job.current() && !clearDeniedAccess(problem)) setCheckout({ card, loading: false, error: "This voucher is not available right now. Close this window and refresh the shop or your wallet." }); }
    finally { job.finish(); }
  }
  function closeCheckout() { cancel("checkout"); setCheckout(null); refreshDashboard(); }
  async function signOut() {
    if (signingOutRef.current) return;
    signingOutRef.current = true; setSigningOut(true); setAccountError(""); cancelAll(); setCheckout(null); setBrowseBusy(false); setWalletBusy(false); setWalletChanging(false);
    const controller = new AbortController(), timer = setTimeout(() => controller.abort(), 15000);
    try {
      await connectedRequest(transport, "/api/rewards/auth/logout", { method: "POST", body: {}, signal: controller.signal });
      if (!alive.current) return;
      accessLost.current = true; resetShop();
      setWallet(emptyWallet); setSavedStatus({}); setShopsData(emptyShops); setLocationsData(emptyLocations); setSavings(null); setSignedOut(true);
      if (onSignOut) onSignOut(); else window.location.replace("/rewards/sign-in");
    } catch { if (alive.current) setAccountError("We couldn’t confirm sign-out. Please try again. Your shopper session may still be active."); }
    finally { clearTimeout(timer); signingOutRef.current = false; if (alive.current) setSigningOut(false); }
  }
  const actions = { locations: showLocations, categories: showCategories, chooseLocation, chooseCategory, shops: showShops, shop: openShop, field: (name, value) => setBrowse(current => ({ ...current, [name]: value })), retry: () => retry.current() };
  const accountActions = <section id="account" ref={accountPanel} tabIndex={-1} aria-label="Your Rewards account" className={styles.accountActions}><a href="/rewards/savings" onClick={event => { event.preventDefault(); navigate("/rewards/savings"); }}>My savings</a>{enableClaims && <a href="/rewards/wallet" onClick={event => { event.preventDefault(); navigate("/rewards/wallet"); }}>Issued vouchers & receipts</a>}{enableBilling === true && !accessUnavailable && !signingOut && !signedOut && <a href="/rewards/subscription" onClick={event => { event.preventDefault(); navigate("/rewards/subscription"); }}>Subscription test</a>}{enableSignOut && <button type="button" disabled={signingOut} onClick={signOut}>{signingOut ? "Signing out…" : "Sign out of Rewards"}</button>}{accountError && <p role="alert">{accountError}</p>}{accessUnavailable && <a href="/rewards/sign-in">Sign in to Rewards</a>}{walletError && <p role="alert">{walletError}</p>}</section>;
  const visibleSavedIds = new Set(walletCards.map(card => card.savedId));
  const unavailableItems = wallet.items.filter(item => !visibleSavedIds.has(item.id));
  const walletLocked = walletChanging || walletBusy || accessUnavailable || signingOut;
  const pagedWallet = wallet.hasMore || wallet.page > 1;
  const walletNotice = <>
    {walletChanging ? <p role="status">Updating your wallet…</p> : walletBusy && <p role="status">Refreshing your saved wallet…</p>}
    {walletReady && pagedWallet && <p className={styles.pageNote}>Page {wallet.page} · Search, sorting and Stack apply to this page.</p>}
  </>;
  const walletFooter = <>
    <div className={styles.walletControls}>
      <button type="button" disabled={walletLocked} onClick={refreshDashboard}>Refresh wallet</button>
    </div>
    {unavailableItems.length > 0 && <details className={styles.unavailable}>
      <summary>{unavailableItems.length} unavailable {unavailableItems.length === 1 ? "voucher" : "vouchers"}{pagedWallet ? " on this page" : ""}</summary>
      <p>These saved offers are no longer listed. Removing a favourite keeps your receipts and savings.</p>
      {unavailableItems.map((item, index) => {
        const date = Number.isFinite(Date.parse(item.savedAt)) && new Intl.DateTimeFormat("en-GB", {
          timeZone: "Europe/Malta", day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit"
        }).format(new Date(item.savedAt));
        return <div key={item.id} className={styles.savedRow}>
          <span>{date ? `Saved ${date} (Malta)` : `Saved entry ${index + 1}`}</span>
          <button type="button" aria-label={`Remove unavailable voucher ${index + 1}${date ? ", saved " + date : ""}`}
            disabled={walletLocked} onClick={() => removeUnavailable(item.id)}>Remove</button>
        </div>;
      })}
    </details>}
    <ConnectedPagination {...wallet} busy={walletLocked} label="Saved wallet" onPage={refreshWallet} />
  </>;
  if (signedOut) return <main><h1>Signed out of Rewards</h1><a href="/rewards/sign-in">Shopper sign-in</a></main>;
  return <ShopperVoucherDashboard detailsOnly={!enableClaims} qrTestOnly={qrTestOnly} reviewOnly={reviewOnly} cards={cards} walletCards={walletCards}
    walletState={{ ready: walletReady && !accessUnavailable, busy: walletBusy || walletChanging, accessUnavailable, unavailable: unavailableItems.length, paged: pagedWallet }}
    savedIds={savedIds} savedCount={walletReady ? wallet.savedCount : undefined} {...connectedSavingsPill(savings)} canSaveCard={card => !walletLocked && (Boolean(card.savedId) ? walletReady : statusReady)} onToggleSave={signingOut || accessUnavailable ? undefined : toggleSave} onRedeem={signingOut || accessUnavailable ? undefined : openRedeem} onSavings={() => navigate("/rewards/savings")} onViewChange={refreshDashboard} accountActions={accountActions} walletNotice={walletNotice} walletFooter={walletFooter} locationLabel={browse.location?.locality} onHome={showLocations} modalOpen={Boolean(checkout)} renderExplore={renderCard => <><ConnectedShopBrowsePane state={browse} locationsData={locationsData} shopsData={shopsData} shopData={shopData} cards={cards} busy={browseBusy || signingOut} error={browseError} actions={actions} renderCard={renderCard} />{browse.step === "shop" && cards.length > 0 && !statusReady && !walletError && <p role="status">Checking your saved wallet…</p>}</>}>
    {checkout && <CheckoutDialog expired={dialogEnd <= now.getTime()} qrTestOnly={qrTestOnly} reviewOnly={reviewOnly} checkout={checkout} enableClaims={enableClaims && !signingOut && !accessUnavailable} transport={guardedCheckoutTransport} onClose={closeCheckout} />}
  </ShopperVoucherDashboard>;
}
