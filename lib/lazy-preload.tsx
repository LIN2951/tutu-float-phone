"use client";
import { lazy, useState, type ComponentType } from "react";

/**
 * React.lazy that can be warmed ahead of time. Once a chunk has been loaded the
 * component renders synchronously, so opening it never shows a Suspense fallback.
 */
const warmers: Array<() => Promise<unknown>> = [];

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function lazyPreload<C extends ComponentType<any>>(factory: () => Promise<{ default: C }>): C {
    let loaded: C | null = null;
    let pending: Promise<{ default: C }> | null = null;
    const load = () => pending ??= factory().then(
        module => { loaded = module.default; return module; },
        error => { pending = null; throw error; },
    );
    const Deferred = lazy(load);
    warmers.push(load);
    // Pick the implementation once per mount so a late load never remounts the app.
    const Preloadable = (props: Record<string, unknown>) => {
        const [Component] = useState<ComponentType<Record<string, unknown>>>(
            () => (loaded ?? Deferred) as unknown as ComponentType<Record<string, unknown>>,
        );
        return <Component {...props} />;
    };
    return Preloadable as unknown as C;
}

let warming = false;
/** Load every registered chunk one at a time, yielding between them so touches stay responsive. */
export function preloadLazyApps(gapMs = 60): () => void {
    if (warming) return () => {};
    warming = true;
    let cancelled = false;
    let index = 0;
    const step = () => {
        if (cancelled || index >= warmers.length) return;
        const load = warmers[index++];
        void load().catch(() => undefined).finally(() => {
            window.setTimeout(() => window.requestIdleCallback ? window.requestIdleCallback(step, { timeout: 500 }) : step(), gapMs);
        });
    };
    const timer = window.setTimeout(step, 900);
    return () => { cancelled = true; warming = false; window.clearTimeout(timer); };
}
