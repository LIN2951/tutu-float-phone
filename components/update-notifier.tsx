"use client";
import { useEffect, useState } from "react";
import { App } from "@capacitor/app";
import { isAndroidApp } from "@/lib/android-runtime";
import { FloatUpdates, prepareResourceReload, type OnlineResourceCandidate } from "@/lib/resource-updates";
import { UPDATE_REPOSITORY } from "@/lib/resource-update-source";

type Found = { kind: "resource"; candidate: OnlineResourceCandidate } | { kind: "apk"; build: number; url: string };
const CHECK_EVERY_MS = 3 * 60 * 60 * 1000;
const CHECKED_KEY = "float_update_checked_at_v1";
const SKIPPED_KEY = "float_update_skipped_v1";
const idOf = (found: Found) => found.kind === "apk" ? `apk-${found.build}` : `res-${found.candidate.sequence}`;

async function findUpdate(): Promise<Found | null> {
    const installed = Number((await App.getInfo()).build);
    const releases = await fetch(`https://api.github.com/repos/${UPDATE_REPOSITORY}/releases?per_page=30`).then(r => r.ok ? r.json() : []);
    // A newer APK supersedes any hot update for the installed one.
    const newest = (Array.isArray(releases) ? releases : [])
        .map(release => ({ build: Number(/^apk-(\d+)$/.exec(release?.tag_name || "")?.[1] || 0), url: String(release?.html_url || "") }))
        .sort((a, b) => b.build - a.build)[0];
    if (newest && installed && newest.build > installed) return { kind: "apk", ...newest };
    const result = await FloatUpdates.checkOnline();
    return result.available && result.candidate ? { kind: "resource", candidate: result.candidate } : null;
}

/** Checks on launch and when returning to the app, then offers a one-tap update. */
export function UpdateNotifier() {
    const [found, setFound] = useState<Found | null>(null);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");

    useEffect(() => {
        if (!isAndroidApp()) return;
        const check = async () => {
            try {
                if (Date.now() - Number(localStorage.getItem(CHECKED_KEY) || 0) < CHECK_EVERY_MS) return;
                const next = await findUpdate();
                localStorage.setItem(CHECKED_KEY, String(Date.now()));
                if (next && localStorage.getItem(SKIPPED_KEY) !== idOf(next)) setFound(next);
            } catch (reason) { console.warn("[update]", reason); }
        };
        const timer = window.setTimeout(check, 6000);
        const visible = () => { if (!document.hidden) void check(); };
        document.addEventListener("visibilitychange", visible);
        return () => { window.clearTimeout(timer); document.removeEventListener("visibilitychange", visible); };
    }, []);

    if (!found) return null;
    const later = () => { localStorage.setItem(SKIPPED_KEY, idOf(found)); setFound(null); };
    const update = async () => {
        if (found.kind === "apk") { window.open(found.url, "_blank"); setFound(null); return; }
        setBusy(true); setError("");
        try {
            const state = await FloatUpdates.downloadOnline({ assetId: found.candidate.assetId });
            if (!state.staged) throw new Error("更新包没有准备好，请稍后在设置里重试");
            await prepareResourceReload();
            await FloatUpdates.activate({ resourceId: state.staged.resourceId });
        } catch (reason) {
            setError(reason instanceof Error ? reason.message : String(reason));
            setBusy(false);
        }
    };

    return <div className="modal-overlay" style={{ zIndex: 20000 }}>
        <section className="modal-dialog update-confirm" role="dialog" aria-modal="true" aria-label="发现新版本">
            <header><strong>发现新版本</strong></header>
            <div className="update-dialog-body">
                <p>{found.kind === "apk" ? "这次改动需要安装新的 APK，直接覆盖安装即可，数据会保留。" : found.candidate.label || "有新的更新"}</p>
                {found.kind === "resource" && <small>更新大小 {(found.candidate.size / 1024 / 1024).toFixed(1)} MB，安装后应用会重新打开。</small>}
                {error && <p role="alert" className="update-error">{error}</p>}
            </div>
            <footer>
                <button className="ui-btn" type="button" disabled={busy} onClick={later}>跳过这版</button>
                <button className="ui-btn ui-btn-primary" type="button" disabled={busy} onClick={() => void update()}>{busy ? "正在更新…" : found.kind === "apk" ? "去下载" : "立即更新"}</button>
            </footer>
        </section>
    </div>;
}
