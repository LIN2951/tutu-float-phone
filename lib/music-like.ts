"use client";
import { useCallback, useEffect, useState } from "react";
import { useMusicControlsOptional } from "./music-context";
import { getCloudSongLiked, setCloudSongLiked } from "./music-service";

// One shared state so the island, the orb, and the system media card always agree.
const cloud = new Map<string, boolean>();
const listeners = new Set<() => void>();
const pending = new Set<string>();
const emit = () => listeners.forEach(listener => listener());
const neteaseId = (trackId: string) => trackId.startsWith("netease_") ? Number(trackId.slice(8)) : 0;

export function useTrackLike() {
    const player = useMusicControlsOptional();
    const track = player?.currentTrack;
    const [, setVersion] = useState(0);
    const [message, setMessage] = useState("");

    useEffect(() => {
        const listener = () => setVersion(v => v + 1);
        listeners.add(listener);
        return () => { listeners.delete(listener); };
    }, []);

    useEffect(() => {
        setMessage("");
        const id = track?.id;
        if (!id || !neteaseId(id) || cloud.has(id)) return;
        void getCloudSongLiked(neteaseId(id)).then(value => {
            if (value !== null && !pending.has(id)) { cloud.set(id, value); emit(); }
        });
    }, [track?.id]);

    const liked = track ? cloud.get(track.id) ?? Boolean(track.liked) : false;

    const toggle = useCallback(async () => {
        if (!player || !track || pending.has(track.id)) return;
        const id = track.id;
        const next = !(cloud.get(id) ?? Boolean(track.liked));
        if (neteaseId(id)) {
            pending.add(id);
            const result = await setCloudSongLiked(neteaseId(id), next);
            pending.delete(id);
            setMessage(result.message);
            if (!result.ok) return;
            cloud.set(id, next);
        }
        player.setTrackLiked(id, next);
        emit();
    }, [player, track]);

    return { liked, toggle, message };
}
