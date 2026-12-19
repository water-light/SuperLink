import Foundation
import UIKit
import UniformTypeIdentifiers

@objc(ShareViewController)
final class ShareViewController: UIViewController {
    private static let appGroupIdentifier = "group.com.superlink.app"
    private static let pasteboardManifestType = "com.superlink.share.manifest"
    private static let pasteboardBlobPrefix = "com.superlink.share.blob."
    private static let maxPasteboardTotalBytes = 10 * 1024 * 1024 // 10 MiB safe XPC & Jetsam budget

    private var didStartProcessing = false
    private var preparedURL: URL?

    private let titleLabel = UILabel()
    private let statusLabel = UILabel()
    private let spinner = UIActivityIndicatorView(style: .medium)
    private let openAppButton = UIButton(type: .system)
    private let closeButton = UIButton(type: .system)
    private let buttonStack = UIStackView()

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

    // MARK: - Native Handoff Card UI

    private func setupUI() {
        view.backgroundColor = UIColor.black.withAlphaComponent(0.32)

        let card = UIVisualEffectView(effect: UIBlurEffect(style: .systemMaterial))
        card.translatesAutoresizingMaskIntoConstraints = false
        card.layer.cornerRadius = 22
        card.clipsToBounds = true

        spinner.translatesAutoresizingMaskIntoConstraints = false
        spinner.startAnimating()

        titleLabel.translatesAutoresizingMaskIntoConstraints = false
        titleLabel.text = "SuperLink"
        titleLabel.font = UIFont.systemFont(ofSize: 17, weight: .bold)
        titleLabel.textColor = .label
        titleLabel.textAlignment = .center

        statusLabel.translatesAutoresizingMaskIntoConstraints = false
        statusLabel.text = "正在读取分享内容…"
        statusLabel.font = UIFont.systemFont(ofSize: 14, weight: .regular)
        statusLabel.textColor = .secondaryLabel
        statusLabel.textAlignment = .center
        statusLabel.numberOfLines = 0

        openAppButton.translatesAutoresizingMaskIntoConstraints = false
        openAppButton.setTitle("打开 SuperLink", for: .normal)
        openAppButton.titleLabel?.font = UIFont.systemFont(ofSize: 15, weight: .semibold)
        openAppButton.backgroundColor = UIColor.systemBlue
        openAppButton.setTitleColor(.white, for: .normal)
        openAppButton.layer.cornerRadius = 11
        openAppButton.heightAnchor.constraint(equalToConstant: 42).isActive = true
        openAppButton.addTarget(self, action: #selector(handleOpenAppTap), for: .touchUpInside)

        closeButton.translatesAutoresizingMaskIntoConstraints = false
        closeButton.setTitle("完成", for: .normal)
        closeButton.titleLabel?.font = UIFont.systemFont(ofSize: 15, weight: .medium)
        closeButton.backgroundColor = UIColor.secondarySystemFill
        closeButton.setTitleColor(.label, for: .normal)
        closeButton.layer.cornerRadius = 11
        closeButton.heightAnchor.constraint(equalToConstant: 42).isActive = true
        closeButton.addTarget(self, action: #selector(handleCloseTap), for: .touchUpInside)

        buttonStack.translatesAutoresizingMaskIntoConstraints = false
        buttonStack.axis = .horizontal
        buttonStack.spacing = 10
        buttonStack.distribution = .fillEqually
        buttonStack.addArrangedSubview(openAppButton)
        buttonStack.addArrangedSubview(closeButton)
        buttonStack.isHidden = true

        let stack = UIStackView(arrangedSubviews: [spinner, titleLabel, statusLabel, buttonStack])
        stack.translatesAutoresizingMaskIntoConstraints = false
        stack.axis = .vertical
        stack.alignment = .fill
        stack.spacing = 10

        card.contentView.addSubview(stack)
        view.addSubview(card)

        NSLayoutConstraint.activate([
            card.centerXAnchor.constraint(equalTo: view.centerXAnchor),
            card.centerYAnchor.constraint(equalTo: view.centerYAnchor),
            card.widthAnchor.constraint(equalToConstant: 300),

            stack.topAnchor.constraint(equalTo: card.contentView.topAnchor, constant: 22),
            stack.bottomAnchor.constraint(equalTo: card.contentView.bottomAnchor, constant: -20),
            stack.leadingAnchor.constraint(equalTo: card.contentView.leadingAnchor, constant: 20),
            stack.trailingAnchor.constraint(equalTo: card.contentView.trailingAnchor, constant: -20)
        ])
    }

    private func updateStatus(_ text: String) {
        DispatchQueue.main.async {
            self.statusLabel.text = text
        }
    }

    private func showResultCard(title: String, message: String, showOpenButton: Bool) {
        DispatchQueue.main.async {
            self.spinner.stopAnimating()
            self.spinner.isHidden = true
            self.titleLabel.text = title
            self.statusLabel.text = message
            self.openAppButton.isHidden = !showOpenButton
            self.buttonStack.isHidden = false
        }
    }

    @objc private func handleOpenAppTap() {
        guard let url = preparedURL else {
            finishExtension()
            return
        }
        extensionContext?.open(url) { [weak self] _ in
            DispatchQueue.main.async {
                self?.finishExtension()
            }
        }
    }

    @objc private func handleCloseTap() {
        finishExtension()
    }

    // MARK: - Attachment Extraction (Low-Memory Safe)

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
                showResultCard(title: "SuperLink", message: "未检测到可分享的内容", showOpenButton: false)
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
        let maxTotalBytes = hasAppGroup ? (150 * 1024 * 1024) : Self.maxPasteboardTotalBytes

        for (index, provider) in providers.enumerated() {
            if provider.hasItemConformingToTypeIdentifier(UTType.image.identifier) {
                group.enter()
                extractImage(from: provider, index: index, maxBytes: maxTotalBytes) { result in
                    collectLock.lock()
                    switch result {
                    case .file(let file):
                        if accumulatedBytes + file.data.count <= maxTotalBytes {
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
                extractFileURL(from: provider, index: index, maxBytes: maxTotalBytes) { result in
                    collectLock.lock()
                    switch result {
                    case .file(let file):
                        if accumulatedBytes + file.data.count <= maxTotalBytes {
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
            } else if provider.hasItemConformingToTypeIdentifier(UTType.pdf.identifier) ||
                      provider.hasItemConformingToTypeIdentifier(UTType.movie.identifier) ||
                      provider.hasItemConformingToTypeIdentifier(UTType.archive.identifier) {
                let targetType: String
                if provider.hasItemConformingToTypeIdentifier(UTType.pdf.identifier) {
                    targetType = UTType.pdf.identifier
                } else if provider.hasItemConformingToTypeIdentifier(UTType.movie.identifier) {
                    targetType = UTType.movie.identifier
                } else {
                    targetType = UTType.archive.identifier
                }
                group.enter()
                extractFile(from: provider, typeIdentifier: targetType, index: index, maxBytes: maxTotalBytes) { result in
                    collectLock.lock()
                    switch result {
                    case .file(let file):
                        if accumulatedBytes + file.data.count <= maxTotalBytes {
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
                extractFile(from: provider, typeIdentifier: UTType.data.identifier, index: index, maxBytes: maxTotalBytes) { result in
                    collectLock.lock()
                    switch result {
                    case .file(let file):
                        if accumulatedBytes + file.data.count <= maxTotalBytes {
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
                    self.showResultCard(
                        title: "文件较大",
                        message: "系统分享中转上限为 10MB。\n大文件请直接打开 SuperLink App，点击设备 →「发送文件」高速直传（不限大小）。",
                        showOpenButton: false
                    )
                } else {
                    self.showResultCard(title: "SuperLink", message: "未检测到可分享的图片、文件或文本", showOpenButton: false)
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

        if let attrs = try? FileManager.default.attributesOfItem(atPath: url.path),
           let sizeNum = attrs[.size] as? NSNumber {
            let fileSize = sizeNum.int64Value
            if fileSize <= 0 { return .none }
            if fileSize > Int64(maxBytes) { return .tooLarge }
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

    // Try loadFileRepresentation FIRST so Photos/Files never decode huge bitmaps into Share Extension RAM!
    private func extractImage(from provider: NSItemProvider, index: Int, maxBytes: Int, completion: @escaping (ExtractResult) -> Void) {
        provider.loadFileRepresentation(forTypeIdentifier: UTType.image.identifier) { tempURL, _ in
            if let tempURL = tempURL {
                let res = Self.readFileSafely(at: tempURL, maxBytes: maxBytes, defaultName: "image_\(index + 1).jpg", fallbackMime: "image/jpeg")
                if case .none = res {} else {
                    completion(res)
                    return
                }
            }

            // Fallback for in-memory UIImage (e.g., iOS Screenshot editor)
            provider.loadItem(forTypeIdentifier: UTType.image.identifier, options: nil) { item, _ in
                if let url = item as? URL {
                    completion(Self.readFileSafely(at: url, maxBytes: maxBytes, defaultName: "image_\(index + 1).jpg", fallbackMime: "image/jpeg"))
                    return
                }
                if let image = item as? UIImage {
                    let encoded = autoreleasepool {
                        Self.encodeImageLowMemory(image, suggestedName: provider.suggestedName, index: index)
                    }
                    if let file = encoded {
                        completion(file.data.count <= maxBytes ? .file(file) : .tooLarge)
                    } else {
                        completion(.none)
                    }
                    return
                }
                if let data = item as? Data, !data.isEmpty {
                    if data.count > maxBytes {
                        completion(.tooLarge)
                        return
                    }
                    let base = Self.cleanSuggestedName(provider.suggestedName) ?? "screenshot_\(Int(Date().timeIntervalSince1970))_\(index + 1)"
                    let name = base.contains(".") ? base : "\(base).jpg"
                    completion(.file(ExtractedFile(name: name, mimeType: "image/jpeg", data: data)))
                    return
                }
                completion(.none)
            }
        }
    }

    private func extractFileURL(from provider: NSItemProvider, index: Int, maxBytes: Int, completion: @escaping (ExtractResult) -> Void) {
        provider.loadItem(forTypeIdentifier: UTType.fileURL.identifier, options: nil) { item, _ in
            if let url = item as? URL, url.isFileURL {
                let res = Self.readFileSafely(at: url, maxBytes: maxBytes, defaultName: "shared_\(index + 1).bin", fallbackMime: "application/octet-stream")
                if case .none = res {} else {
                    completion(res)
                    return
                }
            } else if let data = item as? Data,
                      let urlStr = String(data: data, encoding: .utf8),
                      let url = URL(string: urlStr),
                      url.isFileURL {
                let res = Self.readFileSafely(at: url, maxBytes: maxBytes, defaultName: "shared_\(index + 1).bin", fallbackMime: "application/octet-stream")
                if case .none = res {} else {
                    completion(res)
                    return
                }
            }
            self.extractFile(from: provider, typeIdentifier: UTType.fileURL.identifier, index: index, maxBytes: maxBytes, completion: completion)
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
                if let url = item as? URL, url.isFileURL {
                    completion(Self.readFileSafely(at: url, maxBytes: maxBytes, defaultName: "shared_\(index + 1).bin", fallbackMime: "application/octet-stream"))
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

    // MARK: - Handoff to Host App (Official APIs Only — Zero Responder-Chain Hacks!)

    private func handoffToHostApp(shareId: String, subject: String, texts: [String], files: [ExtractedFile]) {
        let joinedText = texts.joined(separator: "\n").trimmingCharacters(in: .whitespacesAndNewlines)
        updateStatus("正在准备发送到 SuperLink…")

        let summaryText: String
        if let first = files.first {
            let totalKB = max(1, files.reduce(0) { $0 + $1.data.count } / 1024)
            let sizeStr = totalKB >= 1024 ? String(format: "%.1f MB", Double(totalKB) / 1024.0) : "\(totalKB) KB"
            summaryText = files.count > 1
                ? "已准备 \(files.count) 个文件（共 \(sizeStr)）\n请切回 SuperLink App 即可自动弹出发送窗口。"
                : "已准备：\(first.name)（\(sizeStr)）\n请切回 SuperLink App 即可自动弹出发送窗口。"
        } else {
            summaryText = "已准备文本/链接内容\n请切回 SuperLink App 即可自动弹出发送窗口。"
        }

        // Pure short text/URL: write pasteboard backup AND construct URL query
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
            DispatchQueue.main.async {
                self.writePasteboardFallback(shareId: shareId, subject: subject, text: joinedText, files: [])
                self.preparedURL = comps.url
                self.tryOpenOrShowReady(url: comps.url, readyMessage: summaryText)
            }
            return
        }

        // Tier 1: App Group shared container (paid Apple Developer profile)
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
                    let url = URL(string: "superlink://share?source=appgroup&id=\(shareId)")
                    DispatchQueue.main.async {
                        self.preparedURL = url
                        self.tryOpenOrShowReady(url: url, readyMessage: summaryText)
                    }
                    return
                }
            }
        }

        // Tier 2: UIPasteboard local handoff (works with Free Apple ID + Sideloadly!)
        DispatchQueue.main.async {
            guard self.writePasteboardFallback(shareId: shareId, subject: subject, text: joinedText, files: files) else {
                self.showResultCard(title: "准备失败", message: "无法写入共享缓存，请重试或直接打开 SuperLink 发送。", showOpenButton: false)
                return
            }
            let url = URL(string: "superlink://share?source=pasteboard&id=\(shareId)")
            self.preparedURL = url
            self.tryOpenOrShowReady(url: url, readyMessage: summaryText)
        }
    }

    private func tryOpenOrShowReady(url: URL?, readyMessage: String) {
        guard let url = url else {
            showResultCard(title: "已就绪", message: readyMessage, showOpenButton: false)
            return
        }
        // Use ONLY Apple's official NSExtensionContext.open(_:completionHandler:) — never crashes on iOS 18/26!
        extensionContext?.open(url) { [weak self] opened in
            DispatchQueue.main.async {
                guard let self = self else { return }
                if opened {
                    DispatchQueue.main.asyncAfter(deadline: .now() + 0.2) {
                        self.finishExtension()
                    }
                } else {
                    self.showResultCard(
                        title: "已准备好分享",
                        message: readyMessage,
                        showOpenButton: false
                    )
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
            .expirationDate: Date().addingTimeInterval(300)
        ])
        return true
    }

    private func finishExtension() {
        DispatchQueue.main.async {
            self.extensionContext?.completeRequest(returningItems: nil, completionHandler: nil)
        }
    }

    // MARK: - Low-Memory Image Helper

    private static func encodeImageLowMemory(_ image: UIImage, suggestedName: String?, index: Int) -> ExtractedFile? {
        let maxSide: CGFloat = 2048
        let size = image.size
        var targetImage = image

        if max(size.width, size.height) > maxSide {
            let scale = maxSide / max(size.width, size.height)
            let newSize = CGSize(width: floor(size.width * scale), height: floor(size.height * scale))
            let format = UIGraphicsImageRendererFormat.default()
            format.scale = 1.0
            let renderer = UIGraphicsImageRenderer(size: newSize, format: format)
            targetImage = renderer.image { _ in
                image.draw(in: CGRect(origin: .zero, size: newSize))
            }
        }

        guard let jpg = targetImage.jpegData(compressionQuality: 0.88), !jpg.isEmpty else {
            return nil
        }
        let base = cleanSuggestedName(suggestedName) ?? "screenshot_\(Int(Date().timeIntervalSince1970))_\(index + 1)"
        let name = base.lowercased().hasSuffix(".jpg") || base.lowercased().hasSuffix(".jpeg") ? base : "\(base).jpg"
        return ExtractedFile(name: name, mimeType: "image/jpeg", data: jpg)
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
