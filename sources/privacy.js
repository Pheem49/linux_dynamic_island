import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Volume from 'resource:///org/gnome/shell/ui/status/volume.js';

// Monitors active microphone recording streams and remote/camera indicators, offering quick mic mute
export class PrivacySource {
    constructor(island, settings) {
        this._island = island;
        this._settings = settings;
        this._mixer = Volume.getMixerControl();
        this._defaultSource = null;

        this._mixer.connectObject(
            'stream-added', () => this._sync(),
            'stream-removed', () => this._sync(),
            'default-source-changed', () => this._bindDefaultSource(),
            this
        );
        Main.panel.statusArea.quickSettings?._remoteAccess?.connectObject(
            'notify::visible', () => this._sync(),
            this
        );
        this._settings.connectObject('changed::show-privacy', () => this._sync(), this);

        this._bindDefaultSource();
        this._sync();
    }

    destroy() {
        this._defaultSource?.disconnectObject(this);
        this._defaultSource = null;
        this._mixer?.disconnectObject(this);
        this._mixer = null;
        Main.panel.statusArea.quickSettings?._remoteAccess?.disconnectObject(this);
        this._settings?.disconnectObject(this);
        this._island?.setIndicator('privacy', null);
        this._island = null;
        this._settings = null;
    }

    _bindDefaultSource() {
        this._defaultSource?.disconnectObject(this);
        this._defaultSource = this._mixer?.get_default_source() ?? null;
        this._defaultSource?.connectObject('notify::is-muted', () => this._sync(), this);
        this._sync();
    }

    _hasActiveMicStream() {
        if (!this._mixer)
            return false;
        const outputs = this._mixer.get_source_outputs?.() ?? [];
        return outputs.some(stream => {
            const appId = stream.get_application_id?.() ?? '';
            return appId !== 'org.gnome.Shell' && appId !== 'org.PulseAudio.pavucontrol';
        });
    }

    _toggleMute() {
        const source = this._defaultSource ?? this._mixer?.get_default_source();
        if (!source)
            return;
        const nextMuted = !source.is_muted;
        source.change_is_muted(nextMuted);
        this._island?.toast(
            nextMuted ? 'microphone-sensitivity-muted-symbolic' : 'audio-input-microphone-symbolic',
            nextMuted ? 'Microphone Muted' : 'Microphone Unmuted',
            {color: nextMuted ? '#ff453a' : '#30d158', duration: 1800}
        );
    }

    _sync() {
        if (!this._settings?.get_boolean('show-privacy')) {
            this._island?.setIndicator('privacy', null);
            return;
        }
        const micActive = this._hasActiveMicStream();
        const camOrCast = !!Main.panel.statusArea.quickSettings?._remoteAccess?.visible;
        if (!micActive && !camOrCast) {
            this._island?.setIndicator('privacy', null);
            return;
        }
        const muted = !!this._defaultSource?.is_muted;
        this._island?.setIndicator('privacy', {
            icon: muted ? 'microphone-sensitivity-muted-symbolic' : 'audio-input-microphone-symbolic',
            color: muted ? '#ff453a' : '#ff9f0a',
            text: muted ? 'Muted' : '',
            onClick: () => this._toggleMute(),
        });
    }
}
