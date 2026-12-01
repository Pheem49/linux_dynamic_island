import Gio from 'gi://Gio';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {processNotification} from '../lib/notification_filter.js';

// Shows desktop and application notifications in the Dynamic Island
export class NotificationSource {
    constructor(island, settings) {
        this._island = island;
        this._settings = settings;
        this._sources = new Set();
        this._observedNotifications = new Set();
        this._recentNotifications = new WeakMap();
        this._originalBannerBlocked = Main.messageTray?.bannerBlocked ?? false;

        this._settings.connectObject(
            'changed::show-notifications', () => this._sync(),
            'changed::hide-native-banners', () => this._syncBanners(),
            this
        );

        this._initSourceTracking();
        this._sync();
    }

    _initSourceTracking() {
        if (!Main.messageTray)
            return;

        for (const source of Main.messageTray.getSources())
            this._addSource(source);

        Main.messageTray.connectObject(
            'source-added', (_tray, source) => this._addSource(source),
            'source-removed', (_tray, source) => this._removeSource(source),
            this
        );
    }

    _addSource(source) {
        if (!source || this._sources.has(source))
            return;
        this._sources.add(source);

        source.connectObject(
            'notification-request-banner', (_src, notification) => this._onNotification(source, notification),
            'notification-added', (_src, notification) => this._onNotification(source, notification),
            'destroy', () => this._removeSource(source),
            this
        );

        if (Array.isArray(source.notifications)) {
            for (const notif of source.notifications)
                this._observeNotification(source, notif);
        }
    }

    _observeNotification(source, notification) {
        if (!notification || this._observedNotifications.has(notification))
            return;
        this._observedNotifications.add(notification);

        notification.connectObject(
            'notify::title', () => this._onNotification(source, notification),
            'notify::body', () => this._onNotification(source, notification),
            'destroy', () => this._observedNotifications.delete(notification),
            this
        );
    }

    _removeSource(source) {
        if (!this._sources.has(source))
            return;
        this._sources.delete(source);
        source.disconnectObject(this);
    }

    _onNotification(source, notification) {
        if (!this._settings?.get_boolean('show-notifications'))
            return;
        if (!notification)
            return;

        this._observeNotification(source, notification);

        const filtered = processNotification(
            {
                rawTitle: notification.title,
                rawBody: notification.bannerBodyText ?? notification.body,
                fallbackTitle: source.title ?? (source.app ? source.app.get_name() : ''),
                appCandidates: [source.app?.get_id?.(), source.app?.get_name?.(), source.title],
            },
            this._settings.get_strv('notification-blocked-apps'),
            this._recentNotifications,
            notification,
            Date.now()
        );
        if (!filtered)
            return;
        const {title, body} = filtered;

        const icon = notification.gicon ??
                     source.icon ??
                     (source.get_icon ? source.get_icon() : null) ??
                     (source.app ? source.app.get_icon() : null) ??
                     'dialog-information-symbolic';

        const actions = (notification.actions ?? [])
            .filter(a => a?.label)
            .slice(0, 3)
            .map(a => ({
                label: a.label,
                onClick: () => (a.activate ? a.activate() : a.callback?.()),
            }));

        this._island.toast(icon, title, {
            subtitle: body,
            notification,
            actions,
            duration: 4500,
        });
    }

    _sync() {
        this._syncBanners();
    }

    _syncBanners() {
        if (!Main.messageTray)
            return;

        const hide = this._settings.get_boolean('show-notifications') &&
                     this._settings.get_boolean('hide-native-banners');
        Main.messageTray.bannerBlocked = hide;
    }

    destroy() {
        if (Main.messageTray) {
            Main.messageTray.bannerBlocked = this._originalBannerBlocked;
            Main.messageTray.disconnectObject(this);
        }

        for (const notif of this._observedNotifications)
            notif.disconnectObject(this);
        this._observedNotifications.clear();

        for (const source of this._sources)
            source.disconnectObject(this);
        this._sources.clear();

        this._settings?.disconnectObject(this);
        this._island = null;
        this._settings = null;
    }
}
