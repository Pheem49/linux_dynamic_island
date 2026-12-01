import Gio from 'gi://Gio';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

// Monitors Do Not Disturb (show-banners) and Network / VPN connectivity
export class SystemStatusSource {
    constructor(island, settings) {
        this._island = island;
        this._settings = settings;
        this._notifSettings = new Gio.Settings({schema_id: 'org.gnome.desktop.notifications'});
        this._netMonitor = Gio.NetworkMonitor.get_default();
        this._lastNetAvailable = this._netMonitor.get_network_available();
        this._lastVpnVisible = !!Main.panel.statusArea.quickSettings?._network?._vpnIndicator?.visible;

        this._notifSettings.connectObject('changed::show-banners', () => this._syncDnd(), this);
        this._netMonitor.connectObject('network-changed', (_m, available) => this._onNetworkChanged(available), this);
        Main.panel.statusArea.quickSettings?._network?._vpnIndicator?.connectObject(
            'notify::visible', () => this._onVpnChanged(),
            this
        );
        this._settings.connectObject('changed::show-dnd', () => this._syncDnd(), this);

        this._syncDnd();
    }

    destroy() {
        this._notifSettings?.disconnectObject(this);
        this._notifSettings = null;
        this._netMonitor?.disconnectObject(this);
        this._netMonitor = null;
        Main.panel.statusArea.quickSettings?._network?._vpnIndicator?.disconnectObject(this);
        this._settings?.disconnectObject(this);
        this._island?.setIndicator('dnd', null);
        this._island = null;
        this._settings = null;
    }

    _syncDnd() {
        if (!this._settings?.get_boolean('show-dnd')) {
            this._island?.setIndicator('dnd', null);
            return;
        }
        const dndActive = !this._notifSettings.get_boolean('show-banners');
        if (!dndActive) {
            this._island?.setIndicator('dnd', null);
            return;
        }
        this._island?.setIndicator('dnd', {
            icon: 'notifications-disabled-symbolic',
            color: '#bf5af2',
            onClick: () => {
                this._notifSettings.set_boolean('show-banners', true);
                this._island?.toast('notifications-symbolic', 'Do Not Disturb Off', {duration: 1600});
            },
        });
    }

    _onNetworkChanged(available) {
        if (available === this._lastNetAvailable)
            return;
        this._lastNetAvailable = available;
        if (!this._settings?.get_boolean('show-network-status'))
            return;
        this._island?.toast(
            available ? 'network-wireless-signal-excellent-symbolic' : 'network-offline-symbolic',
            available ? 'Network Connected' : 'Network Offline',
            {color: available ? '#30d158' : '#ff453a', duration: 2200}
        );
    }

    _onVpnChanged() {
        const visible = !!Main.panel.statusArea.quickSettings?._network?._vpnIndicator?.visible;
        if (visible === this._lastVpnVisible)
            return;
        this._lastVpnVisible = visible;
        if (!this._settings?.get_boolean('show-network-status'))
            return;
        this._island?.toast(
            visible ? 'network-vpn-symbolic' : 'network-vpn-disconnected-symbolic',
            visible ? 'VPN Connected' : 'VPN Disconnected',
            {color: visible ? '#0a84ff' : '#a1a1a6', duration: 2200}
        );
    }
}
