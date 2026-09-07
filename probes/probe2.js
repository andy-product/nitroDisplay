/*
 * Orbs source probe, round 2.
 *
 * Round 1 showed the balance is not on a store called *Orb* and not behind any of
 * the guessed REST routes — it comes from a hook (`orbsBalanceHook`, `orbsBalance`,
 * `orbsCount`). This finds what that hook actually reads.
 *
 * Paste into Discord's DevTools console. It does three things:
 *   1. dumps source excerpts around every `orbsBalance` / `orbsCount` / `useOrbs` match
 *   2. lists every Flux store with an orb/balance/reward-ish method
 *   3. records API requests for 45 seconds while you click around
 *
 * AFTER pasting: click 任務 in the sidebar, then 商店, then let it sit. It saves
 * orbs-probe2.json to Downloads when the 45 seconds are up.
 */

(async () => {
    const { Flux, RestAPI } = Vencord.Webpack.Common;
    const wreq = Vencord.Webpack.wreq;

    const out = {
        generatedAt: new Date().toISOString(),
        excerpts: [],
        storeMethods: [],
        propsLookups: {},
        rest: [],
        network: [],
        errors: []
    };

    /* ------------------------------------------------- source code excerpts -- */

    try {
        const needle = /orbsBalance|orbsCount|useOrbs|getOrbs|orbBalance|orbCount/g;

        for (const id in wreq.m) {
            if (out.excerpts.length >= 25) break;

            let src = "";
            try {
                src = wreq.m[id].toString();
            } catch {
                continue;
            }

            needle.lastIndex = 0;
            const seen = new Set();

            let match;
            while ((match = needle.exec(src)) !== null && seen.size < 3) {
                const start = Math.max(0, match.index - 250);
                const excerpt = src.slice(start, match.index + 350);
                if (seen.has(match[0])) continue;
                seen.add(match[0]);
                out.excerpts.push({ moduleId: id, hit: match[0], excerpt });
            }
        }
    } catch (err) {
        out.errors.push("excerpt scan: " + err.message);
    }

    /* --------------------------------------------------- store method sweep -- */

    try {
        for (const store of Flux.Store.getAll()) {
            let name = "";
            try {
                name = store.getName();
            } catch { /* ignore */ }

            let methods = [];
            try {
                methods = Object.getOwnPropertyNames(Object.getPrototypeOf(store));
            } catch { /* ignore */ }

            const interesting = methods.filter(m => /orb|balance|reward|credit|currency/i.test(m));
            if (!interesting.length) continue;

            const entry = { name, methods: interesting, results: {} };
            for (const method of interesting) {
                if (!/^get|^use/.test(method)) continue;
                try {
                    const value = store[method]();
                    entry.results[method] = typeof value === "object" && value !== null
                        ? JSON.parse(JSON.stringify(value, (_, v) => typeof v === "bigint" ? String(v) : v)).toString?.() ?? Object.keys(value).slice(0, 15)
                        : value;
                } catch (err) {
                    entry.results[method] = "ERR: " + err.message;
                }
            }
            out.storeMethods.push(entry);
        }
    } catch (err) {
        out.errors.push("store sweep: " + err.message);
    }

    /* --------------------------------------------------- findByProps probes -- */

    for (const props of [
        ["getOrbsBalance"], ["getOrbBalance"], ["orbsBalance"], ["useOrbsBalance"],
        ["getBalance", "getOrbs"], ["fetchOrbs"], ["getOrbCount"]
    ]) {
        try {
            const found = Vencord.Webpack.findByProps(...props);
            out.propsLookups[props.join("+")] = found
                ? Object.keys(found).slice(0, 25)
                : null;
        } catch (err) {
            out.propsLookups[props.join("+")] = "ERR: " + err.message;
        }
    }

    /* ------------------------------------------------------ more rest routes -- */

    for (const url of ["/quests/@me", "/users/@me/quests", "/quests/@me/orb-balance", "/users/@me/entitlements/orbs"]) {
        try {
            const res = await RestAPI.get({ url });
            const body = res.body;
            out.rest.push({
                url,
                status: res.status,
                shape: Array.isArray(body)
                    ? `array(${body.length}) keys: ${Object.keys(body[0] ?? {}).slice(0, 20).join(",")}`
                    : Object.keys(body ?? {}).slice(0, 30),
                orbish: JSON.stringify(body ?? {}).match(/"[a-z_]*orb[a-z_]*":\s*[^,}]{0,40}/gi)?.slice(0, 10) ?? []
            });
        } catch (err) {
            out.rest.push({ url, status: err?.status ?? null, error: String(err?.body?.message ?? err?.message ?? err).slice(0, 120) });
        }
    }

    /* --------------------------------------------------- network recording -- */

    const record = url => {
        if (typeof url !== "string") return;
        if (!/orb|quest|reward/i.test(url)) return;
        const clean = url.split("?")[0];
        if (!out.network.includes(clean)) out.network.push(clean);
    };

    const originalOpen = XMLHttpRequest.prototype.open;
    const originalFetch = window.fetch;

    XMLHttpRequest.prototype.open = function (method, url, ...rest) {
        record(url);
        return originalOpen.call(this, method, url, ...rest);
    };
    window.fetch = function (input, ...rest) {
        record(typeof input === "string" ? input : input?.url);
        return originalFetch.call(this, input, ...rest);
    };

    console.log("[probe2] recording for 45s — click 任務 in the sidebar now, then 商店");

    await new Promise(resolve => setTimeout(resolve, 45_000));

    XMLHttpRequest.prototype.open = originalOpen;
    window.fetch = originalFetch;

    /* ------------------------------------------------------------------ save -- */

    const json = JSON.stringify(out, null, 2);

    try {
        const anchor = document.createElement("a");
        anchor.href = URL.createObjectURL(new Blob([json], { type: "application/json" }));
        anchor.download = "orbs-probe2.json";
        document.body.appendChild(anchor);
        anchor.click();
        anchor.remove();
    } catch (err) {
        console.error("[probe2] download failed", err);
    }

    console.log("[probe2] done —", json.length, "bytes;", out.excerpts.length, "excerpt(s),",
        out.storeMethods.length, "store(s),", out.network.length, "recorded URL(s)");
    return out;
})();
