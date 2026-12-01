// Pure layout, spring-morphing, visibility, and positioning math for the Dynamic Island.

export const SPACING = 12;

export const ART_RADIUS = {
    circle: size => size / 2,
    rounded: size => size / 4,
    square: () => 0,
};

export const PANEL_SLOTS = {
    'panel-notch': ['_centerBox', 0, null],
    'panel-left': ['_leftBox', -1, 0],
    'panel-center-left': ['_centerBox', 0, 1],
    'panel-center-right': ['_centerBox', -1, 0],
    'panel-right': ['_rightBox', 0, 1],
};

// Damped spring (Apple Dynamic Island timing: response 0.34s, damping 0.88), t in seconds -> progress
export const SPRING_DURATION = 340;
const OMEGA = 2 * Math.PI / 0.34;
const ZETA = 0.88;
const OMEGA_D = OMEGA * Math.sqrt(1 - ZETA * ZETA);

export const spring = t => {
    if (t >= SPRING_DURATION / 1000)
        return 1.0;
    return 1 - Math.exp(-ZETA * OMEGA * t) * (Math.cos(OMEGA_D * t) + ZETA * OMEGA / OMEGA_D * Math.sin(OMEGA_D * t));
};

export const lerp = (a, b, p) => a + (b - a) * p;

// Build compact, panelCompact, and expanded layouts from plain config values.
export function buildLayouts({width = 0, artShape = 'auto', artSize = 26, artSizeExpanded = 56}) {
    const tighten = Math.max(0, -width);
    const radius = (size, auto) => (ART_RADIUS[artShape] ?? auto)(size);
    const panelPad = Math.max(0, 3 - (artSize - 26) / 2);
    const compact = {
        radius: artSize / 2 + 5,
        padding: [5, Math.max(0, 14 - tighten), 5, 5],
        spacing: Math.max(0, SPACING - tighten),
        artSize,
        artRadius: radius(artSize, ART_RADIUS.circle),
    };
    return {
        compact,
        panelCompact: {...compact, padding: [panelPad, Math.max(0, 12 - tighten), panelPad, 3]},
        expanded: {
            radius: 30,
            padding: [10, 16, 6, 12],
            spacing: SPACING,
            artSize: artSizeExpanded,
            artRadius: radius(artSizeExpanded, ART_RADIUS.rounded),
            expanded: true,
        },
    };
}

export function interpolateGeometry(from, to, p, baseLayout) {
    return {
        ...baseLayout,
        radius: lerp(from.radius, to.radius, p),
        topRadius: lerp(from.topRadius ?? from.radius, to.topRadius ?? to.radius, p),
        padding: to.padding.map((v, i) => lerp(from.padding[i], v, p)),
        spacing: lerp(from.spacing, to.spacing, p),
        artSize: lerp(from.artSize, to.artSize, p),
        artRadius: lerp(from.artRadius, to.artRadius, p),
    };
}

export function computeIslandVisibility({
    hasMusic,
    hasIndicators,
    toastActive,
    expanded,
    inFullscreen,
    hideInFullscreen,
    tucked,
    inSlot,
    alwaysOnLive,
    indicatorsPeeking,
    drawerOpen,
    enableSplitPill,
}) {
    const hideForFullscreen = inFullscreen && hideInFullscreen;
    const showMusic = hasMusic && !toastActive;
    const showIndicators = !toastActive && hasIndicators
        && (alwaysOnLive || indicatorsPeeking || hasMusic || drawerOpen);
    const splitPill = showMusic && showIndicators && !expanded && !inSlot
        && !tucked && !hideForFullscreen && enableSplitPill;
    const hasContent = (showMusic || showIndicators) && !hideForFullscreen;

    return {
        hideForFullscreen,
        showMusic,
        showIndicators,
        splitPill,
        hasContent,
        shown: hasContent || toastActive,
    };
}

export function computeIslandPosition({
    monitor,
    position = 'top-center',
    margin = 6,
    width = 0,
    height = 0,
    tucked = false,
    toastActive = false,
    topBarHeight = 0,
}) {
    if (!monitor)
        return null;
    const [vertical, horizontal] = position.split('-');
    let x = monitor.x + Math.round((monitor.width - width) / 2);
    if (horizontal === 'left')
        x = monitor.x + margin;
    else if (horizontal === 'right')
        x = monitor.x + monitor.width - width - margin;

    if (tucked && !toastActive)
        return {x, y: monitor.y, horizontal};

    const y = vertical === 'top'
        ? monitor.y + topBarHeight + margin
        : monitor.y + monitor.height - height - margin;
    return {x, y, horizontal};
}

export function computeSecondaryPillPosition({x, y, width, height, horizontal, pillWidth, pillHeight, gap = 8, side = null}) {
    const resolvedSide = side ?? (horizontal === 'right' ? 'left' : 'right');
    return {
        x: resolvedSide === 'left' ? x - pillWidth - gap : x + width + gap,
        y: y + Math.round((height - pillHeight) / 2),
    };
}
