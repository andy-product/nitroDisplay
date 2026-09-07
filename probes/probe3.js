/*
 * Orbs source probe, round 3 — final.
 *
 * Round 2 identified VirtualCurrencyStore (getCurrentBalance / handleBalanceFetch*)
 * as the holder of the Orbs balance. It currently returns null because nothing has
 * fetched it yet. This finds the route and the action that fill it.
 *
 * Paste into Discord's DevTools console. Fully automatic — no clicking needed.
 * Saves orbs-probe3.json to Downloads after about 20 seconds.
 */

(async () => {
    const { Flux, RestAPI, FluxDispatcher } = Vencord.Webpack.Common;
    const wreq = Vencord.Webpack.wreq;

    const out = {
        generatedAt: new Date().toISOString(),
        literals: { paths: [], actionTypes: [] },
        excerpts: [],
        exports: [],
        storeBefore: null,
        storeAfter: null,
        rest: [],
        errors: []
    };

    const store = Flux.Store.getAll().find(s => {
        try {
            return s.getName() === "VirtualCurrencyStore";
        } catch {
            return false;
        }
    });

    const readStore = () => {
        if (!store) return "VirtualCurrencyStore not found";
        const snapshot = {};
        for (const key of ["getCurrentBalance", "balance", "isFetchingBalance", "fetchBalanceError"]) {
            try {
                const value = store[key];
                snapshot[key] = typeof value === "function" ? value.call(store) : value;
            } catch (err) {
                snapshot[key] = "ERR: " + err.message;
            }
        }
        return snapshot;
    };

    out.storeBefore = readStore();

    /* ------------------------------------------------- literals + excerpts -- */

    try {
        const paths = new Set();
        const actionTypes = new Set();

        for (const id in wreq.m) {
            let src = "";
            try {
                src = wreq.m[id].toString();
            } catch {
                continue;
            }
            if (!/virtual-currency|virtualCurrency|VIRTUAL_CURRENCY/.test(src)) continue;

            for (const match of src.match(/["'`][^"'`\s]{0,80}virtual-currency[^"'`\s]{0,80}["'`]/gi) ?? []) {
                paths.add(match.slice(1, -1));
            }
            for (const match of src.match(/["'`]VIRTUAL_CURRENCY[A-Z_]{0,60}["'`]/g) ?? []) {
                actionTypes.add(match.slice(1, -1));
            }

            if (out.excerpts.length < 12) {
                const hit = src.search(/virtual-currency|VIRTUAL_CURRENCY_BALANCE/);
                if (hit !== -1) {
                    out.excerpts.push({
                        moduleId: id,
                        excerpt: src.slice(Math.max(0, hit - 400), hit + 500)
                    });
                }
            }
        }

        out.literals.paths = [...paths];
        out.literals.actionTypes = [...actionTypes];
    } catch (err) {
        out.errors.push("literal scan: " + err.message);
    }

    /* ------------------------------------------ modules exporting a fetcher -- */

    try {
        for (const id in wreq.c) {
            const exports = wreq.c[id]?.exports;
            if (!exports || typeof exports !== "object") continue;

            let keys = [];
            try {
                keys = Object.keys(exports);
            } catch {
                continue;
            }

            const hits = keys.filter(k => /virtualcurrency|orbbalance|orbsbalance|fetchbalance/i.test(k));
            if (hits.length) out.exports.push({ moduleId: id, keys: hits });
        }
    } catch (err) {
        out.errors.push("export scan: " + err.message);
    }

    /* ------------------------------------------ try every route we found -- */

    const candidates = new Set([
        "/users/@me/virtual-currency/balance",
        "/users/@me/virtual-currency",
        "/virtual-currency/@me/balance"
    ]);
    for (const literal of out.literals.paths) {
        if (literal.startsWith("/")) candidates.add(literal.replace(/\{[^}]*\}/g, "@me"));
    }

    for (const url of candidates) {
        try {
            const res = await RestAPI.get({ url });
            out.rest.push({ url, status: res.status, body: res.body });
        } catch (err) {
            out.rest.push({
                url,
                status: err?.status ?? null,
                error: String(err?.body?.message ?? err?.message ?? err).slice(0, 120)
            });
        }
    }

    /* ------------------------------------------ nudge the store, then re-read -- */

    for (const type of out.literals.actionTypes) {
        if (!/FETCH$|FETCH_START$/.test(type)) continue;
        try {
            FluxDispatcher.dispatch({ type });
            out.dispatched = type;
            break;
        } catch (err) {
            out.errors.push("dispatch " + type + ": " + err.message);
        }
    }

    await new Promise(resolve => setTimeout(resolve, 4000));
    out.storeAfter = readStore();

    /* ------------------------------------------------------------------ save -- */

    const json = JSON.stringify(out, null, 2);

    try {
        const anchor = document.createElement("a");
        anchor.href = URL.createObjectURL(new Blob([json], { type: "application/json" }));
        anchor.download = "orbs-probe3.json";
        document.body.appendChild(anchor);
        anchor.click();
        anchor.remove();
    } catch (err) {
        console.error("[probe3] download failed", err);
    }

    console.log("[probe3] done —", out.literals.paths.length, "path literal(s),",
        out.literals.actionTypes.length, "action type(s),", out.rest.length, "route(s) tried");
    return out;
})();
