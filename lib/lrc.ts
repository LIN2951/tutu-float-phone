export type LrcLine = { time: number; text: string };

/** Parse LRC text, honouring multiple time tags per line and the [offset] tag (ms). */
export function parseLrc(source: string): LrcLine[] {
    const offset = Number(/\[offset:\s*([+-]?\d+)\]/i.exec(source)?.[1] || 0) / 1000;
    const lines: LrcLine[] = [];
    for (const row of source.split("\n")) {
        const tags = [...row.matchAll(/\[(\d{1,3}):(\d{1,2}(?:[.:]\d{1,3})?)\]/g)];
        const text = row.replace(/\[[^\]]*\]/g, "").trim();
        if (!text) continue;
        for (const tag of tags) lines.push({ time: Math.max(0, Number(tag[1]) * 60 + Number(tag[2].replace(":", ".")) - offset), text });
    }
    return lines.sort((a, b) => a.time - b.time);
}
