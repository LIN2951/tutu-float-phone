import { FloatSystem } from "./float-system";
import { showNativeMessage } from "./android-notifications";
import { isNotificationEnabled } from "./browser-notification";
import { isAndroidApp } from "./android-runtime";

const avatars = new Map<string, Promise<string>>();

/** Shrinks an avatar to a small data URL; falls back to the original address for the native side to fetch. */
function smallAvatar(source: string): Promise<string> {
    if (!source) return Promise.resolve("");
    let result = avatars.get(source);
    if (!result) {
        result = new Promise<string>(resolve => {
            const fallback = () => resolve(/^https?:/.test(source) ? source : "");
            const image = new Image();
            image.crossOrigin = "anonymous";
            const timer = window.setTimeout(fallback, 1500);
            image.onload = () => {
                window.clearTimeout(timer);
                try {
                    const side = Math.min(image.naturalWidth, image.naturalHeight);
                    const canvas = document.createElement("canvas");
                    canvas.width = canvas.height = 160;
                    canvas.getContext("2d")!.drawImage(image, (image.naturalWidth - side) / 2, (image.naturalHeight - side) / 2, side, side, 0, 0, 160, 160);
                    resolve(canvas.toDataURL("image/png"));
                } catch { fallback(); }
            };
            image.onerror = () => { window.clearTimeout(timer); fallback(); };
            image.src = source;
        });
        if (avatars.size > 40) avatars.clear();
        avatars.set(source, result);
    }
    return result;
}

let queue: Promise<unknown> = Promise.resolve();

/** Posts one system notification per chat message, in arrival order. */
export function postChatNotification(message: { sessionId: string; title: string; body: string; avatar?: string | null }, force = false): void {
    if (!isAndroidApp() || (!force && !isNotificationEnabled())) return;
    queue = queue.then(async () => {
        const avatar = await smallAvatar(message.avatar || "");
        try {
            await FloatSystem.showMessage({ sessionId: message.sessionId, title: message.title, body: message.body, avatar });
        } catch {
            await showNativeMessage(message.title, message.body); // APKs older than this feature
        }
    }).catch(error => console.warn("[notify]", error));
}

export function clearChatNotifications(sessionId: string): void {
    if (isAndroidApp()) void FloatSystem.clearMessages({ sessionId }).catch(() => undefined);
}
