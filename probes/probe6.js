/*
 * Nitro time probe, round 6 — how a fractional premium unit gets activated.
 *
 * The 3 days bought with Orbs sits unactivated (startsAt / endsAt null). This looks
 * for the code that starts it: the route, the Flux action, and whether the client
 * ever starts one on its own when the paid subscription runs out.
 *
 * Paste into Discord's DevTools console (Ctrl+Shift+I → Console). Source reading
 * only — it sends no requests at all and activates nothing.
 * Saves orbs-probe6.json to Downloads.
 */

(async () => {
    const { wreq } = Vencord.Webpack;

    const out = {
        generatedAt: new Date().toISOString(),
        routes: [],
        actionTypes: [],
        activationHits: [],
        autoHits: [],
        modules: {},
        errors: []
    };

    const excerpt = (src, index, before = 400, after = 700) =>
        src.slice(Math.max(0, index - before), index + after);

    try {
        const routeNeedle = /["`][^"`]{0,80}fractional[^"`]{0,80}["`]/gi;
        const actionNeedle = /"([A-Z_]*(?:FRACTIONAL|ACTIVATE)[A-Z_]*)"/g;
        // Activation: the call that turns a unit into a running one.
        const activateNeedle = /(activateFractional|fractional[-_a-zA-Z]*activate|activate[-_a-zA-Z]*fractional|unactivatedFractionalPremiumUnits)/gi;
        // Auto-application: anything deciding to start one without the user asking.
        const autoNeedle = /(autoActivate|auto_activate|shouldActivate|willActivate|autoApply|auto_apply)/gi;

        const routes = new Set();
        const actions = new Set();

        for (const id in wreq.m) {
            let src = "";
            try {
                src = wreq.m[id].toString();
            } catch {
                continue;
            }

            if (!/fractional/i.test(src) && !autoNeedle.test(src)) continue;

            routeNeedle.lastIndex = 0;
            let match;
            while ((match = routeNeedle.exec(src)) !== null && routes.size < 80) {
                const literal = match[0].slice(1, -1);
                if (literal.includes("/")) routes.add(literal);
            }

            actionNeedle.lastIndex = 0;
            while ((match = actionNeedle.exec(src)) !== null && actions.size < 60) actions.add(match[1]);

            activateNeedle.lastIndex = 0;
            if (out.activationHits.length < 14 && (match = activateNeedle.exec(src)) !== null) {
                out.activationHits.push({ moduleId: id, hit: match[0], excerpt: excerpt(src, match.index) });
            }

            autoNeedle.lastIndex = 0;
            if (out.autoHits.length < 10 && (match = autoNeedle.exec(src)) !== null) {
                out.autoHits.push({ moduleId: id, hit: match[0], excerpt: excerpt(src, match.index) });
            }
        }

        out.routes = [...routes];
        out.actionTypes = [...actions];
    } catch (err) {
        out.errors.push("scan: " + err.message);
    }

    // The hook the billing pages read fractional premium state from, plus its caller.
    for (const id of ["531260", "181774", "222707"]) {
        try {
            out.modules[id] = wreq.m[id]?.toString().slice(0, 12000) ?? null;
        } catch (err) {
            out.errors.push(`module ${id}: ` + err.message);
        }
    }

    const json = JSON.stringify(out, null, 2);

    try {
        const anchor = document.createElement("a");
        anchor.href = URL.createObjectURL(new Blob([json], { type: "application/json;charset=utf-8" }));
        anchor.download = "orbs-probe6.json";
        document.body.appendChild(anchor);
        anchor.click();
        anchor.remove();
    } catch (err) {
        console.log(json);
    }

    return "probe6 done — orbs-probe6.json saved to Downloads";
})();
