"use client";
import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { useMusicPlayerOptional } from "@/lib/music-context";
import { saveMusicFloatSettings, toggleDesktopLyrics, useMusicFloatSettings } from "@/lib/music-float-settings";
import { useTrackLike } from "@/lib/music-like";
import { CloseIcon, HeartIcon, NextIcon, PlayIcon, PrevIcon } from "./music-icons";

const SIZE = 48;
const EDGE = 10;
const TUCK_AFTER_MS = 2800;

/** Draggable floating ball with an inward-opening card. */
export default function MusicOrb({ hidden, islandHidden, onOpen }: { hidden?: boolean; islandHidden?: boolean; onOpen: () => void }) {
    const { mode, theme, orbOff } = useMusicFloatSettings();
    const player = useMusicPlayerOptional();
    const track = player?.currentTrack;
    // The island lives in the status bar. When that bar is not shown (the default theme hides
    // it), fall back to the ball so playback controls never silently disappear.
    const [barVisible, setBarVisible] = useState(true);
    useEffect(() => {
        const bar = document.querySelector(".phone-status-bar");
        setBarVisible(!bar || getComputedStyle(bar).display !== "none");
    }, [track?.id, mode]);
    if (orbOff || (mode !== "orb" && !islandHidden && barVisible) || !player || !track || hidden || player.floatDismissed) return null;
    return <OrbControls theme={theme} onOpen={onOpen} />;
}

function OrbControls({ theme, onOpen }: { theme: string; onOpen: () => void }) {
    const player = useMusicPlayerOptional()!;
    const track = player.currentTrack!;
    const { liked, toggle, message } = useTrackLike();
    const root = useRef<HTMLDivElement>(null);
    const [pos, setPos] = useState<{ x: number; y: number } | null>(null);
    const [side, setSide] = useState<"left" | "right">("right");
    const [expanded, setExpanded] = useState(false);
    const [tucked, setTucked] = useState(false);
    const [dragging, setDragging] = useState(false);
    const drag = useRef<{ id: number; x: number; y: number; px: number; py: number; scale: number; moved: boolean; wasTucked: boolean } | null>(null);

    const bounds = useCallback(() => {
        const host = root.current?.offsetParent as HTMLElement | null;
        return { width: host?.clientWidth || 390, height: host?.clientHeight || 800 };
    }, []);
    const place = useCallback((x: number, y: number) => {
        const { width, height } = bounds();
        return { x: Math.max(EDGE, Math.min(x, width - SIZE - EDGE)), y: Math.max(48, Math.min(y, height - SIZE - 24)) };
    }, [bounds]);

    useEffect(() => { const { width, height } = bounds(); setPos(place(width, height * 0.66)); }, [bounds, place]);
    useEffect(() => {
        if (expanded || dragging || tucked) return;
        const timer = window.setTimeout(() => setTucked(true), TUCK_AFTER_MS);
        return () => window.clearTimeout(timer);
    }, [expanded, dragging, tucked]);

    const down = (event: ReactPointerEvent<HTMLButtonElement>) => {
        if (!pos) return;
        const el = root.current!;
        // The phone frame may be scaled; convert finger movement into layout pixels.
        const scale = el.getBoundingClientRect().width / el.offsetWidth || 1;
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY, px: pos.x, py: pos.y, scale, moved: false, wasTucked: tucked };
        setTucked(false);
    };
    const move = (event: ReactPointerEvent) => {
        const d = drag.current;
        if (!d || d.id !== event.pointerId) return;
        const dx = event.clientX - d.x, dy = event.clientY - d.y;
        if (!d.moved && Math.hypot(dx, dy) < 6) return;
        d.moved = true;
        setDragging(true);
        setExpanded(false);
        setPos(place(d.px + dx / d.scale, d.py + dy / d.scale));
    };
    const up = (event: ReactPointerEvent) => {
        const d = drag.current;
        if (!d || d.id !== event.pointerId) return;
        drag.current = null;
        setDragging(false);
        if (d.moved) {
            const { width } = bounds();
            setPos(current => {
                if (!current) return current;
                const next = current.x + SIZE / 2 < width / 2 ? "left" : "right";
                setSide(next);
                return place(next === "left" ? EDGE : width, current.y);
            });
        } else if (event.type === "pointerup" && !d.wasTucked) {
            setExpanded(value => !value); // a tucked ball first wakes up, then opens
        }
    };

    const duration = player.duration > 0 ? player.duration : track.duration || 0;
    const percent = duration > 0 ? Math.min(100, player.currentTime / duration * 100) : 0;

    return <div ref={root} className="music-orb" data-theme-tone={theme} data-side={side}
        data-tucked={tucked || undefined} data-dragging={dragging || undefined} data-playing={player.isPlaying || undefined}
        style={pos ? { transform: `translate3d(${pos.x}px, ${pos.y}px, 0)` } : { visibility: "hidden" }}>
        <button type="button" className="music-orb-ball" aria-label="音乐悬浮球" aria-expanded={expanded}
            onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up}>
            {track.coverUrl ? <img src={track.coverUrl} alt="" draggable={false} /> : <span>♫</span>}
        </button>
        {expanded && <section className="music-orb-card" aria-label="音乐播放控制">
            <div className="music-orb-head">
                <button type="button" className="music-orb-art" onClick={onOpen} aria-label="打开音乐播放器">{track.coverUrl ? <img src={track.coverUrl} alt="" /> : "♫"}</button>
                <button type="button" className="music-orb-title" onClick={onOpen}><strong>{track.title}</strong><small>{message || track.artist || "未知歌手"}</small></button>
                <button type="button" className="music-orb-hide" onClick={() => saveMusicFloatSettings({ orbOff: true })} aria-label="隐藏悬浮球（不影响播放）">隐藏</button>
                <button type="button" className="music-orb-close" onClick={() => { player.stop(); player.dismissFloat(); }} aria-label="停止播放并关闭悬浮球"><CloseIcon /></button>
            </div>
            <input className="music-orb-seek" type="range" min="0" max={duration || 1} step="0.5" value={Math.min(player.currentTime, duration || 1)}
                style={{ "--p": `${percent}%` } as React.CSSProperties} disabled={!duration} aria-label="播放进度"
                onChange={event => player.seek(Number(event.currentTarget.value))} />
            <div className="music-orb-actions">
                <button type="button" onClick={toggleDesktopLyrics} aria-label="桌面歌词" className="music-orb-lyric">词</button>
                <button type="button" onClick={player.prev} aria-label="上一首"><PrevIcon /></button>
                <button type="button" onClick={player.togglePlay} aria-label={player.isPlaying ? "暂停" : "播放"} className="music-orb-play"><PlayIcon playing={player.isPlaying} /></button>
                <button type="button" onClick={player.next} aria-label="下一首"><NextIcon /></button>
                <button type="button" onClick={() => void toggle()} aria-label={liked ? "取消喜欢" : "喜欢"} aria-pressed={liked}><HeartIcon filled={liked} /></button>
            </div>
        </section>}
    </div>;
}
