// Pure notification text sanitizing, app-blocking, and deduplication.

export function cleanNotificationText(text) {
    return text
        ? String(text)
            .replace(/<[^>]+>/g, '')
            .replace(/&amp;/g, '&')
            .replace(/&lt;/g, '<')
            .replace(/&gt;/g, '>')
            .replace(/&quot;/g, '"')
            .replace(/&#39;/g, "'")
            .trim()
        : '';
}

export function isAppBlocked(candidates, blockedApps) {
    const blocked = (blockedApps ?? [])
        .map(s => String(s).trim().toLowerCase())
        .filter(Boolean);
    if (blocked.length === 0)
        return false;
    const normalized = (candidates ?? [])
        .filter(Boolean)
        .map(s => String(s).toLowerCase());
    return normalized.some(c => blocked.some(b => c === b || c.includes(b)));
}

export function processNotification({rawTitle, rawBody, fallbackTitle, appCandidates}, blockedApps, recentCache, keyObj, nowMs) {
    let title = cleanNotificationText(rawTitle ?? '');
    let body = cleanNotificationText(rawBody ?? '');

    if (!title)
        title = cleanNotificationText(fallbackTitle ?? '');

    if (!title && body) {
        title = body;
        body = '';
    } else if (!title) {
        title = 'Notification';
    }

    const contentKey = `${title}\0${body}`;
    const last = recentCache?.get(keyObj);
    if (last && last.key === contentKey && (nowMs - last.time) < 1500)
        return null;
    recentCache?.set(keyObj, {key: contentKey, time: nowMs});

    if (isAppBlocked([...(appCandidates ?? []), title], blockedApps))
        return null;

    return {title, body};
}
