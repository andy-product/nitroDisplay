/*
 * Nitro time probe, round 5 — where the redeemed days are, and how long they are.
 *
 * Round 4 found them: the 3 days bought with Orbs is an *unactivated fractional
 * premium* entitlement, sitting on EntitlementStore.getUnactivatedFractionalPremiumUnits().
 * The unit itself carries no duration (startsAt / endsAt are null) — only a skuId.
 * This finds what turns that skuId into "3 days".
 *
 * Paste into Discord's DevTools console (Ctrl+Shift+I → Console). Read-only: GET
 * requests only, nothing is activated or consumed. Saves orbs-probe5.json to Downloads.
 */

(async () => {
    const { Flux, RestAPI } = Vencord.Webpack.Common;
    const wreq = Vencord.Webpack.wreq;

    const out = {
        generatedAt: new Date().toISOString(),
        units: [],
        skus: [],
        rest: [],
        stores: [],
        actionTypes: [],
        excerpts: [],
        errors: []
    };

    const clean = (value, depth = 0) => {
        if (value === null || typeof value !== "object") return value;
        if (depth > 6) return "…";
        if (Array.isArray(value)) return value.slice(0, 20).map(v => clean(v, depth + 1));

        const copy = {};
        for (const [key, val] of Object.entries(value)) {
            copy[key] = /payment_source|payment_gateway|invoice|card|email/i.test(key) ? "[redacted]" : clean(val, depth + 1);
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

    const findStore = name => Flux.Store.getAll().find(store => {
        try {
            return store.getName() === name;
        } catch {
            return false;
        }
    });

    /* ------------------------------------------- the entitlements themselves -- */

    const skuIds = new Set();

    try {
        const entitlements = findStore("EntitlementStore");
        const units = entitlements?.getUnactivatedFractionalPremiumUnits?.() ?? [];
        out.units = clean(units);
        for (const unit of units) if (unit?.skuId != null) skuIds.add(String(unit.skuId));

        out.stores.push({
            name: "EntitlementStore",
            fractionalPremium: clean(entitlements?.getFractionalPremium?.()),
            isFractionalPremiumActive: entitlements?.isFractionalPremiumActive?.()
        });
    } catch (err) {
        out.errors.push("entitlements: " + err.message);
    }

    /* ------------------------------------ the sku, which should carry the 3 -- */

    for (const skuId of skuIds) {
        await GET(`/store/skus/${skuId}`);
        await GET(`/store/published-listings/skus/${skuId}`);
        await GET(`/store/skus/${skuId}/subscription-plans`);
    }

    // Whatever the client already cached for that sku.
    try {
        for (const store of Flux.Store.getAll()) {
            let name = "";
            try {
                name = store.getName();
            } catch { /* ignore */ }

            if (!/sku|listing|storefront|program|reward/i.test(name)) continue;

            const entry = { name, results: {} };
            let methods = [];
            try {
                methods = Object.getOwnPropertyNames(Object.getPrototypeOf(store));
            } catch { /* ignore */ }

            for (const method of methods.filter(m => /^get|^has|^is/.test(m)).slice(0, 25)) {
                // Try the sku ids as an argument too — most getters are keyed by sku.
                for (const args of [[], ...[...skuIds].map(id => [id])]) {
                    try {
                        const value = store[method](...args);
                        if (value === undefined || value === null) continue;
                        entry.results[method + (args.length ? `(${args[0]})` : "")] = clean(value, 4);
                    } catch { /* ignore */ }
                }
            }

            if (Object.keys(entry.results).length) out.skus.push(entry);
        }
    } catch (err) {
        out.errors.push("sku store sweep: " + err.message);
    }

    /* --------------------------------- how the client turns units into days -- */

    try {
        const needle = /[Ff]ractionalPremium|fractional_premium|FRACTIONAL_PREMIUM/g;
        const actionNeedle = /"([A-Z_]*FRACTIONAL[A-Z_]*)"/g;
        const actions = new Set();

        for (const id in wreq.m) {
            let src = "";
            try {
                src = wreq.m[id].toString();
            } catch {
                continue;
            }

            actionNeedle.lastIndex = 0;
            let match;
            while ((match = actionNeedle.exec(src)) !== null && actions.size < 40) actions.add(match[1]);

            if (out.excerpts.length >= 16) continue;

            needle.lastIndex = 0;
            const seen = new Set();
            while ((match = needle.exec(src)) !== null && seen.size < 2) {
                if (seen.has(match[0])) continue;
                seen.add(match[0]);
                const start = Math.max(0, match.index - 400);
                out.excerpts.push({ moduleId: id, hit: match[0], excerpt: src.slice(start, match.index + 600) });
            }
        }

        out.actionTypes = [...actions];
    } catch (err) {
        out.errors.push("literal scan: " + err.message);
    }

    /* ------------------------------------------------------------------ save -- */

    const json = JSON.stringify(out, null, 2);

    try {
        const anchor = document.createElement("a");
        anchor.href = URL.createObjectURL(new Blob([json], { type: "application/json;charset=utf-8" }));
        anchor.download = "orbs-probe5.json";
        document.body.appendChild(anchor);
        anchor.click();
        anchor.remove();
    } catch (err) {
        console.log(json);
    }

    return "probe5 done — orbs-probe5.json saved to Downloads";
})();
