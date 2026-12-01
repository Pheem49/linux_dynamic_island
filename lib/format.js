// Pure time-formatting helpers shared across the island, timer, and recording modules.

export function formatClock(totalSeconds) {
    const s = Math.max(0, Math.floor(totalSeconds || 0));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const rem = s % 60;
    if (h > 0)
        return `${h}:${m.toString().padStart(2, '0')}:${rem.toString().padStart(2, '0')}`;
    return `${m.toString().padStart(2, '0')}:${rem.toString().padStart(2, '0')}`;
}

export function formatMicroseconds(us) {
    const secs = Math.max(0, Math.floor((us || 0) / 1e6));
    const mins = Math.floor(secs / 60);
    const rem = secs % 60;
    return `${mins}:${rem.toString().padStart(2, '0')}`;
}
