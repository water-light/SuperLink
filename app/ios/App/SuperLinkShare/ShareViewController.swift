import Foundation
import Darwin
import UIKit
import ImageIO
import UniformTypeIdentifiers
import Sharelib

@objc(ShareViewController)
final class ShareViewController: UIViewController {
    // MARK: - Models

    private struct StagedFile {
        let name: String
        let mimeType: String
        let size: Int64
        let fileURL: URL
        let isImage: Bool
    }

    private struct DiscoveredPeer {
        let id: String
        let name: String
        let ip: String
        let port: Int
        let platform: String
        let deviceType: String
    }

    // MARK: - State

    private let workQueue = DispatchQueue(label: "com.superlink.shareext.quic", qos: .userInitiated)
    private var stagingDir: URL?
    private var stagedFiles: [StagedFile] = []
    private var sharedText: String = ""
    private var sharedURLString: String?
    private var isExtracting = true

    // Bonjour discovery
    private var serviceBrowser: NetServiceBrowser?
    private var resolvingServices: Set<NetService> = []
    private var serviceNameToPeerId: [String: String] = [:]
    private var peersById: [String: DiscoveredPeer] = [:]
    private var sortedPeers: [DiscoveredPeer] = []

    // QUIC client
    private var quicNode: SharelibQUICNode?
    private var quicBridge: ShareExtQUICBridge?
    private var isSending = false
    private var activePeerId: String?
    private var activeTransferId: String?
    private var sentPeerIds: Set<String> = []
    private var sendCancelled = false

    // MARK: - UI Components

    private let backdropView = UIView()
    private let sheetView = UIView()
    private let grabberView = UIView()
    private let headerTitleLabel = UILabel()
    private let headerSubtitleLabel = UILabel()
    private let refreshButton = UIButton(type: .system)
    private let closeButton = UIButton(type: .system)

    private let previewCard = UIView()
    private let previewThumbView = UIImageView()
    private let previewTitleLabel = UILabel()
    private let previewDetailLabel = UILabel()

    private let optionRow = UIView()
    private let optionIconView = UIImageView()
    private let optionLabel = UILabel()
    private let optionSwitch = UISwitch()

    private let progressBanner = UIView()
    private let progressLabel = UILabel()
    private let progressSpeedLabel = UILabel()
    private let progressView = UIProgressView(progressViewStyle: .default)
    private let cancelTransferButton = UIButton(type: .system)

    private let sectionHeaderLabel = UILabel()
    private let scanSpinner = UIActivityIndicatorView(style: .medium)
    private let manualIpButton = UIButton(type: .system)
    private let tableView = UITableView(frame: .zero, style: .plain)
    private let emptyStateView = UIView()
    private let emptyStateLabel = UILabel()
    private let toastBanner = UILabel()

    private var didStartFlow = false

    // MARK: - Lifecycle

    override func viewDidLoad() {
        super.viewDidLoad()
        setupUI()
        startBonjourDiscovery()
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        guard !didStartFlow else { return }
        didStartFlow = true
        extractIncomingItems()
    }

    deinit {
        cleanupResources()
    }

    private func cleanupResources() {
        stopBonjourDiscovery()
        quicNode?.close()
        quicNode = nil
        quicBridge = nil
        if let dir = stagingDir {
            try? FileManager.default.removeItem(at: dir)
            stagingDir = nil
        }
    }

    // MARK: - UI Setup (WeChat / AirDrop Style Bottom Sheet)

