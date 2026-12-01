import Meta from 'gi://Meta';
import St from 'gi://St';

// Tracks recent clipboard text entries inside GNOME Shell and opens a quick-copy drawer on click
export class ClipboardSource {
    constructor(island, settings) {
        this._island = island;
        this._settings = settings;
        this._history = [];
        this._ignoreNext = false;

        this._selection = global.display.get_selection();
        this._selection?.connectObject('owner-changed', (_sel, selectionType) => {
            if (selectionType === Meta.SelectionType.SELECTION_CLIPBOARD)
                this._capture();
        }, this);

        this._settings.connectObject(
            'changed::show-clipboard', () => this._sync(),
            'changed::clipboard-max-items', () => {
                this._trim();
                this._sync();
            },
            this
        );
        this._sync();
    }

    destroy() {
        this._selection?.disconnectObject(this);
        this._selection = null;
        this._settings?.disconnectObject(this);
        this._history = [];
        this._island?.setIndicator('clipboard', null);
        this._island = null;
        this._settings = null;
    }

    _trim() {
        const max = Math.max(1, this._settings?.get_int('clipboard-max-items') ?? 6);
        if (this._history.length > max)
            this._history.length = max;
    }

    _capture() {
        if (!this._settings?.get_boolean('show-clipboard'))
            return;
        if (this._ignoreNext) {
            this._ignoreNext = false;
            return;
        }
        St.Clipboard.get_default().get_text(St.ClipboardType.CLIPBOARD, (_cb, text) => {
            if (!this._island || !text)
                return;
            const trimmed = text.trim();
            if (!trimmed || trimmed.length > 2000)
                return;
            const existing = this._history.indexOf(text);
            if (existing !== -1)
                this._history.splice(existing, 1);
            this._history.unshift(text);
            this._trim();
            this._sync();
        });
    }

    _copyBack(text) {
        this._ignoreNext = true;
        St.Clipboard.get_default().set_text(St.ClipboardType.CLIPBOARD, text);
        this._island?.hideDrawer?.();
        this._island?.toast('edit-copy-symbolic', 'Copied to Clipboard', {
            subtitle: text.trim().replace(/\s+/g, ' ').slice(0, 60),
            duration: 1500,
        });
    }

    _sync() {
        if (!this._settings?.get_boolean('show-clipboard') || this._history.length === 0) {
            this._island?.setIndicator('clipboard', null);
            return;
        }
        this._island?.setIndicator('clipboard', {
            icon: 'edit-paste-symbolic',
            text: `${this._history.length}`,
            onClick: () => {
                const items = this._history.map(entry => ({
                    label: entry.trim().replace(/\s+/g, ' ').slice(0, 48),
                    onClick: () => this._copyBack(entry),
                }));
                this._island?.toggleDrawer?.('Clipboard', items);
            },
        });
    }
}
