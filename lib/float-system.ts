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
    addListener(event: "mediaControl", listener: (control: SystemMediaControl) => void): Promise<PluginListenerHandle>;
}>("FloatSystem");
