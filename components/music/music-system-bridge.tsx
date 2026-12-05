"use client";
import { useEffect, useRef } from "react";
import { useMusicPlayerOptional } from "@/lib/music-context";
import { getMusicControlBridge } from "@/lib/music-control-bridge";
import { useTrackLike } from "@/lib/music-like";
import { isAndroidApp } from "@/lib/android-runtime";
import { FloatSystem, type SystemMediaControl } from "@/lib/float-system";

/**
 * Mirrors the single in-app player to the operating system: the notification-shade
 * media card in the APK, and the Media Session API in browsers.
 */
export function MusicSystemBridge() {
    const player = useMusicPlayerOptional();
    const { liked, toggle } = useTrackLike();
    const track = player?.currentTrack && !player.floatDismissed ? player.currentTrack : null;
    const playing = Boolean(player?.isPlaying);
    const duration = player && player.duration > 0 ? player.duration : track?.duration || 0;
    const position = player?.currentTime || 0;

    const handler = useRef<(control: SystemMediaControl) => void>(() => {});
    handler.current = control => {
        const bridge = getMusicControlBridge();
        if (!player || !bridge) return;
        if (control.action === "play") bridge.resume();
        else if (control.action === "pause") bridge.pause();
        else if (control.action === "next") bridge.next();
        else if (control.action === "prev") bridge.prev();
        else if (control.action === "seek") bridge.seek(control.position || 0);
        else if (control.action === "like") void toggle();
        else { player.stop(); player.dismissFloat(); }
    };

    useEffect(() => {
        if (!isAndroidApp()) return;
        const listening = FloatSystem.addListener("mediaControl", control => handler.current(control));
        return () => { void listening.then(handle => handle.remove()).catch(() => undefined); };
    }, []);

    // Re-send on state changes and after seeks; the system advances the progress bar itself.
    const clock = useRef({ position: 0, at: 0 });
    const expected = clock.current.position + (playing ? (Date.now() - clock.current.at) / 1000 : 0);
    const jumped = Math.abs(position - expected) > 2;
    const seekRevision = useRef(0);
    if (jumped) { clock.current = { position, at: Date.now() }; seekRevision.current += 1; }

    useEffect(() => {
        clock.current = { position, at: Date.now() };
        if (isAndroidApp()) {
            if (!track) { void FloatSystem.stopMedia().catch(() => undefined); return; }
            void FloatSystem.updateMedia({
                title: track.title, artist: track.artist || "", coverUrl: track.coverUrl || "",
                duration, position, playing, liked,
            }).catch(error => console.warn("[media]", error));
            return;
        }
        const session = typeof navigator !== "undefined" ? navigator.mediaSession : undefined;
        if (!session) return;
        session.metadata = track ? new MediaMetadata({ title: track.title, artist: track.artist, artwork: track.coverUrl ? [{ src: track.coverUrl }] : [] }) : null;
        session.playbackState = track ? (playing ? "playing" : "paused") : "none";
        if (track && duration > 0) {
            try { session.setPositionState({ duration, position: Math.min(position, duration), playbackRate: 1 }); } catch { /* unsupported */ }
        }
        const actions: Array<[MediaSessionAction, SystemMediaControl["action"]]> = [["play", "play"], ["pause", "pause"], ["nexttrack", "next"], ["previoustrack", "prev"], ["seekto", "seek"], ["stop", "close"]];
        for (const [name, action] of actions) {
            try { session.setActionHandler(name, track ? details => handler.current({ action, position: details.seekTime }) : null); } catch { /* unsupported */ }
        }
        // position is intentionally sampled only when something else changes or after a seek.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [track?.id, track?.title, track?.artist, track?.coverUrl, playing, duration, liked, seekRevision.current]);

    return null;
}
