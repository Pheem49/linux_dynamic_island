import * as Volume from 'resource:///org/gnome/shell/ui/status/volume.js';

// Audio output adapter for scroll-to-volume without leaking Volume.getMixerControl() into Island.
export function adjustOutputVolume(delta) {
    const mixer = Volume.getMixerControl();
    const sink = mixer?.get_default_sink();
    if (!sink)
        return null;
    const maxVol = mixer.get_vol_max_norm();
    const step = Math.round(maxVol * 0.05);
    const nextVol = Math.max(0, Math.min(maxVol, sink.volume + delta * step));
    sink.volume = nextVol;
    sink.push_volume();
    if (sink.is_muted && delta > 0)
        sink.change_is_muted(false);
    const level = maxVol > 0 ? nextVol / maxVol : 0;
    const iconName = level <= 0 ? 'audio-volume-muted-symbolic'
        : level < 0.33 ? 'audio-volume-low-symbolic'
        : level < 0.66 ? 'audio-volume-medium-symbolic'
        : 'audio-volume-high-symbolic';
    return {iconName, level};
}
