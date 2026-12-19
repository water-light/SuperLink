import Foundation
import UIKit
import UniformTypeIdentifiers
import ObjectiveC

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
        closeButton.setTitle("关闭", for: .normal)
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

    private func showErrorAndAllowClose(_ message: String) {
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

        for (index, provider) in providers.enumerated() {
            if provider.hasItemConformingToTypeIdentifier(UTType.image.identifier) {
                group.enter()
                extractImage(from: provider, index: index) { file in
                    if let file = file {
                        collectLock.lock()
                        if hasAppGroup || accumulatedBytes + file.data.count <= Self.maxPasteboardTotalBytes {
                            accumulatedBytes += file.data.count
                            extractedFiles.append(file)
                        } else {
                            skippedLargeCount += 1
                        }
                        collectLock.unlock()
                    }
                    group.leave()
                }
            } else if provider.hasItemConformingToTypeIdentifier(UTType.fileURL.identifier) {
                group.enter()
                extractFile(from: provider, typeIdentifier: UTType.fileURL.identifier, index: index) { file in
                    if let file = file {
                        collectLock.lock()
                        if hasAppGroup || accumulatedBytes + file.data.count <= Self.maxPasteboardTotalBytes {
                            accumulatedBytes += file.data.count
                            extractedFiles.append(file)
                        } else {
                            skippedLargeCount += 1
                        }
                        collectLock.unlock()
                    }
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
                extractFile(from: provider, typeIdentifier: targetType, index: index) { file in
                    if let file = file {
                        collectLock.lock()
                        if hasAppGroup || accumulatedBytes + file.data.count <= Self.maxPasteboardTotalBytes {
                            accumulatedBytes += file.data.count
                            extractedFiles.append(file)
                        } else {
                            skippedLargeCount += 1
                        }
                        collectLock.unlock()
                    }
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
                extractFile(from: provider, typeIdentifier: UTType.data.identifier, index: index) { file in
                    if let file = file {
                        collectLock.lock()
                        if hasAppGroup || accumulatedBytes + file.data.count <= Self.maxPasteboardTotalBytes {
                            accumulatedBytes += file.data.count
                            extractedFiles.append(file)
                        } else {
                            skippedLargeCount += 1
                        }
                        collectLock.unlock()
                    }
                    group.leave()
                }
            }
        }

        group.notify(queue: .global(qos: .userInitiated)) { [weak self] in
            guard let self = self else { return }
            if extractedFiles.isEmpty && extractedTexts.isEmpty {
                if skippedLargeCount > 0 {
                    self.showErrorAndAllowClose("文件超过 35MB 免费签名中转上限。\n请在「文件」App 点「打开方式 -> SuperLink」或打开 SuperLink 直接选择文件发送。")
                } else {
                    self.showErrorAndAllowClose("未检测到可分享的图片、文件或文本")
                }
                return
            }
            self.handoffToHostApp(shareId: shareId, subject: subject, texts: extractedTexts, files: extractedFiles)
        }
    }

    private func extractImage(from provider: NSItemProvider, index: Int, completion: @escaping (ExtractedFile?) -> Void) {
        provider.loadItem(forTypeIdentifier: UTType.image.identifier, options: nil) { item, _ in
            if let url = item as? URL {
                let accessed = url.startAccessingSecurityScopedResource()
                defer { if accessed { url.stopAccessingSecurityScopedResource() } }
                if let data = try? Data(contentsOf: url), !data.isEmpty {
                    let name = url.lastPathComponent.isEmpty ? "image_\(index + 1).jpg" : url.lastPathComponent
                    let mime = Self.mimeType(forExtension: url.pathExtension, fallback: "image/jpeg")
                    completion(ExtractedFile(name: name, mimeType: mime, data: data))
                    return
                }
            }
            if let image = item as? UIImage {
                if let file = Self.encodeImage(image, suggestedName: provider.suggestedName, index: index) {
                    completion(file)
                    return
                }
            }
            if let data = item as? Data, !data.isEmpty {
                let base = Self.cleanSuggestedName(provider.suggestedName) ?? "screenshot_\(Int(Date().timeIntervalSince1970))_\(index + 1)"
                let name = base.contains(".") ? base : "\(base).png"
                completion(ExtractedFile(name: name, mimeType: "image/png", data: data))
                return
            }

            // Secondary fallback: loadFileRepresentation for HEIC/Photos assets
            provider.loadFileRepresentation(forTypeIdentifier: UTType.image.identifier) { tempURL, _ in
                guard let tempURL = tempURL, let data = try? Data(contentsOf: tempURL), !data.isEmpty else {
                    completion(nil)
                    return
                }
                let name = tempURL.lastPathComponent.isEmpty ? "photo_\(index + 1).jpg" : tempURL.lastPathComponent
                let mime = Self.mimeType(forExtension: tempURL.pathExtension, fallback: "image/jpeg")
                completion(ExtractedFile(name: name, mimeType: mime, data: data))
            }
        }
    }

    private func extractFile(from provider: NSItemProvider, typeIdentifier: String, index: Int, completion: @escaping (ExtractedFile?) -> Void) {
        provider.loadFileRepresentation(forTypeIdentifier: typeIdentifier) { tempURL, _ in
            if let tempURL = tempURL, let data = try? Data(contentsOf: tempURL), !data.isEmpty {
                let name = tempURL.lastPathComponent.isEmpty ? "shared_\(index + 1).bin" : tempURL.lastPathComponent
                let mime = Self.mimeType(forExtension: tempURL.pathExtension, fallback: "application/octet-stream")
                completion(ExtractedFile(name: name, mimeType: mime, data: data))
                return
            }
            provider.loadItem(forTypeIdentifier: typeIdentifier, options: nil) { item, _ in
                if let url = item as? URL {
                    let accessed = url.startAccessingSecurityScopedResource()
                    defer { if accessed { url.stopAccessingSecurityScopedResource() } }
                    if let data = try? Data(contentsOf: url), !data.isEmpty {
                        let name = url.lastPathComponent.isEmpty ? "shared_\(index + 1).bin" : url.lastPathComponent
                        let mime = Self.mimeType(forExtension: url.pathExtension, fallback: "application/octet-stream")
                        completion(ExtractedFile(name: name, mimeType: mime, data: data))
                        return
                    }
                }
                if let data = item as? Data, !data.isEmpty {
                    let name = Self.cleanSuggestedName(provider.suggestedName) ?? "shared_\(index + 1).bin"
                    completion(ExtractedFile(name: name, mimeType: "application/octet-stream", data: data))
                    return
                }
                completion(nil)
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
                    self.openHostApp(url: url) { self.finishExtension() }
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
                   (try? mData.write(to: shareDir.appendingPathComponent("manifest.json"), options: .atomic)) != nil {
                    if let url = URL(string: "superlink://share?source=appgroup&id=\(shareId)") {
                        DispatchQueue.main.async {
                            self.openHostApp(url: url) { self.finishExtension() }
                        }
                        return
                    }
                }
            }
        }

        // Tier 2: UIPasteboard handoff (works seamlessly with Free Apple ID + Sideloadly!)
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
            "text": joinedText,
            "files": manifestFiles
        ]

        guard let manifestData = try? JSONSerialization.data(withJSONObject: manifest) else {
            showErrorAndAllowClose("序列化分享内容失败")
            return
        }
        pbItem[Self.pasteboardManifestType] = manifestData

        DispatchQueue.main.async {
            UIPasteboard.general.setItems([pbItem], options: [
                .localOnly: true,
                .expirationDate: Date().addingTimeInterval(120)
            ])
            guard let url = URL(string: "superlink://share?source=pasteboard&id=\(shareId)") else {
                self.finishExtension()
                return
            }
            self.openHostApp(url: url) {
                self.finishExtension()
            }
        }
    }

    private func openHostApp(url: URL, completion: @escaping () -> Void) {
        let openWithOptionsSel = NSSelectorFromString("openURL:options:completionHandler:")
        let legacyOpenSel = NSSelectorFromString("openURL:")

        var responder: UIResponder? = self
        while let current = responder {
            if current.responds(to: openWithOptionsSel),
               let imp = class_getMethodImplementation(type(of: current), openWithOptionsSel) {
                typealias OpenFunc = @convention(c) (
                    AnyObject,
                    Selector,
                    NSURL,
                    NSDictionary,
                    (@convention(block) (Bool) -> Void)?
                ) -> Void
                let fn = unsafeBitCast(imp, to: OpenFunc.self)
                fn(current, openWithOptionsSel, url as NSURL, [:] as NSDictionary, { _ in
                    DispatchQueue.main.async { completion() }
                })
                return
            } else if current.responds(to: legacyOpenSel) {
                _ = current.perform(legacyOpenSel, with: url)
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.15) { completion() }
                return
            }
            responder = current.next
        }

        extensionContext?.open(url) { _ in
            DispatchQueue.main.async { completion() }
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
        let cleaned = raw.components(separatedBy: invalid).joined(separator: "_")
        return cleaned.isEmpty ? nil : cleaned
    }

    private static func mimeType(forExtension ext: String, fallback: String) -> String {
        if !ext.isEmpty, let ut = UTType(filenameExtension: ext), let mime = ut.preferredMIMEType {
            return mime
        }
        return fallback
    }
}
