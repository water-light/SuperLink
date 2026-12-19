import Foundation
import UIKit
import UniformTypeIdentifiers

@objc protocol SuperLinkApplicationURLOpener: AnyObject {
    @objc(openURL:options:completionHandler:)
    optional func superlinkOpenURL(
        _ url: NSURL,
        options: NSDictionary,
        completionHandler: ((Bool) -> Void)?
    )
}

@objc(ShareViewController)
final class ShareViewController: UIViewController {
    private static let appGroupIdentifier = "group.com.superlink.app"
    private static let pasteboardManifestType = "com.superlink.share.manifest"
    private static let pasteboardBlobPrefix = "com.superlink.share.blob."
    private static let maxPasteboardTotalBytes = 35 * 1024 * 1024 // 35 MiB safe Share Extension budget

    private var didStartProcessing = false
    private let statusLabel = UILabel()
    private let spinner = UIActivityIndicatorView(style: .medium)
    private let closeButton = UIButton(type: .system)

    private struct ExtractedFile {
        let name: String
        let mimeType: String
        let data: Data
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        setupUI()
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        guard !didStartProcessing else { return }
        didStartProcessing = true
        processIncomingShare()
    }

    // MARK: - Minimal Translucent Native Handoff Card

    private func setupUI() {
        view.backgroundColor = UIColor.black.withAlphaComponent(0.28)

        let card = UIVisualEffectView(effect: UIBlurEffect(style: .systemMaterial))
        card.translatesAutoresizingMaskIntoConstraints = false
        card.layer.cornerRadius = 20
        card.clipsToBounds = true

        spinner.translatesAutoresizingMaskIntoConstraints = false
        spinner.startAnimating()

        statusLabel.translatesAutoresizingMaskIntoConstraints = false
        statusLabel.text = "正在发送到 SuperLink…"
        statusLabel.font = UIFont.systemFont(ofSize: 15, weight: .semibold)
        statusLabel.textColor = .label
        statusLabel.textAlignment = .center
        statusLabel.numberOfLines = 0

        closeButton.translatesAutoresizingMaskIntoConstraints = false
        closeButton.setTitle("完成", for: .normal)
        closeButton.titleLabel?.font = UIFont.systemFont(ofSize: 15, weight: .semibold)
        closeButton.isHidden = true
        closeButton.addTarget(self, action: #selector(handleCloseTap), for: .touchUpInside)

        let stack = UIStackView(arrangedSubviews: [spinner, statusLabel, closeButton])
        stack.translatesAutoresizingMaskIntoConstraints = false
        stack.axis = .vertical
        stack.alignment = .center
        stack.spacing = 12

        card.contentView.addSubview(stack)
        view.addSubview(card)

        NSLayoutConstraint.activate([
            card.centerXAnchor.constraint(equalTo: view.centerXAnchor),
            card.centerYAnchor.constraint(equalTo: view.centerYAnchor),
            card.widthAnchor.constraint(lessThanOrEqualToConstant: 300),
            card.widthAnchor.constraint(greaterThanOrEqualToConstant: 210),

            stack.topAnchor.constraint(equalTo: card.contentView.topAnchor, constant: 22),
            stack.bottomAnchor.constraint(equalTo: card.contentView.bottomAnchor, constant: -22),
            stack.leadingAnchor.constraint(equalTo: card.contentView.leadingAnchor, constant: 20),
            stack.trailingAnchor.constraint(equalTo: card.contentView.trailingAnchor, constant: -20)
        ])
    }

    @objc private func handleCloseTap() {
        extensionContext?.completeRequest(returningItems: nil, completionHandler: nil)
    }

    private func showMessageAndAllowClose(_ message: String) {
        DispatchQueue.main.async {
            self.spinner.stopAnimating()
            self.spinner.isHidden = true
            self.statusLabel.text = message
            self.closeButton.isHidden = false
        }
    }

    // MARK: - Attachment Extraction

    private func processIncomingShare() {
        guard let inputItems = extensionContext?.inputItems as? [NSExtensionItem], !inputItems.isEmpty else {
            finishExtension()
            return
        }

        let shareId = UUID().uuidString
        let subject = inputItems.compactMap { $0.attributedTitle?.string }.first?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""

        var providers: [NSItemProvider] = []
        for item in inputItems {
            if let attachments = item.attachments {
                providers.append(contentsOf: attachments)
            }
        }

        guard !providers.isEmpty else {
            let fallbackText = inputItems.compactMap { $0.attributedContentText?.string }.joined(separator: "\n").trimmingCharacters(in: .whitespacesAndNewlines)
            if !fallbackText.isEmpty {
                handoffToHostApp(shareId: shareId, subject: subject, texts: [fallbackText], files: [])
            } else {
                finishExtension()
            }
            return
        }

        let group = DispatchGroup()
        let collectLock = NSLock()
        var extractedFiles: [ExtractedFile] = []
        var extractedTexts: [String] = []
        var skippedLargeCount = 0
        var accumulatedBytes = 0
        let hasAppGroup = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: Self.appGroupIdentifier) != nil
        let maxSingleBytes = hasAppGroup ? (200 * 1024 * 1024) : Self.maxPasteboardTotalBytes

        for (index, provider) in providers.enumerated() {
            if provider.hasItemConformingToTypeIdentifier(UTType.image.identifier) {
                group.enter()
                extractImage(from: provider, index: index, maxBytes: maxSingleBytes) { result in
                    collectLock.lock()
                    switch result {
                    case .file(let file):
                        if hasAppGroup || accumulatedBytes + file.data.count <= Self.maxPasteboardTotalBytes {
                            accumulatedBytes += file.data.count
                            extractedFiles.append(file)
                        } else {
                            skippedLargeCount += 1
                        }
                    case .tooLarge:
                        skippedLargeCount += 1
                    case .none:
                        break
                    }
                    collectLock.unlock()
                    group.leave()
                }
            } else if provider.hasItemConformingToTypeIdentifier(UTType.fileURL.identifier) {
                group.enter()
                extractFile(from: provider, typeIdentifier: UTType.fileURL.identifier, index: index, maxBytes: maxSingleBytes) { result in
                    collectLock.lock()
                    switch result {
                    case .file(let file):
                        if hasAppGroup || accumulatedBytes + file.data.count <= Self.maxPasteboardTotalBytes {
                            accumulatedBytes += file.data.count
                            extractedFiles.append(file)
                        } else {
                            skippedLargeCount += 1
                        }
                    case .tooLarge:
                        skippedLargeCount += 1
                    case .none:
                        break
                    }
                    collectLock.unlock()
                    group.leave()
                }
            } else if provider.hasItemConformingToTypeIdentifier(UTType.movie.identifier) ||
                      provider.hasItemConformingToTypeIdentifier(UTType.pdf.identifier) ||
                      provider.hasItemConformingToTypeIdentifier(UTType.archive.identifier) {
                let targetType: String
                if provider.hasItemConformingToTypeIdentifier(UTType.movie.identifier) {
                    targetType = UTType.movie.identifier
                } else if provider.hasItemConformingToTypeIdentifier(UTType.pdf.identifier) {
                    targetType = UTType.pdf.identifier
                } else {
                    targetType = UTType.archive.identifier
                }
                group.enter()
                extractFile(from: provider, typeIdentifier: targetType, index: index, maxBytes: maxSingleBytes) { result in
                    collectLock.lock()
                    switch result {
                    case .file(let file):
                        if hasAppGroup || accumulatedBytes + file.data.count <= Self.maxPasteboardTotalBytes {
                            accumulatedBytes += file.data.count
                            extractedFiles.append(file)
                        } else {
                            skippedLargeCount += 1
                        }
                    case .tooLarge:
                        skippedLargeCount += 1
                    case .none:
                        break
                    }
                    collectLock.unlock()
                    group.leave()
                }
            } else if provider.hasItemConformingToTypeIdentifier(UTType.url.identifier) {
                group.enter()
                provider.loadItem(forTypeIdentifier: UTType.url.identifier, options: nil) { item, _ in
                    var found: String?
                    if let url = item as? URL {
                        found = url.absoluteString
                    } else if let str = item as? String {
                        found = str
                    }
                    if let found = found, !found.isEmpty {
                        collectLock.lock()
                        extractedTexts.append(found)
                        collectLock.unlock()
                    }
                    group.leave()
                }
            } else if provider.hasItemConformingToTypeIdentifier(UTType.plainText.identifier) {
                group.enter()
                provider.loadItem(forTypeIdentifier: UTType.plainText.identifier, options: nil) { item, _ in
                    if let text = item as? String, !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                        collectLock.lock()
                        extractedTexts.append(text)
                        collectLock.unlock()
                    }
                    group.leave()
                }
            } else if provider.hasItemConformingToTypeIdentifier(UTType.data.identifier) {
                group.enter()
                extractFile(from: provider, typeIdentifier: UTType.data.identifier, index: index, maxBytes: maxSingleBytes) { result in
                    collectLock.lock()
                    switch result {
                    case .file(let file):
                        if hasAppGroup || accumulatedBytes + file.data.count <= Self.maxPasteboardTotalBytes {
                            accumulatedBytes += file.data.count
                            extractedFiles.append(file)
                        } else {
                            skippedLargeCount += 1
                        }
                    case .tooLarge:
                        skippedLargeCount += 1
                    case .none:
                        break
                    }
                    collectLock.unlock()
                    group.leave()
                }
            }
        }

