import {lerp} from './layout.js';

export const EQ_WIDTH = {bars: 21, spectrum: 30, segments: 23, solid: 30, wave: 30, ribbon: 30};
export const EQ_HEIGHT = 18;
export const EQ_LEVELS = 8;

// Gradient for the accent: the top is shifted toward yellow and lighter, so #ff6a00 gives #ffc24a -> #ff6a00
export function accentGradient(hex) {
    const rgb = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255);
    const [r, g, b] = rgb;
    const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min, l = (max + min) / 2;
    const s = d ? d / (1 - Math.abs(2 * l - 1)) : 0;
    const h = !d ? 0 : max === r ? (g - b) / d : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
    const hue = (h * 60 + 15 + 360) % 360, light = Math.min(l + 0.14, 0.9);
    const a = s * Math.min(light, 1 - light);
    const k = n => (n + hue / 30) % 12;
    return [[0, 8, 4].map(n => light - a * Math.max(-1, Math.min(k(n) - 3, 9 - k(n), 1))), rgb];
}

// Pure equalizer state model; decoupled from Clutter/Cairo so it can be unit-tested.
export class VisualizerModel {
    constructor(count = EQ_LEVELS) {
        this.count = count;
        this.levels = new Array(count).fill(0);
        this.targets = new Array(count).fill(0);
        this.phase = 0;
    }

    tick(playing, rng = Math.random) {
        this.targets = this.targets.map(() => playing ? 0.15 + rng() * 0.85 : 0);
    }

    step(dt, playing) {
        const ease = 1 - Math.exp(-dt * 10);
        let moving = !!playing;
        this.levels = this.levels.map((level, i) => {
            const next = level + (this.targets[i] - level) * ease;
            if (Math.abs(next - level) > 0.001)
                moving = true;
            return next;
        });
        if (playing)
            this.phase += dt * 5;
        return moving;
    }

    // Level at x (0..1) between the sample points, cosine-smoothed
    levelAt(x) {
        const t = x * (this.count - 1);
        const i = Math.min(Math.floor(t), this.count - 2);
        const f = (1 - Math.cos((t - i) * Math.PI)) / 2;
        return lerp(this.levels[i], this.levels[i + 1], f);
    }
}
