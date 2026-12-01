import Gio from 'gi://Gio';

// Shared D-Bus export lifecycle adapter for D-Bus-backed sources (TimerSource, TaskMonitorSource).
export function exportDbusService(ifaceXml, objectPath, handler, bus = Gio.DBus.session) {
    const exported = Gio.DBusExportedObject.wrapJSObject(ifaceXml, handler);
    exported.export(bus, objectPath);
    return {
        unexport() {
            exported.unexport();
        },
    };
}