    private func setupUI() {
        view.backgroundColor = .clear

        backdropView.translatesAutoresizingMaskIntoConstraints = false
        backdropView.backgroundColor = UIColor.black.withAlphaComponent(0.42)
        let tapBackdrop = UITapGestureRecognizer(target: self, action: #selector(handleCloseTap))
        backdropView.addGestureRecognizer(tapBackdrop)
        view.addSubview(backdropView)

        sheetView.translatesAutoresizingMaskIntoConstraints = false
        sheetView.backgroundColor = .systemBackground
        sheetView.layer.cornerRadius = 26
        sheetView.layer.maskedCorners = [.layerMinXMinYCorner, .layerMaxXMinYCorner]
        sheetView.clipsToBounds = true
        view.addSubview(sheetView)

        grabberView.translatesAutoresizingMaskIntoConstraints = false
        grabberView.backgroundColor = UIColor.separator
        grabberView.layer.cornerRadius = 2.5
        sheetView.addSubview(grabberView)

        // Header
        headerTitleLabel.translatesAutoresizingMaskIntoConstraints = false
        headerTitleLabel.text = "SuperLink 极速发送"
        headerTitleLabel.font = UIFont.systemFont(ofSize: 18, weight: .bold)
        headerTitleLabel.textColor = .label

        headerSubtitleLabel.translatesAutoresizingMaskIntoConstraints = false
        headerSubtitleLabel.text = "正在读取分享内容…"
        headerSubtitleLabel.font = UIFont.systemFont(ofSize: 12.5, weight: .regular)
        headerSubtitleLabel.textColor = .secondaryLabel

        let headerTextStack = UIStackView(arrangedSubviews: [headerTitleLabel, headerSubtitleLabel])
        headerTextStack.translatesAutoresizingMaskIntoConstraints = false
        headerTextStack.axis = .vertical
        headerTextStack.spacing = 2

        refreshButton.translatesAutoresizingMaskIntoConstraints = false
        refreshButton.setImage(UIImage(systemName: "arrow.clockwise"), for: .normal)
        refreshButton.tintColor = .systemBlue
        refreshButton.backgroundColor = UIColor.systemBlue.withAlphaComponent(0.12)
        refreshButton.layer.cornerRadius = 16
        refreshButton.addTarget(self, action: #selector(handleRefreshTap), for: .touchUpInside)

        closeButton.translatesAutoresizingMaskIntoConstraints = false
        closeButton.setImage(UIImage(systemName: "xmark"), for: .normal)
        closeButton.tintColor = .secondaryLabel
        closeButton.backgroundColor = .secondarySystemFill
        closeButton.layer.cornerRadius = 16
        closeButton.addTarget(self, action: #selector(handleCloseTap), for: .touchUpInside)

        sheetView.addSubview(headerTextStack)
        sheetView.addSubview(refreshButton)
        sheetView.addSubview(closeButton)

        // Preview Card
        previewCard.translatesAutoresizingMaskIntoConstraints = false
        previewCard.backgroundColor = .secondarySystemBackground
        previewCard.layer.cornerRadius = 16
        sheetView.addSubview(previewCard)

        previewThumbView.translatesAutoresizingMaskIntoConstraints = false
        previewThumbView.contentMode = .scaleAspectFill
        previewThumbView.clipsToBounds = true
        previewThumbView.layer.cornerRadius = 10
        previewThumbView.backgroundColor = UIColor.systemBlue.withAlphaComponent(0.12)
        previewThumbView.tintColor = .systemBlue
        previewThumbView.image = UIImage(systemName: "doc.fill")

        previewTitleLabel.translatesAutoresizingMaskIntoConstraints = false
        previewTitleLabel.text = "正在解析分享内容…"
        previewTitleLabel.font = UIFont.systemFont(ofSize: 14.5, weight: .semibold)
        previewTitleLabel.textColor = .label
        previewTitleLabel.numberOfLines = 2

        previewDetailLabel.translatesAutoresizingMaskIntoConstraints = false
        previewDetailLabel.text = "准备就绪后点击下方设备即可发送"
        previewDetailLabel.font = UIFont.monospacedDigitSystemFont(ofSize: 12, weight: .regular)
        previewDetailLabel.textColor = .secondaryLabel
        previewDetailLabel.numberOfLines = 1

        let previewTextStack = UIStackView(arrangedSubviews: [previewTitleLabel, previewDetailLabel])
        previewTextStack.translatesAutoresizingMaskIntoConstraints = false
        previewTextStack.axis = .vertical
        previewTextStack.spacing = 3

        previewCard.addSubview(previewThumbView)
        previewCard.addSubview(previewTextStack)

        // Option Row (Sync to Clipboard / Open URL in Peer Browser)
        optionRow.translatesAutoresizingMaskIntoConstraints = false
        optionRow.backgroundColor = .secondarySystemBackground
        optionRow.layer.cornerRadius = 14
        optionRow.isHidden = true
        sheetView.addSubview(optionRow)

        optionIconView.translatesAutoresizingMaskIntoConstraints = false
        optionIconView.tintColor = .systemBlue
        optionIconView.contentMode = .scaleAspectFit
        optionIconView.image = UIImage(systemName: "doc.on.clipboard")

        optionLabel.translatesAutoresizingMaskIntoConstraints = false
        optionLabel.text = "同时写入电脑剪贴板 (可直接 Ctrl+V)"
        optionLabel.font = UIFont.systemFont(ofSize: 13.5, weight: .medium)
        optionLabel.textColor = .label

        optionSwitch.translatesAutoresizingMaskIntoConstraints = false
        optionSwitch.onTintColor = .systemBlue
        optionSwitch.isOn = true

        optionRow.addSubview(optionIconView)
        optionRow.addSubview(optionLabel)
        optionRow.addSubview(optionSwitch)

        // Progress Banner
        progressBanner.translatesAutoresizingMaskIntoConstraints = false
        progressBanner.backgroundColor = UIColor.systemBlue.withAlphaComponent(0.10)
        progressBanner.layer.cornerRadius = 14
        progressBanner.isHidden = true
        sheetView.addSubview(progressBanner)

        progressLabel.translatesAutoresizingMaskIntoConstraints = false
        progressLabel.font = UIFont.systemFont(ofSize: 13, weight: .semibold)
        progressLabel.textColor = .label
        progressLabel.lineBreakMode = .byTruncatingMiddle

        progressSpeedLabel.translatesAutoresizingMaskIntoConstraints = false
        progressSpeedLabel.font = UIFont.monospacedDigitSystemFont(ofSize: 12, weight: .medium)
        progressSpeedLabel.textColor = .systemBlue

        progressView.translatesAutoresizingMaskIntoConstraints = false
        progressView.progressTintColor = .systemBlue
        progressView.trackTintColor = UIColor.systemBlue.withAlphaComponent(0.2)

        cancelTransferButton.translatesAutoresizingMaskIntoConstraints = false
        cancelTransferButton.setTitle("取消", for: .normal)
        cancelTransferButton.titleLabel?.font = UIFont.systemFont(ofSize: 13, weight: .semibold)
        cancelTransferButton.setTitleColor(.systemRed, for: .normal)
        cancelTransferButton.addTarget(self, action: #selector(handleCancelTransfer), for: .touchUpInside)

        progressBanner.addSubview(progressLabel)
        progressBanner.addSubview(progressSpeedLabel)
        progressBanner.addSubview(progressView)
        progressBanner.addSubview(cancelTransferButton)

        // Section Header (Nearby Devices + Manual IP)
        sectionHeaderLabel.translatesAutoresizingMaskIntoConstraints = false
        sectionHeaderLabel.text = "选择接收设备"
        sectionHeaderLabel.font = UIFont.systemFont(ofSize: 13, weight: .semibold)
        sectionHeaderLabel.textColor = .secondaryLabel

        scanSpinner.translatesAutoresizingMaskIntoConstraints = false
        scanSpinner.transform = CGAffineTransform(scaleX: 0.78, y: 0.78)
        scanSpinner.startAnimating()

        manualIpButton.translatesAutoresizingMaskIntoConstraints = false
        manualIpButton.setTitle("手动输入 IP", for: .normal)
        manualIpButton.titleLabel?.font = UIFont.systemFont(ofSize: 13, weight: .medium)
        manualIpButton.addTarget(self, action: #selector(handleManualIpTap), for: .touchUpInside)

        let sectionBar = UIStackView(arrangedSubviews: [sectionHeaderLabel, scanSpinner, UIView(), manualIpButton])
        sectionBar.translatesAutoresizingMaskIntoConstraints = false
        sectionBar.axis = .horizontal
        sectionBar.alignment = .center
        sectionBar.spacing = 6

        // Content Stack
        let contentStack = UIStackView(arrangedSubviews: [previewCard, optionRow, progressBanner, sectionBar])
        contentStack.translatesAutoresizingMaskIntoConstraints = false
        contentStack.axis = .vertical
        contentStack.spacing = 10
        sheetView.addSubview(contentStack)

        // Peer TableView
        tableView.translatesAutoresizingMaskIntoConstraints = false
        tableView.backgroundColor = .clear
        tableView.separatorStyle = .none
        tableView.rowHeight = 68
        tableView.dataSource = self
        tableView.delegate = self
        tableView.register(SharePeerCell.self, forCellReuseIdentifier: SharePeerCell.reuseId)
        sheetView.addSubview(tableView)

        // Empty State (tableView.backgroundView uses frame autoresizing)
        emptyStateLabel.translatesAutoresizingMaskIntoConstraints = false
        emptyStateLabel.text = "正在搜索同局域网 SuperLink 设备…\n请确认电脑或另一台手机已打开 SuperLink"
        emptyStateLabel.font = UIFont.systemFont(ofSize: 13.5, weight: .regular)
        emptyStateLabel.textColor = .secondaryLabel
        emptyStateLabel.textAlignment = .center
        emptyStateLabel.numberOfLines = 0
        emptyStateView.addSubview(emptyStateLabel)
        tableView.backgroundView = emptyStateView

        // Floating Toast
        toastBanner.translatesAutoresizingMaskIntoConstraints = false
        toastBanner.backgroundColor = UIColor.label.withAlphaComponent(0.88)
        toastBanner.textColor = .systemBackground
        toastBanner.font = UIFont.systemFont(ofSize: 13.5, weight: .semibold)
        toastBanner.textAlignment = .center
        toastBanner.numberOfLines = 2
        toastBanner.layer.cornerRadius = 12
        toastBanner.clipsToBounds = true
        toastBanner.alpha = 0
        sheetView.addSubview(toastBanner)

        NSLayoutConstraint.activate([
            backdropView.topAnchor.constraint(equalTo: view.topAnchor),
            backdropView.bottomAnchor.constraint(equalTo: view.bottomAnchor),
            backdropView.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            backdropView.trailingAnchor.constraint(equalTo: view.trailingAnchor),

            sheetView.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            sheetView.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            sheetView.bottomAnchor.constraint(equalTo: view.bottomAnchor),
            sheetView.heightAnchor.constraint(equalTo: view.heightAnchor, multiplier: 0.72),

            grabberView.topAnchor.constraint(equalTo: sheetView.topAnchor, constant: 10),
            grabberView.centerXAnchor.constraint(equalTo: sheetView.centerXAnchor),
            grabberView.widthAnchor.constraint(equalToConstant: 40),
            grabberView.heightAnchor.constraint(equalToConstant: 5),

            headerTextStack.topAnchor.constraint(equalTo: grabberView.bottomAnchor, constant: 12),
            headerTextStack.leadingAnchor.constraint(equalTo: sheetView.leadingAnchor, constant: 18),
            headerTextStack.trailingAnchor.constraint(lessThanOrEqualTo: refreshButton.leadingAnchor, constant: -10),

            closeButton.centerYAnchor.constraint(equalTo: headerTextStack.centerYAnchor),
            closeButton.trailingAnchor.constraint(equalTo: sheetView.trailingAnchor, constant: -16),
            closeButton.widthAnchor.constraint(equalToConstant: 32),
            closeButton.heightAnchor.constraint(equalToConstant: 32),

            refreshButton.centerYAnchor.constraint(equalTo: headerTextStack.centerYAnchor),
            refreshButton.trailingAnchor.constraint(equalTo: closeButton.leadingAnchor, constant: -10),
            refreshButton.widthAnchor.constraint(equalToConstant: 32),
            refreshButton.heightAnchor.constraint(equalToConstant: 32),

            contentStack.topAnchor.constraint(equalTo: headerTextStack.bottomAnchor, constant: 14),
            contentStack.leadingAnchor.constraint(equalTo: sheetView.leadingAnchor, constant: 16),
            contentStack.trailingAnchor.constraint(equalTo: sheetView.trailingAnchor, constant: -16),

            previewThumbView.topAnchor.constraint(equalTo: previewCard.topAnchor, constant: 10),
            previewThumbView.bottomAnchor.constraint(equalTo: previewCard.bottomAnchor, constant: -10),
            previewThumbView.leadingAnchor.constraint(equalTo: previewCard.leadingAnchor, constant: 10),
            previewThumbView.widthAnchor.constraint(equalToConstant: 48),
            previewThumbView.heightAnchor.constraint(equalToConstant: 48),

            previewTextStack.centerYAnchor.constraint(equalTo: previewCard.centerYAnchor),
            previewTextStack.leadingAnchor.constraint(equalTo: previewThumbView.trailingAnchor, constant: 12),
            previewTextStack.trailingAnchor.constraint(equalTo: previewCard.trailingAnchor, constant: -12),

            optionRow.heightAnchor.constraint(equalToConstant: 48),
            optionIconView.leadingAnchor.constraint(equalTo: optionRow.leadingAnchor, constant: 12),
            optionIconView.centerYAnchor.constraint(equalTo: optionRow.centerYAnchor),
            optionIconView.widthAnchor.constraint(equalToConstant: 20),
            optionIconView.heightAnchor.constraint(equalToConstant: 20),

            optionLabel.leadingAnchor.constraint(equalTo: optionIconView.trailingAnchor, constant: 8),
            optionLabel.trailingAnchor.constraint(lessThanOrEqualTo: optionSwitch.leadingAnchor, constant: -8),
            optionLabel.centerYAnchor.constraint(equalTo: optionRow.centerYAnchor),

            optionSwitch.trailingAnchor.constraint(equalTo: optionRow.trailingAnchor, constant: -12),
            optionSwitch.centerYAnchor.constraint(equalTo: optionRow.centerYAnchor),

            progressLabel.topAnchor.constraint(equalTo: progressBanner.topAnchor, constant: 10),
            progressLabel.leadingAnchor.constraint(equalTo: progressBanner.leadingAnchor, constant: 12),
            progressLabel.trailingAnchor.constraint(lessThanOrEqualTo: cancelTransferButton.leadingAnchor, constant: -8),

            cancelTransferButton.centerYAnchor.constraint(equalTo: progressLabel.centerYAnchor),
            cancelTransferButton.trailingAnchor.constraint(equalTo: progressBanner.trailingAnchor, constant: -12),

            progressSpeedLabel.topAnchor.constraint(equalTo: progressLabel.bottomAnchor, constant: 3),
            progressSpeedLabel.leadingAnchor.constraint(equalTo: progressBanner.leadingAnchor, constant: 12),
            progressSpeedLabel.trailingAnchor.constraint(equalTo: progressBanner.trailingAnchor, constant: -12),

            progressView.topAnchor.constraint(equalTo: progressSpeedLabel.bottomAnchor, constant: 8),
            progressView.leadingAnchor.constraint(equalTo: progressBanner.leadingAnchor, constant: 12),
            progressView.trailingAnchor.constraint(equalTo: progressBanner.trailingAnchor, constant: -12),
            progressView.bottomAnchor.constraint(equalTo: progressBanner.bottomAnchor, constant: -12),

            tableView.topAnchor.constraint(equalTo: contentStack.bottomAnchor, constant: 8),
            tableView.leadingAnchor.constraint(equalTo: sheetView.leadingAnchor, constant: 16),
            tableView.trailingAnchor.constraint(equalTo: sheetView.trailingAnchor, constant: -16),
            tableView.bottomAnchor.constraint(equalTo: sheetView.safeAreaLayoutGuide.bottomAnchor, constant: -8),

            emptyStateLabel.centerXAnchor.constraint(equalTo: emptyStateView.centerXAnchor),
            emptyStateLabel.centerYAnchor.constraint(equalTo: emptyStateView.centerYAnchor, constant: -10),
            emptyStateLabel.leadingAnchor.constraint(equalTo: emptyStateView.leadingAnchor, constant: 20),
            emptyStateLabel.trailingAnchor.constraint(equalTo: emptyStateView.trailingAnchor, constant: -20),

            toastBanner.centerXAnchor.constraint(equalTo: sheetView.centerXAnchor),
            toastBanner.bottomAnchor.constraint(equalTo: sheetView.safeAreaLayoutGuide.bottomAnchor, constant: -16),
            toastBanner.widthAnchor.constraint(lessThanOrEqualTo: sheetView.widthAnchor, constant: -40),
            toastBanner.heightAnchor.constraint(greaterThanOrEqualToConstant: 38)
        ])
    }

    private func showToast(_ message: String) {
        DispatchQueue.main.async {
            self.toastBanner.text = "  \(message)  "
            UIView.animate(withDuration: 0.2) {
                self.toastBanner.alpha = 1
            }
            DispatchQueue.main.asyncAfter(deadline: .now() + 2.2) { [weak self] in
                UIView.animate(withDuration: 0.25) {
                    self?.toastBanner.alpha = 0
                }
            }
        }
    }

    // MARK: - Actions

    @objc private func handleCloseTap() {
        if isSending {
            handleCancelTransfer()
        }
        cleanupResources()
        extensionContext?.completeRequest(returningItems: nil, completionHandler: nil)
    }

    @objc private func handleRefreshTap() {
        peersById.removeAll()
        serviceNameToPeerId.removeAll()
        sortedPeers.removeAll()
        tableView.reloadData()
        updateEmptyState()
        startBonjourDiscovery()
        showToast("正在重新扫描局域网设备…")
    }

    @objc private func handleCancelTransfer() {
        sendCancelled = true
        if let tid = activeTransferId {
            workQueue.async { [weak self] in
                _ = self?.quicNode?.cancelTransfer(tid)
            }
        }
    }

    @objc private func handleManualIpTap() {
        let alert = UIAlertController(title: "手动输入接收设备 IP", message: "输入局域网 IP（端口默认 4433）", preferredStyle: .alert)
        alert.addTextField { tf in
            tf.placeholder = "例如 192.168.1.100 或 192.168.1.100:4433"
            tf.keyboardType = .numbersAndPunctuation
        }
        alert.addAction(UIAlertAction(title: "取消", style: .cancel))
        alert.addAction(UIAlertAction(title: "添加并发送", style: .default) { [weak self] _ in
            guard let self = self,
                  let raw = alert.textFields?.first?.text?.trimmingCharacters(in: .whitespacesAndNewlines),
                  !raw.isEmpty else { return }
            let parts = raw.split(separator: ":", maxSplits: 1)
            let ip = String(parts[0])
            let port = parts.count > 1 ? (Int(parts[1]) ?? 4433) : 4433
            let peer = DiscoveredPeer(
                id: "manual_\(ip)_\(port)",
                name: ip,
                ip: ip,
                port: port,
                platform: "desktop",
                deviceType: "desktop"
            )
            self.peersById[peer.id] = peer
            self.rebuildPeerList()
            self.sendToPeer(peer)
        })
        present(alert, animated: true)
    }

    // MARK: - Bonjour Discovery (_superlink._udp.)

    private func startBonjourDiscovery() {
        stopBonjourDiscovery()
        scanSpinner.startAnimating()
        let browser = NetServiceBrowser()
        browser.delegate = self
        browser.searchForServices(ofType: "_superlink._udp.", inDomain: "local.")
        serviceBrowser = browser
    }

    private func stopBonjourDiscovery() {
        serviceBrowser?.stop()
        serviceBrowser?.delegate = nil
        serviceBrowser = nil
        for s in resolvingServices {
            s.stop()
            s.delegate = nil
        }
        resolvingServices.removeAll()
        scanSpinner.stopAnimating()
    }

    private func rebuildPeerList() {
        sortedPeers = peersById.values.sorted { lhs, rhs in
            let lDesktop = lhs.deviceType == "desktop" ? 0 : 1
            let rDesktop = rhs.deviceType == "desktop" ? 0 : 1
            if lDesktop != rDesktop { return lDesktop < rDesktop }
            return lhs.name.localizedCaseInsensitiveCompare(rhs.name) == .orderedAscending
        }
        tableView.reloadData()
        updateEmptyState()
    }

    private func updateEmptyState() {
        emptyStateView.isHidden = !sortedPeers.isEmpty
        if sortedPeers.isEmpty {
            sectionHeaderLabel.text = "正在扫描局域网设备"
        } else {
            sectionHeaderLabel.text = "局域网在线设备 · \(sortedPeers.count) 台"
            scanSpinner.stopAnimating()
        }
    }

    // MARK: - Zero-RAM Disk Staging for Incoming Attachments

    private func extractIncomingItems() {
        guard let inputItems = extensionContext?.inputItems as? [NSExtensionItem], !inputItems.isEmpty else {
            isExtracting = false
            updatePreviewUI()
            return
        }

        let dir = FileManager.default.temporaryDirectory
            .appendingPathComponent("SuperLinkShareTmp/\(UUID().uuidString)", isDirectory: true)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        stagingDir = dir

        var providers: [NSItemProvider] = []
        for item in inputItems {
            if let attachments = item.attachments {
                providers.append(contentsOf: attachments)
            }
        }

        if providers.isEmpty {
            let fallbackText = inputItems.compactMap { $0.attributedContentText?.string }
                .joined(separator: "\n")
                .trimmingCharacters(in: .whitespacesAndNewlines)
            sharedText = fallbackText
            sharedURLString = Self.extractFirstURL(from: fallbackText)
            isExtracting = false
            updatePreviewUI()
            return
        }

        let group = DispatchGroup()
        let lock = NSLock()
        var files: [StagedFile] = []
        var texts: [String] = []

        for (idx, provider) in providers.enumerated() {
            if provider.hasItemConformingToTypeIdentifier(UTType.image.identifier) {
                group.enter()
                stageImage(from: provider, into: dir, index: idx) { staged in
                    if let staged = staged {
                        lock.lock(); files.append(staged); lock.unlock()
                    }
                    group.leave()
                }
            } else if provider.hasItemConformingToTypeIdentifier(UTType.fileURL.identifier) {
                group.enter()
                stageFileURL(from: provider, into: dir, index: idx) { staged in
                    if let staged = staged {
                        lock.lock(); files.append(staged); lock.unlock()
                    }
                    group.leave()
                }
            } else if provider.hasItemConformingToTypeIdentifier(UTType.movie.identifier) ||
                      provider.hasItemConformingToTypeIdentifier(UTType.pdf.identifier) ||
                      provider.hasItemConformingToTypeIdentifier(UTType.archive.identifier) {
                let uti = provider.hasItemConformingToTypeIdentifier(UTType.movie.identifier)
                    ? UTType.movie.identifier
                    : (provider.hasItemConformingToTypeIdentifier(UTType.pdf.identifier)
                        ? UTType.pdf.identifier
                        : UTType.archive.identifier)
                group.enter()
                stageGenericFile(from: provider, typeIdentifier: uti, into: dir, index: idx) { staged in
                    if let staged = staged {
                        lock.lock(); files.append(staged); lock.unlock()
                    }
                    group.leave()
                }
            } else if provider.hasItemConformingToTypeIdentifier(UTType.url.identifier) {
                group.enter()
                provider.loadItem(forTypeIdentifier: UTType.url.identifier, options: nil) { item, _ in
                    var found: String?
                    if let url = item as? URL {
                        if url.isFileURL, let staged = Self.copyDiskFile(from: url, into: dir, defaultName: "shared_\(idx + 1).bin", fallbackMime: "application/octet-stream") {
                            lock.lock(); files.append(staged); lock.unlock()
                            group.leave()
                            return
                        }
                        found = url.absoluteString
                    } else if let str = item as? String {
                        found = str
                    }
                    if let found = found, !found.isEmpty {
                        lock.lock(); texts.append(found); lock.unlock()
                    }
                    group.leave()
                }
            } else if provider.hasItemConformingToTypeIdentifier(UTType.plainText.identifier) {
                group.enter()
                provider.loadItem(forTypeIdentifier: UTType.plainText.identifier, options: nil) { item, _ in
                    if let str = item as? String, !str.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                        lock.lock(); texts.append(str); lock.unlock()
                    }
                    group.leave()
                }
            } else if provider.hasItemConformingToTypeIdentifier(UTType.data.identifier) {
                group.enter()
                stageGenericFile(from: provider, typeIdentifier: UTType.data.identifier, into: dir, index: idx) { staged in
                    if let staged = staged {
                        lock.lock(); files.append(staged); lock.unlock()
                    }
                    group.leave()
                }
            }
        }

        group.notify(queue: .main) { [weak self] in
            guard let self = self else { return }
            self.stagedFiles = files
            self.sharedText = texts.joined(separator: "\n").trimmingCharacters(in: .whitespacesAndNewlines)
            self.sharedURLString = Self.extractFirstURL(from: self.sharedText)
            self.isExtracting = false
            self.updatePreviewUI()
            self.tableView.reloadData()
        }
    }

    private func updatePreviewUI() {
        if !stagedFiles.isEmpty {
            let totalBytes = stagedFiles.reduce(Int64(0)) { $0 + $1.size }
            let sizeStr = Self.formatBytes(totalBytes)
            let first = stagedFiles[0]

            headerSubtitleLabel.text = stagedFiles.count > 1
                ? "已准备 \(stagedFiles.count) 个文件 · 共 \(sizeStr)"
                : "\(first.name) · \(sizeStr)"
            previewTitleLabel.text = stagedFiles.count > 1
                ? "\(first.name) 等 \(stagedFiles.count) 个文件"
                : first.name
            previewDetailLabel.text = "\(sizeStr) · \(first.mimeType)"

            if first.isImage, let thumb = Self.makeDownsampledThumbnail(url: first.fileURL, maxPixel: 160) {
                previewThumbView.image = thumb
                previewThumbView.contentMode = .scaleAspectFill
            } else {
                previewThumbView.contentMode = .center
                previewThumbView.image = UIImage(systemName: first.isImage ? "photo" : "doc.fill")
            }

            let allSmallOrImages = stagedFiles.allSatisfy { $0.isImage || $0.size <= 50 * 1024 * 1024 }
            optionRow.isHidden = false
            optionIconView.image = UIImage(systemName: "doc.on.clipboard")
            optionLabel.text = "同时写入电脑剪贴板 (可直接 Ctrl+V)"
            optionSwitch.isOn = first.isImage && allSmallOrImages
        } else if !sharedText.isEmpty {
            headerSubtitleLabel.text = sharedURLString != nil ? "准备发送网页链接" : "准备同步文本到剪贴板"
            previewThumbView.contentMode = .center
            previewThumbView.image = UIImage(systemName: sharedURLString != nil ? "safari" : "text.alignleft")
            previewTitleLabel.text = sharedText
            previewDetailLabel.text = "\(sharedText.count) 字符 · QUIC 实时同步"

            if sharedURLString != nil {
                optionRow.isHidden = false
                optionIconView.image = UIImage(systemName: "safari")
                optionLabel.text = "直接用对方浏览器打开链接"
                optionSwitch.isOn = false
            } else {
                optionRow.isHidden = true
            }
        } else {
            headerSubtitleLabel.text = "未检测到可分享内容"
            previewTitleLabel.text = "无可发送项目"
            previewDetailLabel.text = "请返回重新选择图片、文件或文本"
            optionRow.isHidden = true
        }
    }

    // MARK: - Direct QUIC Send from Share Extension

    private func getOrCreateQUICNode() -> SharelibQUICNode? {
        if let existing = quicNode { return existing }
        guard let created = SharelibNewQUICNode() else { return nil }
        let bridge = ShareExtQUICBridge { [weak self] progressJSON in
            self?.handleTransferProgress(progressJSON)
        }
        created.setListener(bridge)
        quicNode = created
        quicBridge = bridge
        return created
    }

    private func sendToPeer(_ peer: DiscoveredPeer) {
        guard !isExtracting else {
            showToast("正在准备文件，请稍候…")
            return
        }
        guard !isSending else {
            showToast("正在发送中，请等待完成或先取消")
            return
        }
        guard !stagedFiles.isEmpty || !sharedText.isEmpty else {
            showToast("没有可发送的内容")
            return
        }

        isSending = true
        sendCancelled = false
        activePeerId = peer.id
        let addr = "\(peer.ip):\(peer.port)"
        let syncToClipboard = optionSwitch.isOn
        let openUrlOnPeer = (stagedFiles.isEmpty && sharedURLString != nil && optionSwitch.isOn)
        let senderName = UIDevice.current.name
        let senderId = "ios_ext_\(UIDevice.current.identifierForVendor?.uuidString.prefix(8) ?? "iphone")"
        let filesToSend = stagedFiles
        let textToSend = sharedText

        progressBanner.isHidden = false
        progressView.progress = 0
        progressLabel.text = filesToSend.isEmpty
            ? "正在发送到 \(peer.name)…"
            : "正在发送 \(filesToSend[0].name) 至 \(peer.name)…"
        progressSpeedLabel.text = "正在建立 QUIC 极速连接…"
        tableView.reloadData()

        workQueue.async { [weak self] in
            guard let self = self, let node = self.getOrCreateQUICNode() else {
                DispatchQueue.main.async {
                    self?.finishSend(peer: peer, success: false, message: "QUIC 引擎初始化失败")
                }
                return
            }

            if !filesToSend.isEmpty {
                for (idx, file) in filesToSend.enumerated() {
                    if self.sendCancelled {
                        DispatchQueue.main.async {
                            self.finishSend(peer: peer, success: false, message: "已取消发送")
                        }
                        return
                    }
                    let tid = "ext_\(Int(Date().timeIntervalSince1970 * 1000))_\(idx)"
                    DispatchQueue.main.async {
                        self.activeTransferId = tid
                        self.progressLabel.text = filesToSend.count > 1
                            ? "(\(idx + 1)/\(filesToSend.count)) \(file.name)"
                            : "正在发送 \(file.name)"
                    }

                    let rawFd = open(file.fileURL.path, O_RDONLY)
                    if rawFd < 0 {
                        DispatchQueue.main.async {
                            self.finishSend(peer: peer, success: false, message: "无法读取文件 \(file.name)")
                        }
                        return
                    }

                    var err: NSError?
                    _ = node.sendFileFD(
                        addr,
                        fd: Int(rawFd),
                        transferID: tid,
                        fileName: file.name,
                        fileSize: file.size,
                        mimeType: file.mimeType,
                        senderID: senderId,
                        senderName: senderName,
                        syncToClipboard: syncToClipboard,
                        listener: nil,
                        error: &err
                    )

                    if let err = err {
                        let msg = self.sendCancelled ? "已取消发送" : "发送失败：\(err.localizedDescription)"
                        DispatchQueue.main.async {
                            self.finishSend(peer: peer, success: false, message: msg)
                        }
                        return
                    }
                }

                let okMsg = syncToClipboard
                    ? "已发送至 \(peer.name)，电脑可直接 Ctrl+V 粘贴！"
                    : "已发送 \(filesToSend.count) 个文件至 \(peer.name)"
                DispatchQueue.main.async {
                    self.finishSend(peer: peer, success: true, message: okMsg)
                }
            } else {
                var err: NSError?
                let contentType = self.sharedURLString != nil ? "url" : "text"
                _ = node.sendClipboard(
                    addr,
                    senderID: senderId,
                    senderName: senderName,
                    content: textToSend,
                    contentType: contentType,
                    openURL: openUrlOnPeer,
                    autoCopy: true,
                    error: &err
                )
                if let err = err {
                    DispatchQueue.main.async {
                        self.finishSend(peer: peer, success: false, message: "发送失败：\(err.localizedDescription)")
                    }
                    return
                }
                let okMsg = openUrlOnPeer
                    ? "已在 \(peer.name) 浏览器打开链接"
                    : "已同步剪贴板至 \(peer.name)"
                DispatchQueue.main.async {
                    self.finishSend(peer: peer, success: true, message: okMsg)
                }
            }
        }
    }

    private func handleTransferProgress(_ json: String?) {
        guard let str = json,
              let data = str.data(using: .utf8),
              let dict = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else {
            return
        }
        let progress = (dict["progress"] as? Int) ?? 0
        let speedBps = (dict["speedBytesPerSec"] as? Int64) ?? Int64((dict["speedBytesPerSec"] as? Int) ?? 0)
        let avgMBps = (dict["avgMBps"] as? Double) ?? 0
        let fileName = (dict["fileName"] as? String) ?? ""

        DispatchQueue.main.async { [weak self] in
            guard let self = self, self.isSending else { return }
            self.progressView.setProgress(Float(min(max(progress, 0), 100)) / 100.0, animated: true)
            let speedStr = speedBps > 0
                ? "\(Self.formatBytes(speedBps))/s"
                : String(format: "%.1f MB/s", avgMBps)
            self.progressSpeedLabel.text = "\(progress)% · \(speedStr)"
            if !fileName.isEmpty {
                self.progressLabel.text = "正在发送 \(fileName)"
            }
        }
    }

    private func finishSend(peer: DiscoveredPeer, success: Bool, message: String) {
        isSending = false
        activePeerId = nil
        activeTransferId = nil

        if success {
            sentPeerIds.insert(peer.id)
            progressView.setProgress(1.0, animated: true)
            progressLabel.text = "✅ \(message)"
            progressSpeedLabel.text = "传输完成"
            UINotificationFeedbackGenerator().notificationOccurred(.success)
            tableView.reloadData()
            showToast(message)
            DispatchQueue.main.asyncAfter(deadline: .now() + 1.15) { [weak self] in
                self?.handleCloseTap()
            }
        } else {
            progressBanner.isHidden = true
            UINotificationFeedbackGenerator().notificationOccurred(.error)
            tableView.reloadData()
            showToast(message)
        }
    }

    // MARK: - Disk Staging Helpers (Zero RAM Spikes)

    private static func copyDiskFile(from srcURL: URL, into dir: URL, defaultName: String, fallbackMime: String) -> StagedFile? {
        let accessed = srcURL.startAccessingSecurityScopedResource()
        defer { if accessed { srcURL.stopAccessingSecurityScopedResource() } }

        let rawName = srcURL.lastPathComponent.isEmpty ? defaultName : srcURL.lastPathComponent
        let destURL = uniqueDest(in: dir, preferredName: sanitizeName(rawName))
        do {
            try FileManager.default.copyItem(at: srcURL, to: destURL)
            let size = (try? FileManager.default.attributesOfItem(atPath: destURL.path)[.size] as? NSNumber)?.int64Value ?? 0
            guard size > 0 else { return nil }
            let mime = mimeType(forExtension: destURL.pathExtension, fallback: fallbackMime)
            let isImg = mime.hasPrefix("image/")
            return StagedFile(name: destURL.lastPathComponent, mimeType: mime, size: size, fileURL: destURL, isImage: isImg)
        } catch {
            return nil
        }
    }

    private func stageImage(from provider: NSItemProvider, into dir: URL, index: Int, completion: @escaping (StagedFile?) -> Void) {
        // 1. Prefer loadFileRepresentation: copies compressed file directly on disk (0 bitmap RAM!)
        provider.loadFileRepresentation(forTypeIdentifier: UTType.image.identifier) { tempURL, _ in
            if let tempURL = tempURL,
               let staged = Self.copyDiskFile(from: tempURL, into: dir, defaultName: "image_\(index + 1).jpg", fallbackMime: "image/jpeg") {
                completion(staged)
                return
            }

            // 2. Fallback for in-memory screenshot UIImage
            provider.loadItem(forTypeIdentifier: UTType.image.identifier, options: nil) { item, _ in
                if let url = item as? URL, url.isFileURL,
                   let staged = Self.copyDiskFile(from: url, into: dir, defaultName: "image_\(index + 1).jpg", fallbackMime: "image/jpeg") {
                    completion(staged)
                    return
                }
                if let image = item as? UIImage {
                    let staged = autoreleasepool { () -> StagedFile? in
                        let base = Self.cleanSuggestedName(provider.suggestedName) ?? "screenshot_\(Int(Date().timeIntervalSince1970))_\(index + 1)"
                        guard let jpg = image.jpegData(compressionQuality: 0.90), !jpg.isEmpty else { return nil }
                        let name = base.lowercased().hasSuffix(".jpg") || base.lowercased().hasSuffix(".jpeg") ? base : "\(base).jpg"
                        let dest = Self.uniqueDest(in: dir, preferredName: name)
                        do {
                            try jpg.write(to: dest, options: .atomic)
                            return StagedFile(name: dest.lastPathComponent, mimeType: "image/jpeg", size: Int64(jpg.count), fileURL: dest, isImage: true)
                        } catch {
                            return nil
                        }
                    }
                    completion(staged)
                    return
                }
                if let data = item as? Data, !data.isEmpty {
                    let base = Self.cleanSuggestedName(provider.suggestedName) ?? "screenshot_\(Int(Date().timeIntervalSince1970))_\(index + 1)"
                    let name = base.contains(".") ? base : "\(base).png"
                    let dest = Self.uniqueDest(in: dir, preferredName: name)
                    if (try? data.write(to: dest, options: .atomic)) != nil {
                        completion(StagedFile(name: dest.lastPathComponent, mimeType: "image/png", size: Int64(data.count), fileURL: dest, isImage: true))
                        return
                    }
                }
                completion(nil)
            }
        }
    }

    private func stageFileURL(from provider: NSItemProvider, into dir: URL, index: Int, completion: @escaping (StagedFile?) -> Void) {
        provider.loadItem(forTypeIdentifier: UTType.fileURL.identifier, options: nil) { item, _ in
            if let url = item as? URL, url.isFileURL,
               let staged = Self.copyDiskFile(from: url, into: dir, defaultName: "shared_\(index + 1).bin", fallbackMime: "application/octet-stream") {
                completion(staged)
                return
            }
            if let data = item as? Data,
               let str = String(data: data, encoding: .utf8),
               let url = URL(string: str),
               url.isFileURL,
               let staged = Self.copyDiskFile(from: url, into: dir, defaultName: "shared_\(index + 1).bin", fallbackMime: "application/octet-stream") {
                completion(staged)
                return
            }
            self.stageGenericFile(from: provider, typeIdentifier: UTType.fileURL.identifier, into: dir, index: index, completion: completion)
        }
    }

    private func stageGenericFile(from provider: NSItemProvider, typeIdentifier: String, into dir: URL, index: Int, completion: @escaping (StagedFile?) -> Void) {
        provider.loadFileRepresentation(forTypeIdentifier: typeIdentifier) { tempURL, _ in
            if let tempURL = tempURL,
               let staged = Self.copyDiskFile(from: tempURL, into: dir, defaultName: "shared_\(index + 1).bin", fallbackMime: "application/octet-stream") {
                completion(staged)
                return
            }
            provider.loadItem(forTypeIdentifier: typeIdentifier, options: nil) { item, _ in
                if let url = item as? URL, url.isFileURL {
                    completion(Self.copyDiskFile(from: url, into: dir, defaultName: "shared_\(index + 1).bin", fallbackMime: "application/octet-stream"))
                    return
                }
                if let data = item as? Data, !data.isEmpty {
                    let name = Self.cleanSuggestedName(provider.suggestedName) ?? "shared_\(index + 1).bin"
                    let dest = Self.uniqueDest(in: dir, preferredName: name)
                    if (try? data.write(to: dest, options: .atomic)) != nil {
                        let mime = Self.mimeType(forExtension: dest.pathExtension, fallback: "application/octet-stream")
                        completion(StagedFile(name: dest.lastPathComponent, mimeType: mime, size: Int64(data.count), fileURL: dest, isImage: mime.hasPrefix("image/")))
                        return
                    }
                }
                completion(nil)
            }
        }
    }

    // MARK: - Utilities

    private static func makeDownsampledThumbnail(url: URL, maxPixel: Int) -> UIImage? {
        guard let src = CGImageSourceCreateWithURL(url as CFURL, nil) else { return nil }
        let opts: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceShouldCacheImmediately: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceThumbnailMaxPixelSize: maxPixel
        ]
        guard let cgImg = CGImageSourceCreateThumbnailAtIndex(src, 0, opts as CFDictionary) else { return nil }
        return UIImage(cgImage: cgImg)
    }

    private static func extractFirstURL(from text: String) -> String? {
        guard let detector = try? NSDataDetector(types: NSTextCheckingResult.CheckingType.link.rawValue) else { return nil }
        let range = NSRange(text.startIndex..<text.endIndex, in: text)
        guard let match = detector.firstMatch(in: text, options: [], range: range),
              let url = match.url,
              let scheme = url.scheme?.lowercased(),
              scheme == "http" || scheme == "https" else {
            return nil
        }
        return url.absoluteString
    }

    private static func sanitizeName(_ raw: String) -> String {
        let invalid = CharacterSet(charactersIn: "/\\:*?\"<>|\r\n\t")
        let cleaned = raw.components(separatedBy: invalid).joined(separator: "_").trimmingCharacters(in: .whitespacesAndNewlines)
        return cleaned.isEmpty ? "shared_file" : String(cleaned.prefix(140))
    }

    private static func cleanSuggestedName(_ raw: String?) -> String? {
        guard let raw = raw?.trimmingCharacters(in: .whitespacesAndNewlines), !raw.isEmpty else { return nil }
        return sanitizeName(raw)
    }

    private static func uniqueDest(in dir: URL, preferredName: String) -> URL {
        let first = dir.appendingPathComponent(preferredName)
        if !FileManager.default.fileExists(atPath: first.path) { return first }
        let stem = (preferredName as NSString).deletingPathExtension
        let ext = (preferredName as NSString).pathExtension
        for i in 1...999 {
            let candidate = dir.appendingPathComponent(ext.isEmpty ? "\(stem)_\(i)" : "\(stem)_\(i).\(ext)")
            if !FileManager.default.fileExists(atPath: candidate.path) { return candidate }
        }
        return dir.appendingPathComponent("\(UUID().uuidString)_\(preferredName)")
    }

    private static func mimeType(forExtension ext: String, fallback: String) -> String {
        if !ext.isEmpty, let ut = UTType(filenameExtension: ext), let mime = ut.preferredMIMEType {
            return mime
        }
        return fallback
    }

    private static func formatBytes(_ bytes: Int64) -> String {
        if bytes < 1024 { return "\(bytes) B" }
        let kb = Double(bytes) / 1024.0
        if kb < 1024 { return String(format: "%.0f KB", kb) }
        let mb = kb / 1024.0
        if mb < 1024 { return String(format: "%.1f MB", mb) }
        return String(format: "%.2f GB", mb / 1024.0)
    }

    private static func extractIPv4(from addresses: [Data]?) -> String? {
        guard let addresses = addresses else { return nil }
        for data in addresses {
            var ip: String?
            data.withUnsafeBytes { rawBuf in
                guard let sa = rawBuf.baseAddress?.assumingMemoryBound(to: sockaddr.self),
                      sa.pointee.sa_family == sa_family_t(AF_INET) else { return }
                let sin = rawBuf.baseAddress!.assumingMemoryBound(to: sockaddr_in.self)
                var inAddr = sin.pointee.sin_addr
                var buf = [CChar](repeating: 0, count: Int(INET_ADDRSTRLEN))
                if inet_ntop(AF_INET, &inAddr, &buf, socklen_t(INET_ADDRSTRLEN)) != nil {
                    ip = String(cString: buf)
                }
            }
            if let found = ip, !found.hasPrefix("127.") {
                return found
            }
        }
        return nil
    }
}

// MARK: - Bonjour Delegates

extension ShareViewController: NetServiceBrowserDelegate, NetServiceDelegate {
    func netServiceBrowser(_ browser: NetServiceBrowser, didFind service: NetService, moreComing: Bool) {
        resolvingServices.insert(service)
        service.delegate = self
        service.resolve(withTimeout: 5.0)
    }

    func netServiceBrowser(_ browser: NetServiceBrowser, didRemove service: NetService, moreComing: Bool) {
        resolvingServices.remove(service)
        let id = serviceNameToPeerId.removeValue(forKey: service.name) ?? service.name
        if peersById.removeValue(forKey: id) != nil {
            rebuildPeerList()
        }
    }

    func netServiceDidResolveAddress(_ sender: NetService) {
        let txtRaw = sender.txtRecordData().map { NetService.dictionary(fromTXTRecord: $0) } ?? [:]
        func txtStr(_ key: String) -> String {
            guard let d = txtRaw[key], let s = String(data: d, encoding: .utf8) else { return "" }
            return s.trimmingCharacters(in: .whitespacesAndNewlines)
        }

        guard let ip = Self.extractIPv4(from: sender.addresses) else { return }
        let peerId = txtStr("id").isEmpty ? sender.name : txtStr("id")
        let peer = DiscoveredPeer(
            id: peerId,
            name: txtStr("name").isEmpty ? sender.name : txtStr("name"),
            ip: ip,
            port: sender.port > 0 ? sender.port : 4433,
            platform: txtStr("platform").isEmpty ? "desktop" : txtStr("platform"),
            deviceType: txtStr("deviceType").isEmpty ? "desktop" : txtStr("deviceType")
        )
        serviceNameToPeerId[sender.name] = peerId
        peersById[peerId] = peer
        rebuildPeerList()
    }
}

// MARK: - UITableViewDataSource & UITableViewDelegate

extension ShareViewController: UITableViewDataSource, UITableViewDelegate {
    func tableView(_ tableView: UITableView, numberOfRowsInSection section: Int) -> Int {
        return sortedPeers.count
    }

    func tableView(_ tableView: UITableView, cellForRowAt indexPath: IndexPath) -> UITableViewCell {
        guard let cell = tableView.dequeueReusableCell(withIdentifier: SharePeerCell.reuseId, for: indexPath) as? SharePeerCell else {
            return UITableViewCell()
        }
        let peer = sortedPeers[indexPath.row]
        let state: SharePeerCell.SendState
        if activePeerId == peer.id && isSending {
            state = .sending
        } else if sentPeerIds.contains(peer.id) {
            state = .sent
        } else {
            state = .ready
        }
        cell.configure(
            name: peer.name,
            subtitle: "\(Self.platformTitle(peer.platform)) · \(peer.ip):\(peer.port)",
            symbolName: Self.platformSymbol(platform: peer.platform, deviceType: peer.deviceType),
            state: state
        )
        return cell
    }

    func tableView(_ tableView: UITableView, didSelectRowAt indexPath: IndexPath) {
        tableView.deselectRow(at: indexPath, animated: true)
        guard indexPath.row < sortedPeers.count else { return }
        sendToPeer(sortedPeers[indexPath.row])
    }

    private static func platformTitle(_ platform: String) -> String {
        switch platform.lowercased() {
        case "windows": return "Windows"
        case "macos", "darwin": return "macOS"
        case "android": return "Android"
        case "ios": return "iOS"
        case "linux": return "Linux"
        default: return "局域网设备"
        }
    }

    private static func platformSymbol(platform: String, deviceType: String) -> String {
        let p = platform.lowercased()
        if p == "macos" || p == "darwin" { return "laptopcomputer" }
        if p == "windows" || p == "linux" || deviceType == "desktop" { return "desktopcomputer" }
        if deviceType == "tablet" { return "ipad" }
        return "iphone"
    }
}

// MARK: - Peer Row Cell

private final class SharePeerCell: UITableViewCell {
    static let reuseId = "SharePeerCell"

    enum SendState {
        case ready
        case sending
        case sent
    }

    private let card = UIView()
    private let iconBg = UIView()
    private let iconView = UIImageView()
    private let nameLabel = UILabel()
    private let subLabel = UILabel()
    private let actionBadge = UILabel()

    override init(style: UITableViewCell.CellStyle, reuseIdentifier: String?) {
        super.init(style: style, reuseIdentifier: reuseIdentifier)
        backgroundColor = .clear
        selectionStyle = .none

        card.translatesAutoresizingMaskIntoConstraints = false
        card.backgroundColor = .secondarySystemBackground
        card.layer.cornerRadius = 15
        contentView.addSubview(card)

        iconBg.translatesAutoresizingMaskIntoConstraints = false
        iconBg.backgroundColor = UIColor.systemBlue.withAlphaComponent(0.13)
        iconBg.layer.cornerRadius = 20
        card.addSubview(iconBg)

        iconView.translatesAutoresizingMaskIntoConstraints = false
        iconView.tintColor = .systemBlue
        iconView.contentMode = .scaleAspectFit
        iconBg.addSubview(iconView)

        nameLabel.translatesAutoresizingMaskIntoConstraints = false
        nameLabel.font = UIFont.systemFont(ofSize: 15, weight: .semibold)
        nameLabel.textColor = .label

        subLabel.translatesAutoresizingMaskIntoConstraints = false
        subLabel.font = UIFont.monospacedDigitSystemFont(ofSize: 12, weight: .regular)
        subLabel.textColor = .secondaryLabel

        let textStack = UIStackView(arrangedSubviews: [nameLabel, subLabel])
        textStack.translatesAutoresizingMaskIntoConstraints = false
        textStack.axis = .vertical
        textStack.spacing = 2
        card.addSubview(textStack)

        actionBadge.translatesAutoresizingMaskIntoConstraints = false
        actionBadge.font = UIFont.systemFont(ofSize: 13, weight: .semibold)
        actionBadge.textAlignment = .center
        actionBadge.layer.cornerRadius = 14
        actionBadge.clipsToBounds = true
        card.addSubview(actionBadge)

        NSLayoutConstraint.activate([
            card.topAnchor.constraint(equalTo: contentView.topAnchor, constant: 4),
            card.bottomAnchor.constraint(equalTo: contentView.bottomAnchor, constant: -4),
            card.leadingAnchor.constraint(equalTo: contentView.leadingAnchor),
            card.trailingAnchor.constraint(equalTo: contentView.trailingAnchor),

            iconBg.leadingAnchor.constraint(equalTo: card.leadingAnchor, constant: 12),
            iconBg.centerYAnchor.constraint(equalTo: card.centerYAnchor),
            iconBg.widthAnchor.constraint(equalToConstant: 40),
            iconBg.heightAnchor.constraint(equalToConstant: 40),

            iconView.centerXAnchor.constraint(equalTo: iconBg.centerXAnchor),
            iconView.centerYAnchor.constraint(equalTo: iconBg.centerYAnchor),
            iconView.widthAnchor.constraint(equalToConstant: 21),
            iconView.heightAnchor.constraint(equalToConstant: 21),

            textStack.leadingAnchor.constraint(equalTo: iconBg.trailingAnchor, constant: 11),
            textStack.trailingAnchor.constraint(lessThanOrEqualTo: actionBadge.leadingAnchor, constant: -10),
            textStack.centerYAnchor.constraint(equalTo: card.centerYAnchor),

            actionBadge.trailingAnchor.constraint(equalTo: card.trailingAnchor, constant: -12),
            actionBadge.centerYAnchor.constraint(equalTo: card.centerYAnchor),
            actionBadge.widthAnchor.constraint(greaterThanOrEqualToConstant: 64),
            actionBadge.heightAnchor.constraint(equalToConstant: 28)
        ])
    }

    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    func configure(name: String, subtitle: String, symbolName: String, state: SendState) {
        nameLabel.text = name
        subLabel.text = subtitle
        iconView.image = UIImage(systemName: symbolName)

        switch state {
        case .ready:
            actionBadge.text = "  发送  "
            actionBadge.backgroundColor = .systemBlue
            actionBadge.textColor = .white
        case .sending:
            actionBadge.text = " 发送中 "
            actionBadge.backgroundColor = UIColor.systemBlue.withAlphaComponent(0.18)
            actionBadge.textColor = .systemBlue
        case .sent:
            actionBadge.text = " 已发送 "
            actionBadge.backgroundColor = UIColor.systemGreen.withAlphaComponent(0.18)
            actionBadge.textColor = .systemGreen
        }
    }
}

// MARK: - Sharelib QUIC Listener Bridge

private final class ShareExtQUICBridge: NSObject, SharelibQUICListenerProtocol {
    private let onProgressHandler: (String?) -> Void

    init(onProgress: @escaping (String?) -> Void) {
        self.onProgressHandler = onProgress
    }

    func onPeerConnected(_ remoteAddr: String?) {}
    func onMessage(_ remoteAddr: String?, message: String?) {}
    func onClipboardReceived(_ clipboardJSON: String?) {}
    func onFileReceived(_ fileJSON: String?) {}
    func onTransferProgress(_ progressJSON: String?) {
        onProgressHandler(progressJSON)
    }
    func onChatReceived(_ chatJSON: String?) {}
    func onError(_ code: Int, message: String?) {}
}
