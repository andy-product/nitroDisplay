/*
 * NitroDisplay — Vencord user plugin
 *
 * Shows the remaining days of Nitro next to the Nitro entry in the DM sidebar,
 * and the current Orbs balance next to the Shop entry.
 *
 * "Remaining days" is the paid subscription plus time bought with Orbs. Redeemed
 * time is not a subscription: it is an unactivated *fractional premium* entitlement
 * on EntitlementStore, holding only a sku id — the length lives in the sku slug
 * ("3-day-nitro-credit"), which has to be fetched from the store listing.
 *
 * Neither number has a documented API. Nitro comes from the billing subscriptions
 * endpoint. Orbs are held internally as a "virtual currency", so the balance lives
 * on VirtualCurrencyStore rather than anywhere named after Orbs.
 */

import "./style.css";

import { definePluginSettings } from "@api/Settings";
import { Logger } from "@utils/Logger";
import definePlugin, { OptionType } from "@utils/types";
import { findStoreLazy } from "@webpack";
import { FluxDispatcher, RestAPI, UserStore } from "@webpack/common";

const logger = new Logger("NitroDisplay");

const BADGE_CLASS = "vc-nd-badge";
const NITRO_CLASS = "vc-nd-nitro";
const ORBS_CLASS = "vc-nd-orbs";

const DAY_MS = 86_400_000;

/** Nitro / Nitro Basic / Nitro Classic plan ids, used to prefer the right subscription. */
const NITRO_PLAN_IDS = new Set([
    "511651880837840896", "511651885459963904", // Classic monthly / yearly
    "511651876987469824", "511651880837840897",
    "521846918637420545", "521847234246082599", // Nitro monthly / yearly
    "590665532894740483", "590665538238152709",
    "978380684370378762", "978380692553465866", // Basic monthly / yearly
    "1275417129743126562", "1275417281639387146"
]);

/** Refunded / revoked. Such a record can still carry a future period end, so it must not be counted. */
const SUBSCRIPTION_STATUS_INACTIVE = 3;
/** Premium (Nitro). Used when a record carries a plan id this plugin does not know. */
const SUBSCRIPTION_TYPE_PREMIUM = 1;

const VirtualCurrencyStore = findStoreLazy("VirtualCurrencyStore");
/** Holds the fractional premium units — Nitro time bought with Orbs, activated or not. */
const EntitlementStore = findStoreLazy("EntitlementStore");

/** Carries the sku behind a fractional premium unit. /store/skus/{id} answers 403. */
const SKU_LISTING_ENDPOINT = (skuId: string) => `/store/published-listings/skus/${skuId}`;

/** "3-day-nitro-credit", "3天 Nitro 點數" — the length is only in the sku's own text. */
const SKU_DAYS_PATTERNS = [/(\d+)\s*-?\s*day/i, /(\d+)\s*天/];

/** Dispatches after which the redeemed-time entitlements are worth re-reading. */
const ENTITLEMENT_ACTIONS = [
    "ENTITLEMENT_CREATE",
    "ENTITLEMENT_UPDATE",
    "ENTITLEMENT_DELETE"
] as const;

/** Fallback for when the store has not been populated yet. Responds with { balance }. */
const ORBS_ENDPOINT = "/users/@me/virtual-currency/balance";

/** Dispatches after which the balance is worth re-reading. */
const ORBS_ACTIONS = [
    "VIRTUAL_CURRENCY_BALANCE_FETCH_SUCCESS",
    "VIRTUAL_CURRENCY_BALANCE_UPDATE",
    "VIRTUAL_CURRENCY_REDEEM_SUCCESS"
] as const;

const settings = definePluginSettings({
    showNitro: {
        type: OptionType.BOOLEAN,
        description: "在 Nitro 旁邊顯示訂閱剩餘天數",
        default: true,
        onChange: () => void update()
    },
    showOrbs: {
        type: OptionType.BOOLEAN,
        description: "在商店旁邊顯示 Orbs 剩餘額度",
        default: true,
        onChange: () => void update()
    },
    nitroFormat: {
        type: OptionType.SELECT,
        description: "Nitro 天數格式",
        options: [
            { label: "40 天", value: "days", default: true },
            { label: "剩 40 天", value: "daysLong" },
            { label: "40 + 3 = 43 天（訂閱＋兌換額度）", value: "split" },
            { label: "10/16（到期日）", value: "date" }
        ],
        onChange: () => applyBadges()
    },
    combinePending: {
        type: OptionType.BOOLEAN,
        description: "把用 Orbs 兌換、尚未消耗的天數一起算進去",
        default: true,
        onChange: () => void update()
    },
    urgentThreshold: {
        type: OptionType.NUMBER,
        description: "剩餘天數低於此值時標紅（0 = 關閉）",
        default: 7,
        onChange: () => applyBadges()
    },
    inlinePlacement: {
        type: OptionType.BOOLEAN,
        description: "緊貼文字右側，而不是靠齊項目最右邊",
        default: false,
        onChange: () => applyBadges()
    },
    refreshMinutes: {
        type: OptionType.NUMBER,
        description: "資料重新抓取間隔（分鐘）",
        default: 15,
        onChange: () => restartTimer()
    }
});

