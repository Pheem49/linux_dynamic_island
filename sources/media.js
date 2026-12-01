import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';
import {MprisPlayer} from 'resource:///org/gnome/shell/ui/mpris.js';

const MPRIS_PREFIX = 'org.mpris.MediaPlayer2.';

function unpackLengthUs(raw) {
    const len = typeof raw === 'number' ? raw : (raw?.deepUnpack?.() ?? raw?.unpack?.() ?? 0);
    return typeof len === 'number' && len > 0 ? len : 0;
}

function getTrackLength(player) {
    const raw = player?._playerProxy?.Metadata?.['mpris:length']
        ?? player?._playerProxy?.get_cached_property?.('Metadata')?.deepUnpack?.()?.['mpris:length'];
    return unpackLengthUs(raw);
}

function fetchTrackLength(player, callback) {
    const cached = getTrackLength(player);
    if (cached > 0) {
        callback(cached);
        return;
    }
    const proxy = player?._playerProxy;
    if (!proxy) {
        callback(0);
        return;
    }
    Gio.DBus.session.call(
        proxy.g_name,
        proxy.g_object_path,
        'org.freedesktop.DBus.Properties',
        'Get',
        new GLib.Variant('(ss)', ['org.mpris.MediaPlayer2.Player', 'Metadata']),
        null,
        Gio.DBusCallFlags.NONE,
        -1,
        null,
        (conn, res) => {
            try {
                const [val] = conn.call_finish(res).deepUnpack();
                const meta = val?.deepUnpack?.() ?? {};
                const raw = meta['mpris:length'];
                callback(unpackLengthUs(raw));
            } catch {
                callback(0);
            }
        }
    );
}

function getPlayerPosition(player, callback) {
    const proxy = player?._playerProxy;
    if (!proxy) {
        callback(0);
        return;
    }
    Gio.DBus.session.call(
        proxy.g_name,
        proxy.g_object_path,
        'org.freedesktop.DBus.Properties',
        'Get',
        new GLib.Variant('(ss)', ['org.mpris.MediaPlayer2.Player', 'Position']),
        null,
        Gio.DBusCallFlags.NONE,
        -1,
        null,
        (conn, res) => {
            try {
                const [val] = conn.call_finish(res).deepUnpack();
                const pos = val?.deepUnpack?.() ?? 0;
                callback(typeof pos === 'number' && pos >= 0 ? pos : 0);
            } catch {
                callback(0);
            }
        }
    );
}

function seekPlayer(player, positionUs) {
    const proxy = player?._playerProxy;
    if (!proxy)
        return;
    const trackId = player._playerProxy?.Metadata?.['mpris:trackid']?.deepUnpack?.()
        || '/org/mpris/MediaPlayer2/TrackList/NoTrack';
    proxy.call(
        'SetPosition',
        new GLib.Variant('(ox)', [trackId, Math.max(0, Math.round(positionUs))]),
        Gio.DBusCallFlags.NONE,
        -1,
        null,
        null
    );
}

const findApp = name => {
    if (!name)
        return null;
    const sys = Shell.AppSystem.get_default();
    const id = Shell.AppSystem.search(name)[0]?.[0];
    if (id)
        return sys.lookup_app(id);
    const clean = name.toLowerCase().replace(/\s+web\s+browser|\s+browser/g, '').trim();
    const cleanId = clean ? Shell.AppSystem.search(clean)[0]?.[0] : null;
    if (cleanId)
        return sys.lookup_app(cleanId);
    return null;
};

// Name and icon of the app playing. Browsers don't report their app (no DesktopEntry), so it's looked up by the
// player's name; YouTube is recognized from the track URL when the player sends one.
function sourceOf(player) {
    const identity = player._mprisProxy?.Identity ?? '';
    let app = player.app ?? findApp(identity);
    if (!app && player._busName) {
        const parts = player._busName.replace(MPRIS_PREFIX, '').split('.');
        if (parts[0])
            app = findApp(parts[0]);
    }
    const url = player._playerProxy?.Metadata?.['xesam:url']?.deepUnpack() ?? '';
    return {
        name: /youtube\.com|youtu\.be/.test(url) ? 'YouTube' : app?.get_name() ?? identity,
        icon: app?.get_icon() ?? 'audio-x-generic-symbolic',
    };
}

// Tracks MPRIS media players and shows the active one on the island
export class MediaSource {
    constructor(island) {
        this._island = island;
        this._players = new Map();
        this._current = null;

        Gio.DBus.session.call('org.freedesktop.DBus', '/org/freedesktop/DBus', 'org.freedesktop.DBus',
            'ListNames', null, null, Gio.DBusCallFlags.NONE, -1, null, (connection, res) => {
                const [names] = connection.call_finish(res).deepUnpack();
                names.filter(n => n.startsWith(MPRIS_PREFIX)).forEach(n => this._addPlayer(n));
            });
        // arg0 namespace match must not end with '.'
        this._nameOwnerSub = Gio.DBus.session.signal_subscribe('org.freedesktop.DBus', 'org.freedesktop.DBus',
            'NameOwnerChanged', '/org/freedesktop/DBus', 'org.mpris.MediaPlayer2',
            Gio.DBusSignalFlags.MATCH_ARG0_NAMESPACE, (connection, sender, path, iface, signal, params) => {
                const [name, oldOwner, newOwner] = params.deepUnpack();
                if (newOwner && !oldOwner)
                    this._addPlayer(name);
            });
    }

    destroy() {
        Gio.DBus.session.signal_unsubscribe(this._nameOwnerSub);
        for (const {player, handlerIds} of this._players.values())
            handlerIds.forEach(id => player.disconnect(id));
        this._players = null;
        this._current = null;
        this._island = null;
    }

    _update() {
        const player = this._current;
        if (!player) {
            this._island.setMedia(null, null);
            return;
        }
        const snapshot = {
            title: player.trackTitle ?? '',
            artists: player.trackArtists ?? [],
            coverUrl: player.trackCoverUrl ?? '',
            status: player.status ?? 'Stopped',
            lengthUs: getTrackLength(player),
            source: sourceOf(player),
        };
        const controls = {
            playPause: () => player.playPause(),
            next: () => player.next(),
            previous: () => player.previous(),
            raise: () => player.raise(),
            seek: posUs => seekPlayer(player, posUs),
            getPosition: cb => getPlayerPosition(player, cb),
            refreshLength: cb => fetchTrackLength(player, cb),
        };
        this._island.setMedia(snapshot, controls);
    }

    _addPlayer(busName) {
        // The ListNames reply can arrive after destroy()
        if (!this._players || this._players.has(busName))
            return;
        const player = new MprisPlayer(busName);
        const handlerIds = [
            player.connect('changed', () => {
                // A player that starts playing takes over the island
                if (player.status === 'Playing' || !this._current)
                    this._current = player;
                this._update();
            }),
            player.connect('closed', () => {
                this._players.delete(busName);
                if (this._current === player) {
                    const rest = [...this._players.values()].map(entry => entry.player);
                    this._current = rest.find(p => p.status === 'Playing') ?? rest[0] ?? null;
                }
                this._update();
            }),
        ];
        this._players.set(busName, {player, handlerIds});
    }
}
