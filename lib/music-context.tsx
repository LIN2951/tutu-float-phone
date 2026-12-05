// lib/music-context.tsx — Global music playback state & <audio> management
"use client";

import { createContext, useContext, useState, useRef, useCallback, useEffect, useMemo, type ReactNode } from "react";
import type { MusicTrack } from "./music-storage";
import { getAudioBlob, markTrackPlayed, updateTrackMeta } from "./music-storage";
import { findPlayableMatch, getNeteaseLyrics, getNeteasePlayUrl, getNeteasePlayInfo, getNeteaseSongDetail } from "./music-service";
import { kvGet, kvSet, registerKvMigration } from "./kv-db";
import { registerMusicControlBridge } from "./music-control-bridge";
import { syncSharedMusicPosition } from "./chat-storage";
import { consumeListenTrackActor, recordListenTrack } from "./together-listening";

// ── Types ──

export type PlayMode = "sequence" | "shuffle" | "repeat-one";

export type MusicState = {
    currentTrack: MusicTrack | null;
    isPlaying: boolean;
    currentTime: number;
    duration: number;
    playMode: PlayMode;
    queue: MusicTrack[];
    volume: number;
    showFullPlayer: boolean;
    floatDismissed: boolean;
};

export type MusicActions = {
    playTrack: (track: MusicTrack) => void;
    playUrl: (url: string, track: MusicTrack) => void; // play from URL (online streams)
    pause: () => void;
    resume: () => void;
    togglePlay: () => void;
    next: () => void;
    prev: () => void;
    seek: (time: number) => void;
    setPlayMode: (mode: PlayMode) => void;
    setQueue: (tracks: MusicTrack[]) => void;
    removeFromQueue: (trackId: string) => void;
    setVolume: (vol: number) => void;
    setTrackLiked: (trackId: string, liked: boolean) => void;
    stop: () => void;
    dismissFloat: () => void;
    openFullPlayer: () => void;
    closeFullPlayer: () => void;
};

type MusicContextValue = MusicState & MusicActions;
export type MusicControlsValue = Omit<MusicContextValue, "currentTime">;

const MusicContext = createContext<MusicContextValue | null>(null);
const MusicControlsContext = createContext<MusicControlsValue | null>(null);

export function useMusicPlayer(): MusicContextValue {
    const ctx = useContext(MusicContext);
    if (!ctx) throw new Error("useMusicPlayer must be used within <MusicProvider>");
    return ctx;
}

// Optional: use in components that may render outside provider
export function useMusicPlayerOptional(): MusicContextValue | null {
    return useContext(MusicContext);
}

export function useMusicControls(): MusicControlsValue {
    const ctx = useContext(MusicControlsContext);
    if (!ctx) throw new Error("useMusicControls must be used within <MusicProvider>");
    return ctx;
}

export function useMusicControlsOptional(): MusicControlsValue | null {
    return useContext(MusicControlsContext);
}

// ── Queue persistence ──

const QUEUE_STORAGE_KEY = "ai_phone_music_queue_v1";
registerKvMigration(QUEUE_STORAGE_KEY);
const QUEUE_MAX_SIZE = 200;
const URL_CACHE_MS = 10 * 60 * 1000; // Netease links expire; never reuse an old one
const STALL_RECOVER_MS = 12_000;

type LoadResult = "ok" | "failed" | "superseded";
type LoadOptions = { single?: boolean; startAt?: number };

function loadPersistedQueue(): MusicTrack[] {
    if (typeof window === "undefined") return [];
    try {
        const raw = kvGet(QUEUE_STORAGE_KEY);
        if (!raw) return [];
        const arr = JSON.parse(raw);
        return Array.isArray(arr) ? arr.slice(0, QUEUE_MAX_SIZE) : [];
    } catch { return []; }
}

