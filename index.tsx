/*
 * NitroDisplay — Vencord user plugin
 *
 * Shows the remaining days of the current Nitro subscription next to the Nitro
 * entry in the DM sidebar, and the current Orbs balance next to the Shop entry.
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

const SUBSCRIPTION_STATUS_ACTIVE = 1;

const VirtualCurrencyStore = findStoreLazy("VirtualCurrencyStore");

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
            { label: "10/16（到期日）", value: "date" }
        ],
        onChange: () => applyBadges()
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
let orbsBalance: number | null = null;

let observer: MutationObserver | null = null;
let timer: number | null = null;
let applyQueued = false;

/* ------------------------------------------------------------------ data -- */

async function fetchNitroEnd(): Promise<number | null> {
    const user = UserStore.getCurrentUser();
    if (!user?.premiumType) return null;

    const res = await RestAPI.get({ url: "/users/@me/billing/subscriptions" });
    const subs: any[] = Array.isArray(res.body) ? res.body : [];

    let preferred: number | null = null;
    let fallback: number | null = null;

    for (const sub of subs) {
        const end = Date.parse(sub?.current_period_end ?? "");
        if (!Number.isFinite(end) || end <= Date.now()) continue;

        const isNitro = Array.isArray(sub.items) && sub.items.some((item: any) => NITRO_PLAN_IDS.has(String(item?.plan_id)));
        const isActive = sub?.status === SUBSCRIPTION_STATUS_ACTIVE;

        if (isNitro && isActive) preferred = Math.max(preferred ?? 0, end);
        else fallback = Math.max(fallback ?? 0, end);
    }

    return preferred ?? fallback;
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
            nitroEndMs = await fetchNitroEnd();
        } catch (err) {
            logger.error("failed to read the Nitro subscription", err);
            nitroEndMs = null;
        }
    } else {
        nitroEndMs = null;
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
    if (nitroEndMs === null) return null;

    const days = Math.max(0, Math.ceil((nitroEndMs - Date.now()) / DAY_MS));

    switch (settings.store.nitroFormat) {
        case "daysLong": return `剩 ${days} 天`;
        case "date": return new Date(nitroEndMs).toLocaleDateString(undefined, { month: "2-digit", day: "2-digit" });
        default: return `${days} 天`;
    }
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

function setBadge(anchor: HTMLElement | null, cls: string, text: string | null, urgent = false) {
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
}

function applyBadges() {
    const nitroText = settings.store.showNitro ? formatNitro() : null;
    const orbsText = settings.store.showOrbs ? formatOrbs() : null;

    const threshold = settings.store.urgentThreshold;
    const urgent = nitroEndMs !== null && threshold > 0
        && (nitroEndMs - Date.now()) / DAY_MS < threshold;

    setBadge(findNitroLink(), NITRO_CLASS, nitroText, urgent);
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

        restartTimer();
        void update();
    },

    stop() {
        observer?.disconnect();
        observer = null;

        window.removeEventListener("focus", onFocus);
        for (const action of ORBS_ACTIONS) FluxDispatcher.unsubscribe(action as any, onBalanceChanged);

        if (timer !== null) clearInterval(timer);
        timer = null;

        removeBadges();
        nitroEndMs = null;
        orbsBalance = null;
    }
});
