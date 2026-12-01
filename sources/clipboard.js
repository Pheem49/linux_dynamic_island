import Meta from 'gi://Meta';
import St from 'gi://St';

import {ClipboardHistory} from '../lib/clipboard_history.js';

// Tracks recent clipboard text entries inside GNOME Shell and opens a quick-copy drawer on click
export class ClipboardSource {
    constructor(island, settings) {
        this._island = island;
        this._settings = settings;
        this._history = new ClipboardHistory(settings.get_int('clipboard-max-items'));
        this._ignoreNext = false;

        this._selection = global.display.get_selection();
        this._selection?.connectObject('owner-changed', (_sel, selectionType) => {
            if (selectionType === Meta.SelectionType.SELECTION_CLIPBOARD)
                this._capture();
        }, this);

        this._settings.connectObject(
            'changed::show-clipboard', () => this._sync(),
            'changed::clipboard-max-items', () => {
                this._history.setMax(this._settings.get_int('clipboard-max-items'));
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
        this._history.clear();
        this._island?.setIndicator('clipboard', null);
        this._island = null;
        this._settings = null;
    }

    _capture() {
        if (!this._settings?.get_boolean('show-clipboard'))
            return;
        if (this._ignoreNext) {
            this._ignoreNext = false;
            return;
        }
        St.Clipboard.get_default().get_text(St.ClipboardType.CLIPBOARD, (_cb, text) => {
            if (!this._island || !this._history.push(text))
                return;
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

    _buildDrawerItems() {
        return this._history.items().map(entry => ({
            label: entry.label,
            onClick: () => this._copyBack(entry.text),
            onRemove: () => {
                this._history.remove(entry.text);
                this._sync();
                if (this._history.length === 0)
                    this._island?.hideDrawer?.();
                else
                    this._island?.refreshDrawer?.('Clipboard', this._buildDrawerItems(), {onClear: () => this._clearAll()});
            },
        }));
    }

    _clearAll() {
        this._history.clear();
        this._island?.hideDrawer?.();
        this._sync();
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
                this._island?.toggleDrawer?.('Clipboard', this._buildDrawerItems(), {onClear: () => this._clearAll()});
            },
        });
    }
}