let nitroEndMs: number | null = null;
let nitroDays: number | null = null;
let subscriptionDays = 0;
let pendingDays = 0;
let orbsBalance: number | null = null;

let observer: MutationObserver | null = null;
let timer: number | null = null;
let applyQueued = false;

/* ------------------------------------------------------------------ data -- */

/** Store values are Date-like wrappers; REST values are strings. */
function toMs(value: any): number | null {
    if (value == null) return null;
    if (typeof value === "number") return Number.isFinite(value) ? value : null;
    if (typeof value === "string") {
        const ms = Date.parse(value);
        return Number.isFinite(ms) ? ms : null;
    }
    if (typeof value.toDate === "function") return toMs(value.toDate());

    const ms = Number(value.valueOf?.());
    return Number.isFinite(ms) ? ms : null;
}

/** skuId -> days. A sku's length never changes, so one lookup per sku is enough. */
const skuDaysCache = new Map<string, number>();

async function fetchSkuDays(skuId: string): Promise<number> {
    if (skuId === "") return 0;

    const cached = skuDaysCache.get(skuId);
    if (cached !== undefined) return cached;

    let days = 0;
    try {
        const res = await RestAPI.get({ url: SKU_LISTING_ENDPOINT(skuId) });
        const sku = res.body?.sku ?? res.body;

        for (const text of [sku?.slug, sku?.name, res.body?.summary]) {
            if (typeof text !== "string") continue;

            const hit = SKU_DAYS_PATTERNS.map(re => re.exec(text)).find(Boolean);
            if (hit != null) {
                days = Number(hit[1]);
                break;
            }
        }

        if (days === 0) {
            // Do not cache a miss — the next refresh should try the sku again.
            logger.warn("no day count in sku", skuId, sku?.slug, sku?.name);
            return 0;
        }
    } catch (err) {
        logger.error("failed to read sku", skuId, err);
        return 0;
    }

    skuDaysCache.set(skuId, days);
    return days;
}

/**
 * Nitro time bought with Orbs. It arrives as a fractional premium entitlement that
 * carries no length of its own — only a sku id — until it is activated, at which
 * point it gets startsAt/endsAt and the paid subscription pauses behind it.
 */
async function fetchRedeemedDays(): Promise<number> {
    const unactivated: any[] = EntitlementStore?.getUnactivatedFractionalPremiumUnits?.() ?? [];
    const active: any[] = EntitlementStore?.getFractionalPremium?.() ?? [];

    logger.debug("fractional premium", { unactivated, active });

    const now = Date.now();
    const seen = new Set<string>();

    let days = 0;

    // The same unit can surface in both lists once it is activated, so it is counted once.
    for (const unit of [...active, ...unactivated]) {
        if (unit?.consumed === true || unit?.deleted === true) continue;

        const id = String(unit?.id ?? "");
        if (id !== "" && seen.has(id)) continue;
        if (id !== "") seen.add(id);

        const start = toMs(unit?.startsAt);
        const end = toMs(unit?.endsAt);

        // A unit that has been started carries its own window; count what is left of it.
        if (end !== null) {
            days += Math.ceil(Math.max(0, end - Math.max(start ?? now, now)) / DAY_MS);
            continue;
        }

        // Not started yet: no dates at all, only the sku, whose text holds the length.
        // A repeat purchase may arrive as a second unit or as a count on this one.
        const quantity = Number(unit?.quantity ?? unit?.amount ?? 1);
        days += await fetchSkuDays(String(unit?.skuId ?? "")) * (Number.isFinite(quantity) && quantity > 0 ? quantity : 1);
    }

    return days;
}

interface NitroTime {
    /** Latest subscription period end, used for the date format. Null with credits only. */
    endMs: number | null;
    /** Remaining days on the subscriptions themselves. */
    subscriptionDays: number;
    /** Days bought with Orbs, running or still waiting. */
    pendingDays: number;
}

const NO_NITRO: NitroTime = { endMs: null, subscriptionDays: 0, pendingDays: 0 };

function isNitroSubscription(sub: any): boolean {
    if (Array.isArray(sub?.items) && sub.items.some((item: any) => NITRO_PLAN_IDS.has(String(item?.plan_id)))) return true;
    if (Array.isArray(sub?.plan_ids) && sub.plan_ids.some((id: any) => NITRO_PLAN_IDS.has(String(id)))) return true;
    // Redeemed time can carry a plan id that is not in the list above.
    return sub?.type === SUBSCRIPTION_TYPE_PREMIUM;
}

