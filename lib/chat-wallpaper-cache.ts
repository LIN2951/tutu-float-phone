// Chat wallpapers live in IndexedDB. Resolving one on every room open leaves a blank frame,
// so decoded wallpapers are kept in memory and warmed before the user taps a chat.
const resolved = new Map<string, string>();
const pending = new Map<string, Promise<string | null>>();

export function isInlineChatImage(ref: string): boolean {
    return /^(data:|https?:|blob:)/i.test(ref);
}

/** Synchronous lookup: the usable URL when it is already known, else null. */
export function getCachedChatImage(ref: string | null | undefined): string | null {
    if (!ref) return null;
    if (isInlineChatImage(ref)) return ref;
    return resolved.get(ref) ?? null;
}

export function preloadChatImage(ref: string | null | undefined): Promise<string | null> {
    if (!ref) return Promise.resolve(null);
    const known = getCachedChatImage(ref);
    if (known) return Promise.resolve(known);
    const running = pending.get(ref);
    if (running) return running;
    const task = import("./chat-asset-storage")
        .then(({ getChatImageFromIndexedDB }) => getChatImageFromIndexedDB(ref))
        .then(async url => {
            if (!url) return null;
            try {
                const image = new Image();
                image.src = url;
                await image.decode();
            } catch { /* decode is only a warm-up */ }
            resolved.set(ref, url);
            return url;
        })
        .catch(() => null)
        .finally(() => { pending.delete(ref); });
    pending.set(ref, task);
    return task;
}

export function forgetChatImage(ref: string): void {
    resolved.delete(ref);
}