function persistQueue(q: MusicTrack[]): void {
    try { kvSet(QUEUE_STORAGE_KEY, JSON.stringify(q.slice(0, QUEUE_MAX_SIZE))); } catch { /* ignore */ }
}

// ── Provider ──

export function MusicProvider({ children }: { children: ReactNode }) {
    const audioRef = useRef<HTMLAudioElement | null>(null);
    const blobUrlRef = useRef<string | null>(null);
    const sharedSingleRef = useRef(false);
    const activeTrackRef = useRef<MusicTrack | null>(null);
    const requestRef = useRef(0);
    const resolveRequestRef = useRef(0);
    const lastSavedRef = useRef(0);
    const pendingSeekRef = useRef<{trackId:string;time:number} | null>(null);
    // Playback control reads these refs, so notification-card commands never see stale state.
    const currentRef = useRef<MusicTrack | null>(null);
    const queueRef = useRef<MusicTrack[]>([]);
    const loadingRef = useRef(false);
    const wantPlayRef = useRef(false);
    const urlCacheRef = useRef(new Map<string, { url: string; at: number }>());
    const shuffleNextRef = useRef<string | null>(null);
    const recoveredRef = useRef<string | null>(null);
    const stallTimerRef = useRef(0);
    const handlersRef = useRef({ ended: () => {}, broken: () => {} });
    const flushCardProgress = useCallback(() => {
        const audio=audioRef.current,track=activeTrackRef.current;
        if(audio && track) syncSharedMusicPosition(track.id,audio.currentTime,Number.isFinite(audio.duration)?audio.duration:track.duration);
    },[]);


    const [currentTrack, setCurrentTrack] = useState<MusicTrack | null>(null);
    useEffect(() => { if (currentTrack) recordListenTrack(currentTrack, consumeListenTrackActor()); }, [currentTrack?.id]);
    const [isPlaying, setIsPlaying] = useState(false);
    const [currentTime, setCurrentTime] = useState(0);
    const [duration, setDuration] = useState(0);
    const [playMode, setPlayMode] = useState<PlayMode>("sequence");
    const [queue, setQueueRaw] = useState<MusicTrack[]>(() => loadPersistedQueue());
    const [volume, setVolumeState] = useState(0.8);
    const [showFullPlayer, setShowFullPlayer] = useState(false);
    const [floatDismissed, setFloatDismissed] = useState(false);

    queueRef.current = queue;
    const showTrack = useCallback((track: MusicTrack | null) => {
        currentRef.current = track;
        setCurrentTrack(track);
    }, []);

    // Persist queue on change.
    useEffect(() => {
        persistQueue(queue);
    }, [queue]);

    /** Wrapped setQueue with max size enforcement */
    const setQueue = useCallback((tracks: MusicTrack[]) => {
        setQueueRaw(tracks.slice(0, QUEUE_MAX_SIZE));
    }, []);

    // Initialize audio element once
    useEffect(() => {
        const audio = new Audio();
        audio.volume = 0.8;
        audioRef.current = audio;

        audio.addEventListener("timeupdate", () => {
            setCurrentTime(audio.currentTime);
            if(Date.now()-lastSavedRef.current>4000){lastSavedRef.current=Date.now();flushCardProgress();}
        });
        audio.addEventListener("loadedmetadata", () => {
            setDuration(audio.duration || 0);
            const pending=pendingSeekRef.current;
            if(pending && activeTrackRef.current?.id===pending.trackId){audio.currentTime=Math.min(pending.time,audio.duration || pending.time);setCurrentTime(audio.currentTime);pendingSeekRef.current=null;}
        });
        audio.addEventListener("ended", () => handlersRef.current.ended());
        // Switching songs pauses briefly; that must not flip the button or the system card.
        audio.addEventListener("pause", () => {
            clearTimeout(stallTimerRef.current);
            if (loadingRef.current || !audio.paused) return;
            setIsPlaying(false);
            flushCardProgress();
        });
        window.addEventListener("pagehide",flushCardProgress);
        audio.addEventListener("play", () => setIsPlaying(true));
        audio.addEventListener("playing", () => clearTimeout(stallTimerRef.current));
        const watchStall = () => {
            clearTimeout(stallTimerRef.current);
            const at = audio.currentTime;
            stallTimerRef.current = window.setTimeout(() => {
                if (!audio.paused && Math.abs(audio.currentTime - at) < 0.5) handlersRef.current.broken();
            }, STALL_RECOVER_MS);
        };
        audio.addEventListener("waiting", watchStall);
        audio.addEventListener("stalled", watchStall);
        audio.addEventListener("error", () => handlersRef.current.broken());

        return () => {
            flushCardProgress();
            clearTimeout(stallTimerRef.current);
            window.removeEventListener("pagehide",flushCardProgress);
            activeTrackRef.current = null;
            audio.pause();
            audio.src = "";
            if (blobUrlRef.current) URL.revokeObjectURL(blobUrlRef.current);
        };
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    const playModeRef = useRef(playMode);
    useEffect(() => { playModeRef.current = playMode; shuffleNextRef.current = null; }, [playMode]);

    const cleanupBlobUrl = useCallback(() => {
        if (blobUrlRef.current) {
            URL.revokeObjectURL(blobUrlRef.current);
            blobUrlRef.current = null;
        }
    }, []);

    const neteaseUrl = useCallback(async (trackId: string): Promise<string | null> => {
        const cached = urlCacheRef.current.get(trackId);
        if (cached && Date.now() - cached.at < URL_CACHE_MS) return cached.url;
        const url = await getNeteasePlayUrl(parseInt(trackId.replace("netease_", ""), 10));
        if (url) urlCacheRef.current.set(trackId, { url, at: Date.now() });
        return url;
    }, []);

    /** The queue index that follows `from`; -1 when sequential playback has reached the end. */
    const followingIndex = useCallback((from: number, direction: 1 | -1, auto: boolean): number => {
        const q = queueRef.current;
        if (q.length === 0) return -1;
        if (playModeRef.current === "shuffle") {
            if (q.length === 1) return 0;
            const planned = q.findIndex(t => t.id === shuffleNextRef.current);
            if (planned >= 0 && planned !== from) return planned;
            let random = Math.floor(Math.random() * (q.length - 1));
            if (random >= from && from >= 0) random += 1;
            return random;
        }
        if (from < 0) return direction === 1 ? 0 : q.length - 1;
        const target = from + direction;
        if (auto && target >= q.length) return -1;
        return (target + q.length) % q.length;
    }, []);

    /** Fetch the next link while this song plays, so the switch is immediate even in the background. */
    const prefetchNext = useCallback((track: MusicTrack) => {
        const q = queueRef.current;
        const from = q.findIndex(t => t.id === track.id);
        shuffleNextRef.current = null;
        const index = followingIndex(from, 1, false);
        const upcoming = q[index];
        if (!upcoming) return;
        if (playModeRef.current === "shuffle") shuffleNextRef.current = upcoming.id;
        if (upcoming.id.startsWith("netease_")) void neteaseUrl(upcoming.id).catch(() => undefined);
    }, [followingIndex, neteaseUrl]);

    const loadAndPlay = useCallback(async (track: MusicTrack, options?: LoadOptions): Promise<LoadResult> => {
        const audio = audioRef.current;
        if (!audio) return "failed";

        ++resolveRequestRef.current;
        const request=++requestRef.current;
        flushCardProgress();
        loadingRef.current = true;
        wantPlayRef.current = true;
        clearTimeout(stallTimerRef.current);
        audio.pause();
        cleanupBlobUrl();
        activeTrackRef.current = null;
        // Show the chosen song at once; its link is resolved in the background.
        showTrack(track);
        setDuration(track.duration || 0);
        setCurrentTime(options?.startAt || 0);
        setIsPlaying(true);

        let source: string | null = null;
        try {
            if (track.id.startsWith("netease_")) {
                source = await neteaseUrl(track.id);
            } else {
                const blob = await getAudioBlob(track.id);
                if (blob && request===requestRef.current) {
                    source = URL.createObjectURL(blob);
                    blobUrlRef.current = source;
                }
            }
        } catch (error) {
            console.warn("[Music] load failed", error);
        }
        if (request!==requestRef.current) return "superseded";
        if (!source) {
            loadingRef.current = false;
            setIsPlaying(false);
            return "failed";
        }
        if (!track.id.startsWith("netease_")) {
            const playedAt = new Date().toISOString();
            void markTrackPlayed(track.id, playedAt).catch(() => undefined);
            track = { ...track, lastPlayedAt: playedAt };
            showTrack(track);
        }

        audio.src = source;
        activeTrackRef.current=track;
        sharedSingleRef.current=options?.single===true;
        pendingSeekRef.current=options?.startAt ? {trackId:track.id,time:options.startAt} : null;
        if (!wantPlayRef.current) { loadingRef.current = false; setIsPlaying(false); return "ok"; }

        // Stay "loading" until play settles, so a bad source is handled here only, not by the error listener too.
        try {
            await audio.play();
        } catch (error) {
            if (request!==requestRef.current) return "superseded";
            loadingRef.current = false;
            setIsPlaying(false);
            // Paused meanwhile, or autoplay blocked: not the song's fault. Anything else is.
            return !wantPlayRef.current || (error as Error)?.name === "NotAllowedError" ? "ok" : "failed";
        }
        if (request!==requestRef.current) return "superseded";
        loadingRef.current = false;
        prefetchNext(track);
        return "ok";
    }, [cleanupBlobUrl,flushCardProgress,neteaseUrl,prefetchNext,showTrack]);

    /** Moves through the queue, skipping songs that cannot be played (VIP, no rights, no network). */
    const step = useCallback(async (direction: 1 | -1, auto: boolean) => {
        const current = currentRef.current;
        if (!current) return;
        let from = queueRef.current.findIndex(t => t.id === current.id);
        for (let attempt = 0; attempt < Math.min(queueRef.current.length, 5); attempt += 1) {
            const index = followingIndex(from, direction, auto);
            const candidate = queueRef.current[index];
            if (!candidate) break;
            shuffleNextRef.current = null;
            if (await loadAndPlay(candidate) !== "failed") return;
            from = index;
        }
        if (!loadingRef.current && audioRef.current?.paused) setIsPlaying(false);
    }, [followingIndex, loadAndPlay]);

    handlersRef.current = {
        ended: () => {
            const audio = audioRef.current;
            if (sharedSingleRef.current) { setIsPlaying(false); flushCardProgress(); return; }
            if (playModeRef.current === "repeat-one" && audio) {
                audio.currentTime = 0;
                audio.play().catch(() => setIsPlaying(false));
                return;
            }
            if (followingIndex(queueRef.current.findIndex(t => t.id === currentRef.current?.id), 1, true) < 0) {
                setIsPlaying(false);
                return;
            }
            void step(1, true);
        },
        // Expired link, dropped network or a stalled stream: fetch a fresh link once, then move on.
        broken: () => {
            const track = activeTrackRef.current;
            const audio = audioRef.current;
            if (!track || !audio || loadingRef.current) return;
            if (track.id.startsWith("netease_") && recoveredRef.current !== track.id) {
                recoveredRef.current = track.id;
                const wanted = wantPlayRef.current;
                urlCacheRef.current.delete(track.id);
                const single = sharedSingleRef.current;
                void loadAndPlay(track, { startAt: audio.currentTime, single }).then(result => {
                    if (result === "failed" && wanted && !single) void step(1, true);
                });
                wantPlayRef.current = wanted;
                return;
            }
            if (wantPlayRef.current && !sharedSingleRef.current) void step(1, true);
            else setIsPlaying(false);
        },
    };

    const playTrack = useCallback((track: MusicTrack) => {
        setFloatDismissed(false);
        recoveredRef.current = null;
        void loadAndPlay(track);
    }, [loadAndPlay]);

    /** Play from a direct URL (for online streaming) */
    const playUrl = useCallback((url: string, track: MusicTrack, options?: {single?:boolean;startAt?:number}) => {
        const audio = audioRef.current;
        if (!audio) return;
        setFloatDismissed(false);
        ++requestRef.current;
        ++resolveRequestRef.current;
        flushCardProgress();
        loadingRef.current = false;
        wantPlayRef.current = true;
        recoveredRef.current = null;
        audio.pause();
        cleanupBlobUrl();
        audio.src = url;
        if (track.id.startsWith("netease_")) urlCacheRef.current.set(track.id, { url, at: Date.now() });
        activeTrackRef.current=track;
        sharedSingleRef.current=options?.single===true;
        pendingSeekRef.current=options?.startAt ? {trackId:track.id,time:options.startAt} : null;
        showTrack(track);
        setDuration(track.duration || 0);
        setCurrentTime(0);
        audio.play().then(() => prefetchNext(track)).catch(() => {});
    }, [cleanupBlobUrl,flushCardProgress,prefetchNext,showTrack]);

    const pause = useCallback(() => {
        wantPlayRef.current = false;
        if (loadingRef.current) setIsPlaying(false);
        audioRef.current?.pause();
    }, []);

    const resume = useCallback(() => {
        const audio = audioRef.current;
        const track = currentRef.current;
        wantPlayRef.current = true;
        if (!audio || !track) return;
        if (loadingRef.current) { setIsPlaying(true); return; }
        // The song failed to load, or its link died while paused: load it again from here.
        if (activeTrackRef.current?.id !== track.id) { void loadAndPlay(track); return; }
        if (audio.error) {
            urlCacheRef.current.delete(track.id);
            void loadAndPlay(track, { startAt: audio.currentTime });
            return;
        }
        audio.play().catch(() => {});
    }, [loadAndPlay]);

    const togglePlay = useCallback(() => {
        const audio = audioRef.current;
        if (!audio) return;
        if (loadingRef.current ? wantPlayRef.current : !audio.paused) pause();
        else resume();
    }, [pause, resume]);

    const next = useCallback(() => { void step(1, false); }, [step]);
    const prev = useCallback(() => { void step(-1, false); }, [step]);

    const seek = useCallback((time: number) => {
        const audio = audioRef.current;
        const maxDuration = Number.isFinite(audio?.duration) && audio!.duration > 0
            ? audio!.duration
            : (activeTrackRef.current?.duration || duration);
        const clamped = Math.max(0, Math.min(time, maxDuration > 0 ? maxDuration : time));
        setCurrentTime(clamped);
        if (audio) {
            if(audio.readyState===0 && activeTrackRef.current) pendingSeekRef.current={trackId:activeTrackRef.current.id,time:clamped};
            else audio.currentTime=clamped;
            if(activeTrackRef.current) syncSharedMusicPosition(activeTrackRef.current.id,clamped,maxDuration);
        }
    }, [duration]);

    const setVolume = useCallback((vol: number) => {
        const clamped = Math.max(0, Math.min(1, vol));
        setVolumeState(clamped);
        if (audioRef.current) audioRef.current.volume = clamped;
    }, []);

    const setTrackLiked = useCallback((trackId: string, liked: boolean) => {
        if (currentRef.current?.id === trackId) showTrack({ ...currentRef.current, liked });
        setQueueRaw(prev => prev.map(item => item.id === trackId ? { ...item, liked } : item));
        if (!trackId.startsWith("netease_")) void updateTrackMeta(trackId, { liked });
    }, [showTrack]);

    const stop = useCallback(() => {
        ++requestRef.current; ++resolveRequestRef.current;
        flushCardProgress();
        loadingRef.current = false;
        wantPlayRef.current = false;
        clearTimeout(stallTimerRef.current);
        const audio = audioRef.current;
        if (audio) {
            audio.pause();
            audio.currentTime = 0;
        }
        cleanupBlobUrl();
        sharedSingleRef.current=false;
        activeTrackRef.current=null;
        pendingSeekRef.current=null;
        showTrack(null);
        setIsPlaying(false);
        setCurrentTime(0);
        setDuration(0);
        setShowFullPlayer(false);
    }, [cleanupBlobUrl,flushCardProgress,showTrack]);

    const removeFromQueue = useCallback((trackId: string) => {
        setQueueRaw(prev => {
            const next = prev.filter(t => t.id !== trackId);
            persistQueue(next);
            return next;
        });
    }, []);

    const dismissFloat = useCallback(() => {
        wantPlayRef.current = false;
        audioRef.current?.pause();
        setFloatDismissed(true);
    }, []);

    const openFullPlayer = useCallback(() => { setFloatDismissed(false); setShowFullPlayer(true); }, []);
    const closeFullPlayer = useCallback(() => setShowFullPlayer(false), []);

    const playResolvedTrack = useCallback(async (track: MusicTrack, options?: {single?:boolean;startAt?:number}): Promise<{ ok: boolean; message: string; track?: MusicTrack }> => {
        const request=++resolveRequestRef.current;
        setFloatDismissed(false);
        setQueueRaw(prev => prev.some(item => item.id === track.id) ? prev : [track, ...prev]);

        if (track.id.startsWith("netease_")) {
            const nid = parseInt(track.id.replace("netease_", ""), 10);
            const info = await getNeteasePlayInfo(nid);
            const url = info.url;
            if (!url) return { ok: false, message: info.reason || "没有找到可播放的音乐" };
            const [detail, lyrics] = await Promise.all([
                getNeteaseSongDetail(nid).catch(() => null),
                getNeteaseLyrics(nid).catch(() => ""),
            ]);
            const resolvedTrack: MusicTrack = {
                ...track,
                title: detail?.name || track.title,
                artist: detail?.artists || track.artist,
                coverUrl: detail?.coverUrl || track.coverUrl,
                lyrics: lyrics || track.lyrics,
            };
            if(request!==resolveRequestRef.current)return {ok:false,message:"播放请求已切换"};
            playUrl(url, resolvedTrack, options);
            return { ok: true, message: `正在播放「${resolvedTrack.title}」`, track: resolvedTrack };
        }

        await loadAndPlay(track, options);
        if(activeTrackRef.current?.id!==track.id)return {ok:false,message:"没有找到可播放的音乐"};
        return { ok: true, message: `正在播放「${track.title}」`, track };
    }, [loadAndPlay, playUrl]);

    const playByQuery = useCallback(async (query: string, artist?: string): Promise<{ ok: boolean; message: string; track?: MusicTrack }> => {
        const request=++resolveRequestRef.current;
        const found = await findPlayableMatch(query, artist);
        if(request!==resolveRequestRef.current)return {ok:false,message:"播放请求已切换"};
        if (!found) return { ok: false, message: "没有找到可播放的音乐" };
        const { result, playUrl: onlineUrl } = found;
        if (result.source === "local" && result.localTrack) {
            return playResolvedTrack(result.localTrack);
        }
        if (result.source === "netease" && result.neteaseResult && onlineUrl) {
            const r = result.neteaseResult;
            const [detail, lyrics] = await Promise.all([
                getNeteaseSongDetail(r.id).catch(() => null),
                getNeteaseLyrics(r.id).catch(() => ""),
            ]);
            const track: MusicTrack = {
                id: `netease_${r.id}`,
                title: detail?.name || r.name,
                artist: detail?.artists || r.artists,
                duration: r.duration / 1000,
                coverUrl: detail?.coverUrl || r.coverUrl,
                lyrics,
                liked: false,
                addedAt: new Date().toISOString(),
            };
            if(request!==resolveRequestRef.current)return {ok:false,message:"播放请求已切换"};
            setFloatDismissed(false);
            setQueueRaw(prev => prev.some(item => item.id === track.id) ? prev : [track, ...prev]);
            playUrl(onlineUrl, track);
            return { ok: true, message: `正在播放「${track.title}」`, track };
        }
        return { ok: false, message: "没有找到可播放的音乐" };
    }, [playResolvedTrack, playUrl]);

    const addToQueue = useCallback(async (
        tracksToAdd: MusicTrack[],
        options?: { replace?: boolean; playFirst?: boolean },
    ): Promise<{ ok: boolean; message: string; queue: MusicTrack[] }> => {
        const cleanTracks = tracksToAdd.filter(track => track.id && track.title);
        if (cleanTracks.length === 0) return { ok: false, message: "没有可加入播放列表的歌曲", queue };

        const base = options?.replace ? [] : queue;
        const seen = new Set(base.map(track => track.id));
        const merged = [...base];
        for (const track of cleanTracks) {
            if (seen.has(track.id)) continue;
            seen.add(track.id);
            merged.push(track);
        }
        const nextQueue = merged.slice(0, QUEUE_MAX_SIZE);
        setQueueRaw(nextQueue);

        if (options?.playFirst) {
            await playResolvedTrack(cleanTracks[0]);
        }

        return {
            ok: true,
            message: options?.replace ? `已替换播放列表，共 ${cleanTracks.length} 首` : `已加入播放列表，共 ${cleanTracks.length} 首`,
            queue: nextQueue.length > 0 ? nextQueue : cleanTracks,
        };
    }, [playResolvedTrack, queue]);

    useEffect(() => {
        registerMusicControlBridge({
            getState: () => ({
                currentTrack: activeTrackRef.current,
                isPlaying: audioRef.current ? !audioRef.current.paused : isPlaying,
                currentTime: audioRef.current?.currentTime ?? currentTime,
                duration: Number.isFinite(audioRef.current?.duration) ? audioRef.current!.duration : duration,
                playMode,
                queue,
                volume,
            }),
            playTrack: playResolvedTrack,
            playByQuery,
            seek,
            setSingleTrackPlayback: () => { sharedSingleRef.current=true; },
            addToQueue,
            pause,
            resume,
            stop,
            next,
            prev,
            setPlayMode,
        });
        return () => registerMusicControlBridge(null);
    }, [
        currentTrack, isPlaying, currentTime, duration, playMode, queue, volume,
        playResolvedTrack, playByQuery, seek, addToQueue, pause, resume, stop, next, prev, setPlayMode,
    ]);

    const controlsValue = useMemo<MusicControlsValue>(() => ({
        currentTrack, isPlaying, duration, playMode, queue, volume, showFullPlayer, floatDismissed,
        playTrack, playUrl, pause, resume, togglePlay, next, prev, seek,
        setPlayMode, setQueue, removeFromQueue, setVolume, setTrackLiked, stop, dismissFloat, openFullPlayer, closeFullPlayer,
    }), [
        currentTrack, isPlaying, duration, playMode, queue, volume, showFullPlayer, floatDismissed,
        playTrack, playUrl, pause, resume, togglePlay, next, prev, seek,
        setQueue, removeFromQueue, setVolume, setTrackLiked, stop, dismissFloat, openFullPlayer, closeFullPlayer,
    ]);

    const value = useMemo<MusicContextValue>(() => ({
        ...controlsValue,
        currentTime,
    }), [controlsValue, currentTime]);

    return (
        <MusicControlsContext.Provider value={controlsValue}>
            <MusicContext.Provider value={value}>
                {children}
            </MusicContext.Provider>
        </MusicControlsContext.Provider>
    );
}