async function fetchNitro(): Promise<NitroTime> {
    const user = UserStore.getCurrentUser();
    if (!user?.premiumType) return NO_NITRO;

    const combine = settings.store.combinePending;
    // Read first: an account can hold redeemed days with no billing subscription at all.
    const pendingDays = combine ? await fetchRedeemedDays() : 0;

    const res = await RestAPI.get({ url: "/users/@me/billing/subscriptions" });
    const subs: any[] = Array.isArray(res.body) ? res.body : [];
    logger.debug("billing subscriptions", subs);

    const now = Date.now();
    const seen = new Set<string>();

    let endMs: number | null = null;
    let latestOnlyMs = 0;
    let totalMs = 0;

    for (const sub of subs) {
        const id = String(sub?.id ?? "");
        if (id !== "" && seen.has(id)) continue;
        if (id !== "") seen.add(id);

        const end = Date.parse(sub?.current_period_end ?? "");
        if (!Number.isFinite(end) || end <= now) continue;
        if (sub?.status === SUBSCRIPTION_STATUS_INACTIVE) continue;
        if (!isNitroSubscription(sub)) continue;

        // A period that has not started yet — redeemed time queued behind the one
        // currently running — counts in full; a running period counts from now.
        const start = Date.parse(sub?.current_period_start ?? "");
        const from = Number.isFinite(start) ? Math.max(start, now) : now;

        totalMs += end - from;

        if (end > (endMs ?? 0)) {
            endMs = end;
            latestOnlyMs = end - now;
        }
    }

    if (endMs === null) return pendingDays > 0 ? { endMs: null, subscriptionDays: 0, pendingDays } : NO_NITRO;

    const ms = combine ? totalMs : latestOnlyMs;

    return { endMs, subscriptionDays: Math.max(0, Math.ceil(ms / DAY_MS)), pendingDays };
}

function readOrbsFromStore(): number | null {
    try {
        const balance = VirtualCurrencyStore?.getCurrentBalance?.();
        return typeof balance === "number" && Number.isFinite(balance) ? balance : null;
    } catch (err) {
        logger.debug("VirtualCurrencyStore unavailable", err);
        return null;
    }
}

async function fetchOrbs(): Promise<number | null> {
    const res = await RestAPI.get({ url: ORBS_ENDPOINT });
    const balance = res.body?.balance;
    return typeof balance === "number" && Number.isFinite(balance) ? balance : null;
}

async function update() {
    if (settings.store.showNitro) {
        try {
            const nitro = await fetchNitro();

            nitroEndMs = nitro.endMs;
            subscriptionDays = nitro.subscriptionDays;
            pendingDays = nitro.pendingDays;
            nitroDays = subscriptionDays + pendingDays > 0 ? subscriptionDays + pendingDays : null;
        } catch (err) {
            logger.error("failed to read the Nitro subscription", err);
            nitroEndMs = null;
            nitroDays = null;
            subscriptionDays = 0;
            pendingDays = 0;
        }
    } else {
        nitroEndMs = null;
        nitroDays = null;
        subscriptionDays = 0;
        pendingDays = 0;
    }

    if (settings.store.showOrbs) {
        try {
            orbsBalance = readOrbsFromStore() ?? await fetchOrbs();
        } catch (err) {
            logger.error("failed to read the Orbs balance", err);
            orbsBalance = null;
        }
    } else {
        orbsBalance = null;
    }

    applyBadges();
}

/** The store updates on its own; take the new value without a round trip. */
function onBalanceChanged() {
    const balance = readOrbsFromStore();
    if (balance === null || balance === orbsBalance) return;
    orbsBalance = balance;
    applyBadges();
}

/* -------------------------------------------------------------- rendering -- */

function formatNitro(): string | null {
    if (nitroDays === null) return null;

    const days = nitroDays;

    switch (settings.store.nitroFormat) {
        case "daysLong": return `剩 ${days} 天`;
        case "split": return pendingDays > 0 ? `${subscriptionDays} + ${pendingDays} = ${days} 天` : `${days} 天`;
        // Redeemed days have no date of their own, so the date is the subscription's.
        case "date": return nitroEndMs === null ? `${days} 天` : new Date(nitroEndMs).toLocaleDateString(undefined, { month: "2-digit", day: "2-digit" });
        default: return `${days} 天`;
    }
}

/** Hover text, so the split is readable whichever format is chosen. */
function nitroTooltip(): string | null {
    if (nitroDays === null) return null;
    if (pendingDays <= 0) return `Nitro 訂閱剩 ${subscriptionDays} 天`;
    if (subscriptionDays <= 0) return `Orbs 兌換剩 ${pendingDays} 天`;
    return `訂閱 ${subscriptionDays} 天 ＋ Orbs 兌換 ${pendingDays} 天 = ${nitroDays} 天`;
}

