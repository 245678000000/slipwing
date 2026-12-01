import AppKit
import ApplicationServices

func focusedTitle(_ pid: pid_t) -> String? {
    let axApp = AXUIElementCreateApplication(pid)
    var window: CFTypeRef?
    guard AXUIElementCopyAttributeValue(axApp, kAXFocusedWindowAttribute as CFString, &window) == .success,
          let window, CFGetTypeID(window) == AXUIElementGetTypeID() else { return nil }
    var title: CFTypeRef?
    guard AXUIElementCopyAttributeValue(window as! AXUIElement, kAXTitleAttribute as CFString, &title) == .success else { return nil }
    return title as? String
}

let arguments = CommandLine.arguments
if arguments.count == 5 && arguments[1] == "--watch" {
    let ready = URL(fileURLWithPath: arguments[2])
    let stop = arguments[3]
    let target = pid_t(arguments[4])!
    let workspace = NSWorkspace.shared
    guard let before = workspace.frontmostApplication?.processIdentifier, before != target else {
        print("{\"error\":\"target unexpectedly in foreground before test\"}")
        exit(2)
    }
    let title = focusedTitle(before)
    let beforeMouse = CGEvent(source: nil)?.location
    var processChanged = false, windowChanged = false, mouseChanged = false, activated = false
    var samples = 0
    let listener = workspace.notificationCenter.addObserver(forName: NSWorkspace.didActivateApplicationNotification, object: nil, queue: nil) { note in
        if (note.userInfo?[NSWorkspace.applicationUserInfoKey] as? NSRunningApplication)?.processIdentifier == target { activated = true }
    }
    try! Data("ready".utf8).write(to: ready, options: .atomic)
    let limit = Date().addingTimeInterval(60)
    repeat {
        let front = workspace.frontmostApplication?.processIdentifier
        processChanged = processChanged || front != before
        if front == before, let title { windowChanged = windowChanged || focusedTitle(before) != title }
        mouseChanged = mouseChanged || CGEvent(source: nil)?.location != beforeMouse
        samples += 1
        RunLoop.current.run(until: Date().addingTimeInterval(0.035))
    } while Date() < limit && !FileManager.default.fileExists(atPath: stop)
    workspace.notificationCenter.removeObserver(listener)
    let result: [String: Any] = [
        "samples": samples, "foreground_app_unchanged": !processChanged, "foreground_window_observed": title != nil,
        "foreground_window_unchanged": title != nil && !windowChanged, "target_activated": activated,
        "pointer_observed": beforeMouse != nil, "pointer_unchanged": beforeMouse != nil && !mouseChanged,
    ]
    print(String(data: try! JSONSerialization.data(withJSONObject: result, options: .sortedKeys), encoding: .utf8)!)
    exit(0)
}

guard arguments.count == 3 else { exit(2) }
let resultURL = URL(fileURLWithPath: arguments[1])
let title = arguments[2]
let app = NSApplication.shared
_ = app.setActivationPolicy(.regular)
let window = NSWindow(contentRect: NSRect(x: 96, y: 96, width: 450, height: 128),
                      styleMask: [.titled, .closable, .miniaturizable], backing: .buffered, defer: false)
window.title = title
window.isReleasedWhenClosed = false
let field = NSTextField(frame: NSRect(x: 28, y: 52, width: 394, height: 28))
field.isEditable = true
field.stringValue = "not written"
field.setAccessibilityLabel("Transfer Text")
field.setAccessibilityIdentifier("slipwing.fixture.transfer")
window.contentView?.addSubview(field)
window.orderBack(nil)
var last = ""
let timer = Timer.scheduledTimer(withTimeInterval: 0.05, repeats: true) { _ in
    if field.stringValue != last {
        last = field.stringValue
        try? Data(last.utf8).write(to: resultURL, options: .atomic)
    }
}
app.run()
timer.invalidate()
