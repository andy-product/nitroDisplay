/*
 * Nitro time probe, round 4.
 *
 * NitroDisplay now sums every Nitro subscription period it can see, and the badge
 * still reads 40 天 after 3 days were redeemed with Orbs — so the redeemed time is
 * not a second record in /users/@me/billing/subscriptions. This finds where it is:
 * a field on the existing subscription, a queued credit, or an unclaimed gift code.
 *
 * Paste into Discord's DevTools console (Ctrl+Shift+I → Console). Read-only: GET
 * requests only, no redeeming, no claiming. Saves orbs-probe4.json to Downloads.
 *
 * Payment source, gateway and address fields are stripped before saving.
 */

(async () => {
    const { Flux, RestAPI } = Vencord.Webpack.Common;
    const wreq = Vencord.Webpack.wreq;

    const out = {
        generatedAt: new Date().toISOString(),
        subscriptions: null,
        rest: [],
        stores: [],
        routeLiterals: [],
        excerpts: [],
        errors: []
    };

    /** Drop payment identifiers; keep everything else so no time field is missed. */
    const REDACT = /payment_source|payment_gateway|billing_address|invoice|tax|card|email|ip_address/i;

    const clean = (value, depth = 0) => {
        if (value === null || typeof value !== "object") return value;
        if (depth > 6) return "…";
        if (Array.isArray(value)) return value.slice(0, 20).map(v => clean(v, depth + 1));

        const copy = {};
        for (const [key, val] of Object.entries(value)) {
            copy[key] = REDACT.test(key) ? "[redacted]" : clean(val, depth + 1);
        }
        return copy;
    };

    const GET = async url => {
        try {
            const res = await RestAPI.get({ url, oldFormErrors: true });
            out.rest.push({ url, status: res.status, body: clean(res.body) });
        } catch (err) {
            out.rest.push({ url, status: err?.status ?? null, error: String(err?.body?.message ?? err?.message ?? err).slice(0, 200) });
        }
    };

    /* --------------------------------------- full subscription records, raw -- */

    try {
        const res = await RestAPI.get({ url: "/users/@me/billing/subscriptions" });
        const subs = Array.isArray(res.body) ? res.body : [];
        out.subscriptions = clean(subs);

        // Detail routes can carry fields the list omits.
        for (const sub of subs.slice(0, 5)) {
            if (sub?.id != null) await GET(`/users/@me/billing/subscriptions/${sub.id}`);
        }
    } catch (err) {
        out.errors.push("subscriptions: " + err.message);
    }

    /* ------------------------------------------- where else time could hide -- */

    const urls = [
        "/users/@me/entitlements/gifts",
        "/users/@me/outbound-promotions/codes",
        "/users/@me/billing/subscription-credits",
        "/users/@me/billing/premium-subscription-credits",
        "/users/@me/premium-credits",
        "/users/@me/virtual-currency/redemptions",
        "/users/@me/virtual-currency/history",
        "/users/@me/virtual-currency/skus",
        "/users/@me/rewards",
        "/users/@me/library",
        "/users/@me/billing/payments?limit=10"
    ];
    for (const url of urls) await GET(url);

    /* --------------------------------- stores that might hold redeemed time -- */

    try {
        for (const store of Flux.Store.getAll()) {
            let name = "";
            try {
                name = store.getName();
            } catch { /* ignore */ }

            if (!/premium|subscription|entitlement|gift|reward|credit|currency/i.test(name)) continue;

            let methods = [];
            try {
                methods = Object.getOwnPropertyNames(Object.getPrototypeOf(store));
            } catch { /* ignore */ }

            const getters = methods.filter(m => /^get|^has|^is/.test(m));
            const entry = { name, results: {} };

            for (const method of getters.slice(0, 20)) {
                try {
                    const value = store[method]();
                    if (value === undefined) continue;
                    entry.results[method] = clean(value, 4);
                } catch { /* needs arguments, skip */ }
            }

            if (Object.keys(entry.results).length) out.stores.push(entry);
        }
    } catch (err) {
        out.errors.push("store sweep: " + err.message);
    }

    /* -------------------------------------- route literals in the bundle -- */

    try {
        const routeNeedle = /["`][^"`]{0,60}(credit|redemption|redeem|gift-code|entitlement)[^"`]{0,60}["`]/gi;
        const timeNeedle = /(premium_credit|subscription_credit|additional_days|days_remaining|pending_premium|premium_days)/g;
        const routes = new Set();

        for (const id in wreq.m) {
            let src = "";
            try {
                src = wreq.m[id].toString();
            } catch {
                continue;
            }

            routeNeedle.lastIndex = 0;
            let match;
            while ((match = routeNeedle.exec(src)) !== null && routes.size < 60) {
                const literal = match[0].slice(1, -1);
                if (literal.includes("/")) routes.add(literal);
            }

            timeNeedle.lastIndex = 0;
            if (out.excerpts.length < 12 && (match = timeNeedle.exec(src)) !== null) {
                const start = Math.max(0, match.index - 250);
                out.excerpts.push({ moduleId: id, hit: match[0], excerpt: src.slice(start, match.index + 350) });
            }
        }

        out.routeLiterals = [...routes];
    } catch (err) {
        out.errors.push("literal scan: " + err.message);
    }

    /* ------------------------------------------------------------------ save -- */

    const json = JSON.stringify(out, null, 2);

    try {
        const anchor = document.createElement("a");
        anchor.href = URL.createObjectURL(new Blob([json], { type: "application/json" }));
        anchor.download = "orbs-probe4.json";
        document.body.appendChild(anchor);
        anchor.click();
        anchor.remove();
    } catch (err) {
        console.log(json);
    }

    return "probe4 done — orbs-probe4.json saved to Downloads";
})();
