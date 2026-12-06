"use client";
import { useEffect, useState } from "react";
import { kvGet, kvSet, registerKvMigration } from "./kv-db";

export type MusicFloatMode = "island" | "orb";
export type MusicFloatTheme = "black" | "white";
export type MusicFloatSettings = { mode: MusicFloatMode; theme: MusicFloatTheme; islandOff: boolean; orbOff: boolean };
export type DesktopLyricsState = { visible: boolean; locked: boolean };

const KEY = "music-float-settings-v1";
registerKvMigration(KEY);
const EVENT = "music-float-settings-change";
const LYRICS_EVENT = "music-desktop-lyrics-change";

export function loadMusicFloatSettings(): MusicFloatSettings {
    try {
        const parsed = JSON.parse(kvGet(KEY) || "{}") as Partial<MusicFloatSettings>;
        return { mode: parsed.mode === "orb" ? "orb" : "island", theme: parsed.theme === "white" ? "white" : "black", islandOff: parsed.islandOff === true, orbOff: parsed.orbOff === true };
    } catch {
        return { mode: "island", theme: "black", islandOff: false, orbOff: false };
    }
}

export function saveMusicFloatSettings(patch: Partial<MusicFloatSettings>): void {
    kvSet(KEY, JSON.stringify({ ...loadMusicFloatSettings(), ...patch }));
    window.dispatchEvent(new CustomEvent(EVENT));
}

export function useMusicFloatSettings(): MusicFloatSettings {
    const [settings, setSettings] = useState(loadMusicFloatSettings);
    useEffect(() => {
        const sync = () => setSettings(loadMusicFloatSettings());
        sync();
        window.addEventListener(EVENT, sync);
        return () => window.removeEventListener(EVENT, sync);
    }, []);
    return settings;
}

let lyrics: DesktopLyricsState = { visible: false, locked: false };
export function setDesktopLyrics(patch: Partial<DesktopLyricsState>): void {
    lyrics = { ...lyrics, ...patch };
    window.dispatchEvent(new CustomEvent(LYRICS_EVENT));
}
/** 词 button: show → (locked: unlock) → hide, so a locked overlay can always be recovered. */
export function toggleDesktopLyrics(): void {
    if (lyrics.visible && lyrics.locked) setDesktopLyrics({ locked: false });
    else setDesktopLyrics({ visible: !lyrics.visible, locked: false });
}
export function useDesktopLyricsState(): DesktopLyricsState {
    const [state, setState] = useState(lyrics);
    useEffect(() => {
        const sync = () => setState(lyrics);
        sync();
        window.addEventListener(LYRICS_EVENT, sync);
        return () => window.removeEventListener(LYRICS_EVENT, sync);
    }, []);
    return state;
}
