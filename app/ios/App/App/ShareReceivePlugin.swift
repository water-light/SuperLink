import Foundation
import UIKit
import UniformTypeIdentifiers
import Capacitor

@objc(ShareReceivePlugin)
public final class ShareReceivePlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "ShareReceivePlugin"
    public let jsName = "ShareReceive"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "getPendingShare", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "clearPendingShare", returnType: CAPPluginReturnPromise)
    ]

    public static let appGroupIdentifier = "group.com.superlink.app"
    public static let shareScheme = "superlink"
    public static let pasteboardManifestType = "com.superlink.share.manifest"
    public static let pasteboardBlobPrefix = "com.superlink.share.blob."

    private static let lock = NSLock()
    private static weak var activeInstance: ShareReceivePlugin?
    private static var pendingPayload: [String: Any]?
    private static var lastHandledShareId: String = ""
    private var becomeActiveObserver: NSObjectProtocol?

    public override func load() {
        super.load()
        Self.lock.lock()
        Self.activeInstance = self
        Self.lock.unlock()

        becomeActiveObserver = NotificationCenter.default.addObserver(
            forName: UIApplication.didBecomeActiveNotification,
            object: nil,
            queue: .main
        ) { _ in
            // Fallback pickup if user switched back manually after Share Extension prepared pasteboard handoff
            if UIPasteboard.general.data(forPasteboardType: Self.pasteboardManifestType) != nil {
                SharelibPlugin.suppressClipboardAutoSync(seconds: 3.0)
                if let payload = Self.consumeFromPasteboard(expectedId: UUID().uuidString),
                   let sid = payload["id"] as? String {
                    Self.deliverPayload(payload, shareId: sid)
                }
            }
        }
    }

    deinit {
        if let o = becomeActiveObserver {
            NotificationCenter.default.removeObserver(o)
        }
        Self.lock.lock()
        if Self.activeInstance === self {
            Self.activeInstance = nil
        }
        Self.lock.unlock()
    }

    @objc func getPendingShare(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            Self.lock.lock()
            var payload = Self.pendingPayload
            Self.lock.unlock()

            if payload == nil, UIPasteboard.general.data(forPasteboardType: Self.pasteboardManifestType) != nil {
                SharelibPlugin.suppressClipboardAutoSync(seconds: 3.0)
                if let consumed = Self.consumeFromPasteboard(expectedId: UUID().uuidString),
                   let sid = consumed["id"] as? String {
                    Self.lock.lock()
                    Self.lastHandledShareId = sid
                    Self.pendingPayload = consumed
                    Self.lock.unlock()
                    payload = consumed
                }
            }

            if let payload = payload {
                call.resolve(["payload": payload])
            } else {
                call.resolve(["payload": NSNull()])
            }
        }
    }

    @objc func clearPendingShare(_ call: CAPPluginCall) {
        Self.lock.lock()
        Self.pendingPayload = nil
        Self.lock.unlock()
        call.resolve()
    }

    // MARK: - Incoming URL & Document Entry Points (called from SceneDelegate)

    @discardableResult
    public static func handleIncomingURLs(_ urls: [URL]) -> Bool {
        guard !urls.isEmpty else { return false }

        // 1. Check custom URL scheme from Share Extension / Shortcuts: superlink://share?...
        if let schemeURL = urls.first(where: { $0.scheme?.lowercased() == shareScheme }) {
            return handleShareSchemeURL(schemeURL)
        }

        // 2. Check file:// URLs from iOS "Open in SuperLink" / Files app (CFBundleDocumentTypes)
        let fileURLs = urls.filter { $0.isFileURL }
        if !fileURLs.isEmpty {
            return handleIncomingFileURLs(fileURLs)
        }

        return false
    }

    private static func handleShareSchemeURL(_ url: URL) -> Bool {
        guard let components = URLComponents(url: url, resolvingAgainstBaseURL: false) else {
            return false
        }
        let host = (components.host ?? "").lowercased()
        let path = components.path.lowercased()
        guard host == "share" || path.contains("share") else {
            return false
        }

        let queryItems = components.queryItems ?? []
        func queryVal(_ name: String) -> String? {
            queryItems.first(where: { $0.name == name })?.value
        }

        let source = (queryVal("source") ?? "").lowercased()
        let shareId = queryVal("id") ?? UUID().uuidString

        // Prevent duplicate dispatch for the exact same share session
        lock.lock()
        let alreadyHandled = (!shareId.isEmpty && shareId == lastHandledShareId)
        lock.unlock()
        if alreadyHandled {
            return true
        }

        // Suppress clipboard auto-sync briefly so reading handoff pasteboard doesn't echo
        SharelibPlugin.suppressClipboardAutoSync(seconds: 3.0)

        // Tier 1: App Group shared container (available on paid Apple Developer profiles)
        if source == "appgroup", let payload = consumeFromAppGroup(shareId: shareId) {
            deliverPayload(payload, shareId: shareId)
            return true
        }

        // Tier 2: UIPasteboard handoff (works on free Apple ID + Sideloadly!)
        if source == "pasteboard" || source == "ext" {
            if let payload = consumeFromPasteboard(expectedId: shareId) {
                deliverPayload(payload, shareId: shareId)
                return true
            }
        }

        // Tier 3: Inline query text / url (zero pasteboard prompt for text/links or Shortcuts)
        let inlineText = (queryVal("text") ?? queryVal("url") ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let inlineSubject = queryVal("subject") ?? ""
        if !inlineText.isEmpty {
            let payload: [String: Any] = [
                "id": shareId,
                "action": "SEND",
                "mimeType": "text/plain",
                "subject": inlineSubject,
                "text": inlineText,
                "files": [],
                "receivedAt": Int(Date().timeIntervalSince1970 * 1000)
            ]
            deliverPayload(payload, shareId: shareId)
            return true
        }

        // Fallback: try reading standard image or string from pasteboard if launched via superlink://share
        if let payload = consumeFallbackGeneralPasteboard(shareId: shareId) {
            deliverPayload(payload, shareId: shareId)
            return true
        }

        return true
    }

    private static func handleIncomingFileURLs(_ urls: [URL]) -> Bool {
        let shareId = UUID().uuidString
        guard let destDir = prepareIncomingDir(shareId: shareId) else { return false }

        var items: [[String: Any]] = []
        for (idx, fileURL) in urls.enumerated() {
            let accessed = fileURL.startAccessingSecurityScopedResource()
            defer {
                if accessed { fileURL.stopAccessingSecurityScopedResource() }
            }

            let rawName = fileURL.lastPathComponent.isEmpty ? "shared_\(idx + 1)" : fileURL.lastPathComponent
            let safeName = sanitizeFilename(rawName)
            let destURL = uniqueDestinationURL(in: destDir, preferredName: safeName)

            do {
                try FileManager.default.copyItem(at: fileURL, to: destURL)
                let size = (try? FileManager.default.attributesOfItem(atPath: destURL.path)[.size] as? Int64) ?? 0
                let mime = detectMimeType(for: destURL)
                items.append([
                    "name": destURL.lastPathComponent,
                    "size": size,
                    "mimeType": mime,
                    "uri": fileURL.absoluteString,
                    "localPath": destURL.path
                ])
            } catch {
                continue
            }
        }

        guard !items.isEmpty else { return false }
        let primaryMime = (items.first?["mimeType"] as? String) ?? "application/octet-stream"
        let payload: [String: Any] = [
            "id": shareId,
            "action": items.count > 1 ? "SEND_MULTIPLE" : "SEND",
            "mimeType": primaryMime,
            "subject": "",
            "text": "",
            "files": items,
            "receivedAt": Int(Date().timeIntervalSince1970 * 1000)
        ]
        deliverPayload(payload, shareId: shareId)
        return true
    }

    // MARK: - Handoff Readers (App Group + UIPasteboard)

    private static func consumeFromAppGroup(shareId: String) -> [String: Any]? {
        guard let container = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: appGroupIdentifier) else {
            return nil
        }
        let shareDir = container.appendingPathComponent("SuperLinkShare/\(shareId)", isDirectory: true)
        let manifestURL = shareDir.appendingPathComponent("manifest.json")
        guard let manifestData = try? Data(contentsOf: manifestURL),
              let manifest = try? JSONSerialization.jsonObject(with: manifestData) as? [String: Any],
              let destDir = prepareIncomingDir(shareId: shareId) else {
            return nil
        }

        var outFiles: [[String: Any]] = []
        if let rawFiles = manifest["files"] as? [[String: Any]] {
            for item in rawFiles {
                guard let relName = item["storedName"] as? String else { continue }
                let srcURL = shareDir.appendingPathComponent(relName)
                guard FileManager.default.fileExists(atPath: srcURL.path) else { continue }
                let displayName = sanitizeFilename((item["name"] as? String) ?? relName)
                let destURL = uniqueDestinationURL(in: destDir, preferredName: displayName)
                do {
                    try FileManager.default.copyItem(at: srcURL, to: destURL)
                    let size = (try? FileManager.default.attributesOfItem(atPath: destURL.path)[.size] as? Int64) ?? 0
                    let mime = (item["mimeType"] as? String) ?? detectMimeType(for: destURL)
                    outFiles.append([
                        "name": destURL.lastPathComponent,
                        "size": size,
                        "mimeType": mime,
                        "uri": destURL.absoluteString,
                        "localPath": destURL.path
                    ])
                } catch {
                    continue
                }
            }
        }

        try? FileManager.default.removeItem(at: shareDir)

        let text = (manifest["text"] as? String) ?? ""
        let subject = (manifest["subject"] as? String) ?? ""
        guard !outFiles.isEmpty || !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            return nil
        }

        let primaryMime = (outFiles.first?["mimeType"] as? String) ?? "text/plain"
        return [
            "id": shareId,
            "action": outFiles.count > 1 ? "SEND_MULTIPLE" : "SEND",
            "mimeType": primaryMime,
            "subject": subject,
            "text": text,
            "files": outFiles,
            "receivedAt": Int(Date().timeIntervalSince1970 * 1000)
        ]
    }

    private static func consumeFromPasteboard(expectedId: String) -> [String: Any]? {
        let pb = UIPasteboard.general
        guard let manifestData = pb.data(forPasteboardType: pasteboardManifestType),
              let manifest = try? JSONSerialization.jsonObject(with: manifestData) as? [String: Any] else {
            return nil
        }

        let manifestId = (manifest["id"] as? String) ?? expectedId
        let text = (manifest["text"] as? String) ?? ""
        let subject = (manifest["subject"] as? String) ?? ""
        let rawFiles = (manifest["files"] as? [[String: Any]]) ?? []

        var outFiles: [[String: Any]] = []
        if !rawFiles.isEmpty, let destDir = prepareIncomingDir(shareId: manifestId) {
            for (idx, item) in rawFiles.enumerated() {
                let blobKey = (item["blobKey"] as? String) ?? "\(pasteboardBlobPrefix)\(idx)"
                guard let blobData = pb.data(forPasteboardType: blobKey), !blobData.isEmpty else {
                    continue
                }
                let displayName = sanitizeFilename((item["name"] as? String) ?? "shared_\(idx + 1).bin")
                let destURL = uniqueDestinationURL(in: destDir, preferredName: displayName)
                do {
                    try blobData.write(to: destURL, options: .atomic)
                    let mime = (item["mimeType"] as? String) ?? detectMimeType(for: destURL)
                    outFiles.append([
                        "name": destURL.lastPathComponent,
                        "size": Int64(blobData.count),
                        "mimeType": mime,
                        "uri": destURL.absoluteString,
                        "localPath": destURL.path
                    ])
                } catch {
                    continue
                }
            }
        }

        // Clear our temporary handoff payload so it doesn't linger in system clipboard
        pb.items = []

        guard !outFiles.isEmpty || !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            return nil
        }

        let primaryMime = (outFiles.first?["mimeType"] as? String) ?? "text/plain"
        return [
            "id": manifestId,
            "action": outFiles.count > 1 ? "SEND_MULTIPLE" : "SEND",
            "mimeType": primaryMime,
            "subject": subject,
            "text": text,
            "files": outFiles,
            "receivedAt": Int(Date().timeIntervalSince1970 * 1000)
        ]
    }

    private static func consumeFallbackGeneralPasteboard(shareId: String) -> [String: Any]? {
        let pb = UIPasteboard.general
        if pb.hasImages, let image = pb.image, let data = image.pngData(), let destDir = prepareIncomingDir(shareId: shareId) {
            let name = "screenshot_\(Int(Date().timeIntervalSince1970)).png"
            let destURL = uniqueDestinationURL(in: destDir, preferredName: name)
            if (try? data.write(to: destURL, options: .atomic)) != nil {
                return [
                    "id": shareId,
                    "action": "SEND",
                    "mimeType": "image/png",
                    "subject": "",
                    "text": "",
                    "files": [[
                        "name": destURL.lastPathComponent,
                        "size": Int64(data.count),
                        "mimeType": "image/png",
                        "uri": destURL.absoluteString,
                        "localPath": destURL.path
                    ]],
                    "receivedAt": Int(Date().timeIntervalSince1970 * 1000)
                ]
            }
        }
        if pb.hasStrings, let str = pb.string?.trimmingCharacters(in: .whitespacesAndNewlines), !str.isEmpty {
            return [
                "id": shareId,
                "action": "SEND",
                "mimeType": "text/plain",
                "subject": "",
                "text": str,
                "files": [],
                "receivedAt": Int(Date().timeIntervalSince1970 * 1000)
            ]
        }
        return nil
    }

    private static func deliverPayload(_ payload: [String: Any], shareId: String) {
        lock.lock()
        lastHandledShareId = shareId
        pendingPayload = payload
        let plugin = activeInstance
        lock.unlock()

        DispatchQueue.main.async {
            plugin?.notifyListeners("shareReceived", data: payload, retainUntilConsumed: true)
        }
    }

    // MARK: - File Helpers

    private static func prepareIncomingDir(shareId: String) -> URL? {
        guard let caches = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first else {
            return nil
        }
        let base = caches.appendingPathComponent("SuperLinkIncoming", isDirectory: true)
        // Clean stale folders older than 6 hours so caches stay lean
        if let existing = try? FileManager.default.contentsOfDirectory(
            at: base,
            includingPropertiesForKeys: [.contentModificationDateKey],
            options: [.skipsHiddenFiles]
        ) {
            let cutoff = Date().addingTimeInterval(-6 * 3600)
            for item in existing {
                if let vals = try? item.resourceValues(forKeys: [.contentModificationDateKey]),
                   let mdate = vals.contentModificationDate,
                   mdate < cutoff {
                    try? FileManager.default.removeItem(at: item)
                }
            }
        }

        let dir = base.appendingPathComponent(sanitizeFilename(shareId), isDirectory: true)
        do {
            try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
            return dir
        } catch {
            return nil
        }
    }

    private static func sanitizeFilename(_ raw: String) -> String {
        let invalid = CharacterSet(charactersIn: "/\\:*?\"<>|\r\n\t")
        let cleaned = raw.components(separatedBy: invalid).joined(separator: "_").trimmingCharacters(in: .whitespacesAndNewlines)
        return cleaned.isEmpty ? "shared_file" : String(cleaned.prefix(160))
    }

    private static func uniqueDestinationURL(in dir: URL, preferredName: String) -> URL {
        let initial = dir.appendingPathComponent(preferredName)
        if !FileManager.default.fileExists(atPath: initial.path) {
            return initial
        }
        let base = (preferredName as NSString).deletingPathExtension
        let ext = (preferredName as NSString).pathExtension
        for idx in 1...999 {
            let candidateName = ext.isEmpty ? "\(base)_\(idx)" : "\(base)_\(idx).\(ext)"
            let candidate = dir.appendingPathComponent(candidateName)
            if !FileManager.default.fileExists(atPath: candidate.path) {
                return candidate
            }
        }
        return dir.appendingPathComponent("\(UUID().uuidString)_\(preferredName)")
    }

    private static func detectMimeType(for url: URL) -> String {
        let ext = url.pathExtension
        if !ext.isEmpty, let ut = UTType(filenameExtension: ext), let mime = ut.preferredMIMEType {
            return mime
        }
        return "application/octet-stream"
    }
}