function formatOrbs(): string | null {
    if (orbsBalance === null) return null;
    return `${orbsBalance} 點`;
}

function sidebarRoot(): ParentNode {
    return document.querySelector('[class*="privateChannels"]')
        ?? document.querySelector('[class*="sidebar"]')
        ?? document;
}

function findLink(hrefRe: RegExp, textRe: RegExp): HTMLElement | null {
    const anchors = Array.from(sidebarRoot().querySelectorAll<HTMLAnchorElement>("a[href]"));

    let hrefOnly: HTMLAnchorElement | null = null;
    let textOnly: HTMLAnchorElement | null = null;

    for (const anchor of anchors) {
        const href = anchor.getAttribute("href") ?? "";
        const text = (anchor.textContent ?? "").trim();

        const hrefHit = hrefRe.test(href);
        const textHit = textRe.test(text);

        if (hrefHit && textHit) return anchor;
        if (hrefHit && !hrefOnly) hrefOnly = anchor;
        if (textHit && !textOnly) textOnly = anchor;
    }

    return hrefOnly ?? textOnly;
}

const findNitroLink = () => findLink(/^\/(store|nitro|premium)(\/|\?|$)/, /^nitro$/i);
const findShopLink = () => findLink(/^\/shop(\/|\?|$)/, /^(shop|商店|商城|ショップ|상점)$/i);

function setBadge(anchor: HTMLElement | null, cls: string, text: string | null, urgent = false, tooltip: string | null = null) {
    if (!anchor) return;

    let badge = anchor.querySelector<HTMLElement>(`.${BADGE_CLASS}.${cls}`);

    if (text === null) {
        badge?.remove();
        return;
    }

    if (!badge) {
        badge = document.createElement("span");
        anchor.appendChild(badge);
    }

    const className = [
        BADGE_CLASS,
        cls,
        settings.store.inlinePlacement ? "vc-nd-inline" : "",
        urgent ? "vc-nd-urgent" : ""
    ].filter(Boolean).join(" ");

    if (badge.className !== className) badge.className = className;
    if (badge.textContent !== text) badge.textContent = text;

    const title = tooltip ?? "";
    if (badge.title !== title) badge.title = title;
}

function applyBadges() {
    const nitroText = settings.store.showNitro ? formatNitro() : null;
    const orbsText = settings.store.showOrbs ? formatOrbs() : null;

    const threshold = settings.store.urgentThreshold;
    const urgent = nitroDays !== null && threshold > 0 && nitroDays < threshold;

    setBadge(findNitroLink(), NITRO_CLASS, nitroText, urgent, nitroTooltip());
    setBadge(findShopLink(), ORBS_CLASS, orbsText);
}

/** Discord re-renders the sidebar constantly, so re-apply on a throttle. */
function queueApply() {
    if (applyQueued) return;
    applyQueued = true;
    requestAnimationFrame(() => {
        applyQueued = false;
        applyBadges();
    });
}

function removeBadges() {
    document.querySelectorAll(`.${BADGE_CLASS}`).forEach(el => el.remove());
}

function restartTimer() {
    if (timer !== null) clearInterval(timer);
    const minutes = Math.max(1, settings.store.refreshMinutes || 15);
    timer = setInterval(() => void update(), minutes * 60_000) as unknown as number;
}

function onFocus() {
    void update();
}

/* ----------------------------------------------------------------- plugin -- */

export default definePlugin({
    name: "NitroDisplay",
    description: "在 Nitro 旁顯示訂閱剩餘天數，在商店旁顯示 Orbs 剩餘額度",
    authors: [{ name: "andy", id: 0n }],
    settings,

    start() {
        observer = new MutationObserver(queueApply);
        observer.observe(document.body, { childList: true, subtree: true });

        window.addEventListener("focus", onFocus);
        for (const action of ORBS_ACTIONS) FluxDispatcher.subscribe(action as any, onBalanceChanged);
        for (const action of ENTITLEMENT_ACTIONS) FluxDispatcher.subscribe(action as any, onFocus);

        restartTimer();
        void update();
    },

    stop() {
        observer?.disconnect();
        observer = null;

        window.removeEventListener("focus", onFocus);
        for (const action of ORBS_ACTIONS) FluxDispatcher.unsubscribe(action as any, onBalanceChanged);
        for (const action of ENTITLEMENT_ACTIONS) FluxDispatcher.unsubscribe(action as any, onFocus);

        if (timer !== null) clearInterval(timer);
        timer = null;

        removeBadges();
        nitroEndMs = null;
        nitroDays = null;
        subscriptionDays = 0;
        pendingDays = 0;
        orbsBalance = null;
    }
});
