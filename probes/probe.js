/*
 * Orbs / Nitro source probe.
 *
 * Paste the whole file into Discord's DevTools console (Ctrl+Shift+I -> Console).
 * It writes orbs-probe.json to the Downloads folder and also copies the JSON to
 * the clipboard as a fallback.
 *
 * Only what the plugin needs is collected: store names, getter return values,
 * responses from a handful of candidate routes, and — for the Nitro half — the
 * subscription type/status/period end/plan ids. No payment details, no tokens,
 * no message content.
 */

(async () => {
    const { Flux, RestAPI, UserStore } = Vencord.Webpack.Common;
    const wreq = Vencord.Webpack.wreq;

    const out = {
        generatedAt: new Date().toISOString(),
        discord: { premiumType: null },
        stores: [],
        rest: [],
        sourceHits: { paths: [], storeNames: [] },
        nitro: null,
        errors: []
    };

    /** Shrink a value into something small and JSON-safe. */
    const safe = (value, depth = 0) => {
        if (value === null || value === undefined) return value ?? null;
        const type = typeof value;
        if (type === "number" || type === "boolean") return value;
        if (type === "string") return value.length > 200 ? value.slice(0, 200) + "…" : value;
        if (type === "function") return "[function]";
        if (depth >= 3) return "[deep]";
        if (Array.isArray(value)) return value.slice(0, 10).map(v => safe(v, depth + 1));
        if (type === "object") {
            const result = {};
            for (const key of Object.keys(value).slice(0, 25)) {
                try {
                    result[key] = safe(value[key], depth + 1);
                } catch (err) {
                    result[key] = "ERR: " + err.message;
                }
            }
            return result;
        }
        return String(value);
    };

    /* ---------------------------------------------------------- flux stores -- */

    try {
        const stores = Flux.Store.getAll();
        out.storeCount = stores.length;

        for (const store of stores) {
            let name = "";
            try {
                name = store.getName();
            } catch { /* some stores throw before init */ }

            let getters = [];
            try {
                getters = Object.getOwnPropertyNames(Object.getPrototypeOf(store)).filter(k => /^get/.test(k));
            } catch { /* exotic prototype */ }

            const nameHit = /orb/i.test(name);
            const getterHit = getters.some(g => /orb/i.test(g));
            if (!nameHit && !getterHit) continue;

            const entry = { name, matchedBy: nameHit ? "name" : "getter", results: {} };

            for (const getter of getters) {
                if (!nameHit && !/orb/i.test(getter)) continue;
                try {
                    entry.results[getter] = safe(store[getter]());
                } catch (err) {
                    entry.results[getter] = "ERR: " + err.message;
                }
            }

            out.stores.push(entry);
        }
    } catch (err) {
        out.errors.push("store scan: " + err.message);
    }

    /* ----------------------------------------------- webpack source scanning -- */

    try {
        const paths = new Set();
        const storeNames = new Set();

        for (const id in wreq.m) {
            let src = "";
            try {
                src = wreq.m[id].toString();
            } catch {
                continue;
            }
            if (!/orb/i.test(src)) continue;

            for (const match of src.match(/["'`][^"'`\s]{0,60}orbs?[^"'`\s]{0,60}["'`]/gi) ?? []) {
                const literal = match.slice(1, -1);
                if (literal.includes("/") || literal.includes("orbs")) paths.add(literal);
            }
            for (const match of src.match(/[A-Za-z]{0,20}Orbs?[A-Za-z]{0,20}Store/g) ?? []) {
                storeNames.add(match);
            }
        }

        out.sourceHits.paths = [...paths].slice(0, 120);
        out.sourceHits.storeNames = [...storeNames].slice(0, 40);
    } catch (err) {
        out.errors.push("source scan: " + err.message);
    }

    /* ------------------------------------------------------------ rest probe -- */

    const candidates = [
        "/users/@me/orbs",
        "/users/@me/orbs/balance",
        "/users/@me/quests/orbs",
        "/quests/@me/orbs",
        "/users/@me/billing/orbs",
        "/orbs/@me",
        "/users/@me/rewards/orbs"
    ];

    for (const url of candidates) {
        try {
            const res = await RestAPI.get({ url });
            out.rest.push({ url, status: res.status, body: safe(res.body) });
        } catch (err) {
            out.rest.push({
                url,
                status: err?.status ?? null,
                error: String(err?.body?.message ?? err?.message ?? err).slice(0, 120)
            });
        }
    }

    /* ----------------------------------------------------------------- nitro -- */

    try {
        out.discord.premiumType = UserStore.getCurrentUser()?.premiumType ?? null;

        const res = await RestAPI.get({ url: "/users/@me/billing/subscriptions" });
        out.nitro = {
            count: Array.isArray(res.body) ? res.body.length : 0,
            subscriptions: (res.body ?? []).map(sub => ({
                type: sub.type,
                status: sub.status,
                current_period_end: sub.current_period_end,
                current_period_start: sub.current_period_start,
                plan_ids: (sub.items ?? []).map(item => item.plan_id)
            }))
        };
    } catch (err) {
        out.nitro = { error: String(err?.body?.message ?? err?.message ?? err).slice(0, 200) };
    }

    /* ------------------------------------------------------------------ save -- */

    const json = JSON.stringify(out, null, 2);

    try {
        const anchor = document.createElement("a");
        anchor.href = URL.createObjectURL(new Blob([json], { type: "application/json" }));
        anchor.download = "orbs-probe.json";
        document.body.appendChild(anchor);
        anchor.click();
        anchor.remove();
    } catch (err) {
        console.error("[probe] download failed", err);
    }

    try {
        copy(json);
    } catch { /* copy() only exists in the console context */ }

    console.log("[probe] done —", json.length, "bytes;", out.stores.length, "orb store(s),",
        out.sourceHits.paths.length, "path literal(s)");
    return out;
})();
