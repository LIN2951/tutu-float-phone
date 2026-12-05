"use client";
import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { useMusicPlayerOptional } from "@/lib/music-context";
import { setDesktopLyrics, useDesktopLyricsState } from "@/lib/music-float-settings";
import { getNeteaseLyrics } from "@/lib/music-service";
import { parseLrc } from "@/lib/lrc";
import { kvGet, kvSet, registerKvMigration } from "@/lib/kv-db";

const KEY = "music-desktop-lyrics-v1";
registerKvMigration(KEY);
const COLORS = ["#ffffff", "#111111", "#ffe066", "#8ef0b0", "#8fd0ff", "#ff9ec4"];
type Look = { y: number; size: number; color: string };
const loadLook = (): Look => {
    try { return { y: 120, size: 18, color: COLORS[0], ...JSON.parse(kvGet(KEY) || "{}") }; }
    catch { return { y: 120, size: 18, color: COLORS[0] }; }
};

export default function MusicDesktopLyrics({ hidden }: { hidden?: boolean }) {
    const state = useDesktopLyricsState();
    const player = useMusicPlayerOptional();
    if (!state.visible || hidden || !player?.currentTrack || player.floatDismissed) return null;
    return <LyricsOverlay locked={state.locked} />;
}

function LyricsOverlay({ locked }: { locked: boolean }) {
    const player = useMusicPlayerOptional()!;
    const track = player.currentTrack!;
    const [look, setLook] = useState(loadLook);
    const [fetched, setFetched] = useState<{ id: string; text: string } | null>(null);
    const drag = useRef<{ id: number; start: number; y: number; scale: number } | null>(null);

    useEffect(() => {
        if (track.lyrics || !track.id.startsWith("netease_")) return;
        let cancelled = false;
        void getNeteaseLyrics(Number(track.id.slice(8))).then(text => { if (!cancelled) setFetched({ id: track.id, text }); });
        return () => { cancelled = true; };
    }, [track.id, track.lyrics]);

    const raw = track.lyrics || (fetched?.id === track.id ? fetched.text : "");
    const lines = useMemo(() => parseLrc(raw), [raw]);
    let index = -1;
    for (let i = 0; i < lines.length && lines[i].time <= player.currentTime + 0.15; i++) index = i;
    const current = lines.length ? lines[index]?.text ?? track.title : raw.split("\n")[0] || "暂无歌词";
    const next = lines.length ? lines[index + 1]?.text ?? "" : raw.split("\n")[1] || "";

    const save = (patch: Partial<Look>) => setLook(previous => { const value = { ...previous, ...patch }; kvSet(KEY, JSON.stringify(value)); return value; });
    const down = (event: ReactPointerEvent<HTMLDivElement>) => {
        if (locked || (event.target as HTMLElement).closest("button")) return;
        const el = event.currentTarget;
        el.setPointerCapture(event.pointerId);
        drag.current = { id: event.pointerId, start: event.clientY, y: look.y, scale: el.getBoundingClientRect().height / el.offsetHeight || 1 };
    };
    const move = (event: ReactPointerEvent<HTMLDivElement>) => {
        const d = drag.current;
        if (!d || d.id !== event.pointerId) return;
        const host = event.currentTarget.offsetParent as HTMLElement | null;
        const max = (host?.clientHeight || 800) - event.currentTarget.offsetHeight - 12;
        setLook(previous => ({ ...previous, y: Math.max(44, Math.min(max, d.y + (event.clientY - d.start) / d.scale)) }));
    };
    const up = () => { if (drag.current) { drag.current = null; save({}); } };

    const light = look.color !== "#111111";
    return <div className="music-lyrics-float" data-locked={locked || undefined} style={{ top: look.y }}
        onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up}>
        <div className="music-lyrics-lines" style={{ color: look.color, textShadow: light ? "0 1px 2px rgba(0,0,0,.25)" : "0 1px 1px rgba(255,255,255,.35)" }}>
            <p style={{ fontSize: look.size }}>{current}</p>
            <p style={{ fontSize: Math.max(12, look.size - 4), opacity: .72 }}>{next || " "}</p>
        </div>
        {!locked && <div className="music-lyrics-tools">
            <button type="button" onClick={() => save({ size: Math.max(12, look.size - 2) })} aria-label="缩小字号">A-</button>
            <button type="button" onClick={() => save({ size: Math.min(30, look.size + 2) })} aria-label="放大字号">A+</button>
            {COLORS.map(color => <button type="button" key={color} className="music-lyrics-color" data-on={color === look.color || undefined} style={{ background: color }} onClick={() => save({ color })} aria-label={`歌词颜色 ${color}`} />)}
            <button type="button" onClick={() => setDesktopLyrics({ locked: true })}>锁定</button>
            <button type="button" onClick={() => setDesktopLyrics({ visible: false })} aria-label="关闭歌词">✕</button>
        </div>}
    </div>;
}