        group.notify(queue: .global(qos: .userInitiated)) { [weak self] in
            guard let self = self else { return }
            if extractedFiles.isEmpty && extractedTexts.isEmpty {
                if skippedLargeCount > 0 {
                    self.showMessageAndAllowClose("文件超过 35MB 免费签名中转上限。\n请打开 SuperLink App 直接选择文件高速发送。")
                } else {
                    self.showMessageAndAllowClose("未检测到可分享的图片、文件或文本")
                }
                return
            }
            self.handoffToHostApp(shareId: shareId, subject: subject, texts: extractedTexts, files: extractedFiles)
        }
    }

    private enum ExtractResult {
        case file(ExtractedFile)
        case tooLarge
        case none
    }

    private static func readFileSafely(at url: URL, maxBytes: Int, defaultName: String, fallbackMime: String) -> ExtractResult {
        let accessed = url.startAccessingSecurityScopedResource()
        defer { if accessed { url.stopAccessingSecurityScopedResource() } }

        // Check file size BEFORE loading into RAM so iOS Share Extension (120MB Jetsam limit) never crashes!
        if let attrs = try? FileManager.default.attributesOfItem(atPath: url.path),
           let sizeNum = attrs[.size] as? NSNumber {
            let fileSize = sizeNum.int64Value
            if fileSize <= 0 {
                return .none
            }
            if fileSize > Int64(maxBytes) {
                return .tooLarge
            }
        }

        guard let data = try? Data(contentsOf: url, options: .mappedIfSafe), !data.isEmpty else {
            return .none
        }
        if data.count > maxBytes {
            return .tooLarge
        }
        let name = url.lastPathComponent.isEmpty ? defaultName : url.lastPathComponent
        let mime = Self.mimeType(forExtension: url.pathExtension, fallback: fallbackMime)
        return .file(ExtractedFile(name: name, mimeType: mime, data: data))
    }

    private func extractImage(from provider: NSItemProvider, index: Int, maxBytes: Int, completion: @escaping (ExtractResult) -> Void) {
        provider.loadItem(forTypeIdentifier: UTType.image.identifier, options: nil) { item, _ in
            if let url = item as? URL {
                let res = Self.readFileSafely(at: url, maxBytes: maxBytes, defaultName: "image_\(index + 1).jpg", fallbackMime: "image/jpeg")
                if case .none = res {} else {
                    completion(res)
                    return
                }
            }
            if let image = item as? UIImage {
                if let file = Self.encodeImage(image, suggestedName: provider.suggestedName, index: index) {
                    completion(file.data.count <= maxBytes ? .file(file) : .tooLarge)
                    return
                }
            }
            if let data = item as? Data, !data.isEmpty {
                if data.count > maxBytes {
                    completion(.tooLarge)
                    return
                }
                let base = Self.cleanSuggestedName(provider.suggestedName) ?? "screenshot_\(Int(Date().timeIntervalSince1970))_\(index + 1)"
                let name = base.contains(".") ? base : "\(base).png"
                completion(.file(ExtractedFile(name: name, mimeType: "image/png", data: data)))
                return
            }

            provider.loadFileRepresentation(forTypeIdentifier: UTType.image.identifier) { tempURL, _ in
                guard let tempURL = tempURL else {
                    completion(.none)
                    return
                }
                completion(Self.readFileSafely(at: tempURL, maxBytes: maxBytes, defaultName: "photo_\(index + 1).jpg", fallbackMime: "image/jpeg"))
            }
        }
    }

    private func extractFile(from provider: NSItemProvider, typeIdentifier: String, index: Int, maxBytes: Int, completion: @escaping (ExtractResult) -> Void) {
        provider.loadFileRepresentation(forTypeIdentifier: typeIdentifier) { tempURL, _ in
            if let tempURL = tempURL {
                let res = Self.readFileSafely(at: tempURL, maxBytes: maxBytes, defaultName: "shared_\(index + 1).bin", fallbackMime: "application/octet-stream")
                if case .none = res {} else {
                    completion(res)
                    return
                }
            }
            provider.loadItem(forTypeIdentifier: typeIdentifier, options: nil) { item, _ in
                if let url = item as? URL {
                    let res = Self.readFileSafely(at: url, maxBytes: maxBytes, defaultName: "shared_\(index + 1).bin", fallbackMime: "application/octet-stream")
                    completion(res)
                    return
                }
                if let data = item as? Data, !data.isEmpty {
                    if data.count > maxBytes {
                        completion(.tooLarge)
                        return
                    }
                    let name = Self.cleanSuggestedName(provider.suggestedName) ?? "shared_\(index + 1).bin"
                    completion(.file(ExtractedFile(name: name, mimeType: "application/octet-stream", data: data)))
                    return
                }
                completion(.none)
            }
        }
    }

    // MARK: - Handoff to Host App (App Group -> URL Query / UIPasteboard)

    private func handoffToHostApp(shareId: String, subject: String, texts: [String], files: [ExtractedFile]) {
        let joinedText = texts.joined(separator: "\n").trimmingCharacters(in: .whitespacesAndNewlines)

        // Pure text / URL (short): pass directly in URL query for zero pasteboard prompt!
        if files.isEmpty && joinedText.utf8.count <= 6144 {
            var comps = URLComponents()
            comps.scheme = "superlink"
            comps.host = "share"
            comps.queryItems = [
                URLQueryItem(name: "source", value: "query"),
                URLQueryItem(name: "id", value: shareId),
                URLQueryItem(name: "text", value: joinedText),
                URLQueryItem(name: "subject", value: subject)
            ]
            if let url = comps.url {
                DispatchQueue.main.async {
                    self.openHostApp(url: url) { opened in
                        if opened {
                            self.finishExtension()
                        } else {
                            // Store in pasteboard as fallback too so switching to SuperLink picks it up
                            self.writePasteboardFallback(shareId: shareId, subject: subject, text: joinedText, files: [])
                            self.showMessageAndAllowClose("内容已准备就绪，请切换到 SuperLink App 发送")
                        }
                    }
                }
                return
            }
        }

        // Tier 1: App Group shared container if entitlement is active
        if let container = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: Self.appGroupIdentifier) {
            let shareDir = container.appendingPathComponent("SuperLinkShare/\(shareId)", isDirectory: true)
            if (try? FileManager.default.createDirectory(at: shareDir, withIntermediateDirectories: true)) != nil {
                var manifestFiles: [[String: Any]] = []
                for (idx, file) in files.enumerated() {
                    let storedName = "\(idx)_\(file.name)"
                    let dest = shareDir.appendingPathComponent(storedName)
                    if (try? file.data.write(to: dest, options: .atomic)) != nil {
                        manifestFiles.append([
                            "name": file.name,
                            "storedName": storedName,
                            "mimeType": file.mimeType,
                            "size": file.data.count
                        ])
                    }
                }
                let manifest: [String: Any] = [
                    "id": shareId,
                    "subject": subject,
                    "text": joinedText,
                    "files": manifestFiles
                ]
                if let mData = try? JSONSerialization.data(withJSONObject: manifest),
                   (try? mData.write(to: shareDir.appendingPathComponent("manifest.json"), options: .atomic)) != nil,
                   let url = URL(string: "superlink://share?source=appgroup&id=\(shareId)") {
                    DispatchQueue.main.async {
                        self.openHostApp(url: url) { opened in
                            if opened {
                                self.finishExtension()
                            } else {
                                self.showMessageAndAllowClose("内容已准备就绪，请切换到 SuperLink App 发送")
                            }
                        }
                    }
                    return
                }
            }
        }

        // Tier 2: UIPasteboard handoff (works seamlessly with Free Apple ID + Sideloadly!)
        DispatchQueue.main.async {
            guard self.writePasteboardFallback(shareId: shareId, subject: subject, text: joinedText, files: files) else {
                self.showMessageAndAllowClose("序列化分享内容失败")
                return
            }
            guard let url = URL(string: "superlink://share?source=pasteboard&id=\(shareId)") else {
                self.finishExtension()
                return
            }
            self.openHostApp(url: url) { opened in
                if opened {
                    self.finishExtension()
                } else {
                    self.showMessageAndAllowClose("已准备好 \(max(files.count, 1)) 项内容，请切换到 SuperLink App 即可发送")
                }
            }
        }
    }

    @discardableResult
    private func writePasteboardFallback(shareId: String, subject: String, text: String, files: [ExtractedFile]) -> Bool {
        var manifestFiles: [[String: Any]] = []
        var pbItem: [String: Any] = [:]

        for (idx, file) in files.enumerated() {
            let blobKey = "\(Self.pasteboardBlobPrefix)\(idx)"
            pbItem[blobKey] = file.data
            manifestFiles.append([
                "name": file.name,
                "mimeType": file.mimeType,
                "size": file.data.count,
                "blobKey": blobKey
            ])
        }

        let manifest: [String: Any] = [
            "id": shareId,
            "subject": subject,
            "text": text,
            "files": manifestFiles
        ]

        guard let manifestData = try? JSONSerialization.data(withJSONObject: manifest) else {
            return false
        }
        pbItem[Self.pasteboardManifestType] = manifestData

        UIPasteboard.general.setItems([pbItem], options: [
            .localOnly: true,
            .expirationDate: Date().addingTimeInterval(180)
        ])
        return true
    }

    private func openHostApp(url: URL, completion: @escaping (Bool) -> Void) {
        let openWithOptionsSel = NSSelectorFromString("openURL:options:completionHandler:")

        // 100% arm64e PAC-safe objc_msgSend via AnyObject @objc optional protocol (no unsafeBitCast!)
        var responder: UIResponder? = self
        while let current = responder {
            let obj: AnyObject = current
            if obj.responds(to: openWithOptionsSel) {
                _ = obj.superlinkOpenURL?(url as NSURL, options: [:] as NSDictionary) { success in
                    DispatchQueue.main.async { completion(success) }
                }
                return
            }
            responder = current.next
        }

        extensionContext?.open(url) { success in
            DispatchQueue.main.async { completion(success) }
        }
    }

    private func finishExtension() {
        DispatchQueue.main.async {
            self.extensionContext?.completeRequest(returningItems: nil, completionHandler: nil)
        }
    }

    // MARK: - Helpers

    private static func encodeImage(_ image: UIImage, suggestedName: String?, index: Int) -> ExtractedFile? {
        let base = cleanSuggestedName(suggestedName) ?? "screenshot_\(Int(Date().timeIntervalSince1970))_\(index + 1)"
        if let png = image.pngData(), png.count <= 12 * 1024 * 1024 {
            let name = base.lowercased().hasSuffix(".png") ? base : "\(base).png"
            return ExtractedFile(name: name, mimeType: "image/png", data: png)
        }
        if let jpg = image.jpegData(compressionQuality: 0.9) {
            let name = base.lowercased().hasSuffix(".jpg") || base.lowercased().hasSuffix(".jpeg") ? base : "\(base).jpg"
            return ExtractedFile(name: name, mimeType: "image/jpeg", data: jpg)
        }
        return nil
    }

    private static func cleanSuggestedName(_ raw: String?) -> String? {
        guard let raw = raw?.trimmingCharacters(in: .whitespacesAndNewlines), !raw.isEmpty else { return nil }
        let invalid = CharacterSet(charactersIn: "/\\:*?\"<>|\r\n\t")
        let cleaned = raw.components(separatedBy: invalid).joined(separator: "_").trimmingCharacters(in: .whitespacesAndNewlines)
        return cleaned.isEmpty ? nil : cleaned
    }

    private static func mimeType(forExtension ext: String, fallback: String) -> String {
        if !ext.isEmpty, let ut = UTType(filenameExtension: ext), let mime = ut.preferredMIMEType {
            return mime
        }
        return fallback
    }
}
