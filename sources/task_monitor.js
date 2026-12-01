import Gio from 'gi://Gio';

const DBUS_IFACE = `
<node>
  <interface name="org.gnome.Shell.Extensions.DynamicIsland.Tasks">
    <method name="StartTask">
      <arg type="s" direction="in" name="id"/>
      <arg type="s" direction="in" name="title"/>
      <arg type="s" direction="in" name="subtitle"/>
    </method>
    <method name="UpdateTask">
      <arg type="s" direction="in" name="id"/>
      <arg type="d" direction="in" name="progress"/>
      <arg type="s" direction="in" name="subtitle"/>
    </method>
    <method name="FinishTask">
      <arg type="s" direction="in" name="id"/>
      <arg type="b" direction="in" name="success"/>
      <arg type="s" direction="in" name="summary"/>
    </method>
  </interface>
</node>`;

// Tracks long-running CLI, build, or AI tasks reported over session D-Bus
export class TaskMonitorSource {
    constructor(island, settings) {
        this._island = island;
        this._settings = settings;
        this._tasks = new Map();

        this._dbus = Gio.DBusExportedObject.wrapJSObject(DBUS_IFACE, this);
        this._dbus.export(Gio.DBus.session, '/org/gnome/Shell/Extensions/DynamicIsland/Tasks');

        this._settings.connectObject('changed::show-task-monitor', () => this._sync(), this);
    }

    destroy() {
        this._dbus?.unexport();
        this._dbus = null;
        this._settings?.disconnectObject(this);
        this._tasks.clear();
        this._island?.setIndicator('tasks', null);
        this._island = null;
        this._settings = null;
    }

    StartTask(id, title, subtitle) {
        if (!id)
            return;
        this._tasks.set(id, {title: title || id, subtitle: subtitle || '', progress: -1});
        this._sync();
    }

    UpdateTask(id, progress, subtitle) {
        const task = this._tasks.get(id);
        if (!task)
            return;
        task.progress = typeof progress === 'number' ? progress : -1;
        if (subtitle)
            task.subtitle = subtitle;
        this._sync();
    }

    FinishTask(id, success, summary) {
        const task = this._tasks.get(id);
        const title = task?.title || id || 'Task';
        this._tasks.delete(id);
        this._sync();
        if (!this._settings?.get_boolean('show-task-monitor'))
            return;
        this._island?.toast(
            success ? 'emblem-ok-symbolic' : 'dialog-error-symbolic',
            title,
            {
                color: success ? '#30d158' : '#ff453a',
                subtitle: summary || (success ? 'Completed' : 'Failed'),
                duration: 3000,
            }
        );
    }

    _sync() {
        if (!this._settings?.get_boolean('show-task-monitor') || this._tasks.size === 0) {
            this._island?.setIndicator('tasks', null);
            return;
        }
        const first = [...this._tasks.values()][0];
        const pct = first.progress >= 0 ? ` ${Math.round(Math.min(1, first.progress) * 100)}%` : '';
        const extra = this._tasks.size > 1 ? ` (+${this._tasks.size - 1})` : '';
        this._island?.setIndicator('tasks', {
            icon: 'system-run-symbolic',
            color: '#0a84ff',
            text: `${first.title}${pct}${extra}`,
        });
    }
}
