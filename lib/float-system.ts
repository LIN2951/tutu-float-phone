import { registerPlugin, type PluginListenerHandle } from "@capacitor/core";

export type SystemMediaState = {
    title: string; artist: string; coverUrl: string;
    duration: number; position: number; playing: boolean; liked: boolean;
};
export type SystemMediaControl = { action: "play" | "pause" | "next" | "prev" | "like" | "seek" | "close"; position?: number };

export const FloatSystem = registerPlugin<{
    updateMedia(state: SystemMediaState): Promise<void>;
    stopMedia(): Promise<void>;
    setKeepAlive(options: { enabled: boolean }): Promise<void>;
    getKeepAlive(): Promise<{ enabled: boolean }>;
    showMessage(options: { sessionId: string; title: string; body: string; avatar: string }): Promise<void>;
    clearMessages(options: { sessionId?: string }): Promise<void>;
    openNotificationSettings(): Promise<void>;
    openBatterySettings(): Promise<void>;
    consumeNotificationOpen(): Promise<{ sessionId: string }>;
    addListener(event: "notificationOpen", listener: (data: { sessionId: string }) => void): Promise<PluginListenerHandle>;
    addListener(event: "mediaControl", listener: (control: SystemMediaControl) => void): Promise<PluginListenerHandle>;
}>("FloatSystem");
