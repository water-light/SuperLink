import Foundation
import Darwin
import UIKit
import AudioToolbox
import AVFoundation
import PhotosUI
import UserNotifications
import Vision
import UniformTypeIdentifiers
import Capacitor
import Sharelib

@objc(SharelibPlugin)
public class SharelibPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "SharelibPlugin"
    public let jsName = "Sharelib"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "getVersion", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "greet", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "connectClient", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "echo", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "mdnsStart", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "mdnsUpdateConfig", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "mdnsScan", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "mdnsTriggerQuery", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "mdnsGetDevices", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "mdnsStop", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "quicStartServer", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "quicStopServer", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "quicStatus", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "quicPing", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "quicSendMessage", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "quicSendClipboard", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "quicSendChat", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "quicSendFile", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "quicSendUri", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "quicSpeedTest", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "quicCancelTransfer", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "p2pGatherTicket", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "p2pStopKeepalive", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "p2pParseTicket", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "p2pConnect", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "p2pPunch", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "p2pCancelPunch", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "scanQrCode", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "notifyIncomingMessage", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "ensureMediaPermissions", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setCallAudioRoute", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setClipboardAutoSync", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "getSystemClipboard", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setSystemClipboard", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "openUrl", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "pickFiles", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "openLocalFile", returnType: CAPPluginReturnPromise)
    ]

    private let workQueue = DispatchQueue(label: "com.superlink.sharelib.work", attributes: .concurrent)
    private let stateLock = NSLock()

    private var client: SharelibClient?
    private var clientListenerBridge: ClientListenerBridge?

    private var quicNode: SharelibQUICNode?
    private var quicListenerBridge: QUICListenerBridge?

    // Native Apple Bonjour (NetService / NetServiceBrowser) — works with free Apple IDs
    // without requiring com.apple.developer.networking.multicast entitlement.
    private var publishedService: NetService?
    private var serviceBrowser: NetServiceBrowser?
    private var resolvingServices: Set<NetService> = []
    private var discoveredDevices: [String: [String: Any]] = [:]
    private var serviceNameToDeviceId: [String: String] = [:]
    private var isAdvertising = false
    private var isDiscovering = false
    private var currentConfig = MDNSLocalConfig()

    // Clipboard sync state
    private static let globalSuppressLock = NSLock()
    private static var globalClipboardSuppressUntil = Date.distantPast
    private var clipboardAutoSync = true
    private var lastClipboardText = ""
    private var clipboardSuppressUntil = Date.distantPast
    private var pasteboardObserver: NSObjectProtocol?
    private var becomeActiveObserver: NSObjectProtocol?

    public static func suppressClipboardAutoSync(seconds: TimeInterval) {
        globalSuppressLock.lock()
        let next = Date().addingTimeInterval(seconds)
        if next > globalClipboardSuppressUntil {
            globalClipboardSuppressUntil = next
        }
        globalSuppressLock.unlock()
    }

    // Native file picker & preview state
    private var pendingPickCall: CAPPluginCall?
    private var documentInteractionController: UIDocumentInteractionController?

    private struct MDNSLocalConfig {
        var deviceId: String = ""
        var deviceName: String = UIDevice.current.name
        var platform: String = "ios"
        var deviceType: String = UIDevice.current.userInterfaceIdiom == .pad ? "tablet" : "phone"
        var fingerprint: String = ""
        var proto: String = "QUIC"
        var port: Int = 4433
        var serviceType: String = "_superlink._udp"
        var includeSelf: Bool = false
    }

    public override func load() {
        super.load()
        setupClipboardObservers()
    }

    deinit {
        teardownClipboardObservers()
        DispatchQueue.main.async { [weak self] in
            self?.stopBonjourAdvertise()
            self?.stopBonjourDiscovery()
        }
        stateLock.lock()
        let node = quicNode
        quicNode = nil
        stateLock.unlock()
        node?.close()
    }

    // MARK: - Basic Sharelib Methods

    @objc func getVersion(_ call: CAPPluginCall) {
        workQueue.async {
            call.resolve(["version": SharelibVersion()])
        }
    }

    @objc func greet(_ call: CAPPluginCall) {
        let name = call.getString("name") ?? "SuperLink"
        workQueue.async {
            call.resolve(["message": SharelibGreet(name)])
        }
    }

    @objc func connectClient(_ call: CAPPluginCall) {
        let endpoint = call.getString("endpoint") ?? "127.0.0.1:4433"
        workQueue.async { [weak self] in
            guard let self = self else { return }
            guard let created = SharelibNewClient(endpoint) else {
                call.reject("SharelibNewClient 失败")
                return
            }
            let bridge = ClientListenerBridge(plugin: self)
            created.setListener(bridge)
            self.stateLock.lock()
            self.client = created
            self.clientListenerBridge = bridge
            self.stateLock.unlock()
            call.resolve(["endpoint": created.endpoint()])
        }
    }

    @objc func echo(_ call: CAPPluginCall) {
        let text = call.getString("text") ?? ""
        let fallbackEndpoint = call.getString("endpoint") ?? "127.0.0.1:4433"
        workQueue.async { [weak self] in
            guard let self = self else { return }
            self.stateLock.lock()
            if self.client == nil {
                self.client = SharelibNewClient(fallbackEndpoint)
            }
            let current = self.client
            self.stateLock.unlock()

            guard let current = current else {
                call.reject("SharelibClient 不可用")
                return
            }
            do {
                let data = text.data(using: .utf8) ?? Data()
                let output = try current.echo(data)
                let echoed = String(data: output, encoding: .utf8) ?? ""
                call.resolve([
                    "echoed": echoed,
                    "byteLength": output.count,
                    "endpoint": current.endpoint()
                ])
            } catch {
                call.reject("Client.echo() 失败: \(error.localizedDescription)")
            }
        }
    }

    // MARK: - mDNS (Native Apple Bonjour, compatible with share_lib _superlink._udp)

    @objc func mdnsStart(_ call: CAPPluginCall) {
        let cfg = parseMDNSConfig(call)
        let advertise = call.getBool("advertise") ?? true
        let discover = call.getBool("discover") ?? true

        DispatchQueue.main.async { [weak self] in
            guard let self = self else { return }
            self.currentConfig = cfg
            if advertise {
                self.startBonjourAdvertise(cfg)
            } else {
                self.stopBonjourAdvertise()
            }
            if discover {
                self.startBonjourDiscovery(cfg)
            } else {
                self.stopBonjourDiscovery()
            }

            call.resolve([
                "localIp": Self.detectLocalWiFiIPv4(),
                "advertising": self.isAdvertising,
                "discovering": self.isDiscovering,
                "serviceType": cfg.serviceType
            ])
        }
    }

    @objc func mdnsUpdateConfig(_ call: CAPPluginCall) {
        let cfg = parseMDNSConfig(call)
        let discoverable = call.getBool("discoverable")

        DispatchQueue.main.async { [weak self] in
            guard let self = self else { return }
            self.currentConfig = cfg
            if let discoverable = discoverable {
                if discoverable {
                    self.startBonjourAdvertise(cfg)
                } else {
                    self.stopBonjourAdvertise()
                }
            } else if self.isAdvertising {
                self.startBonjourAdvertise(cfg)
            }

            call.resolve([
                "localIp": Self.detectLocalWiFiIPv4(),
                "advertising": self.isAdvertising,
                "discovering": self.isDiscovering
            ])
        }
    }

    @objc func mdnsScan(_ call: CAPPluginCall) {
        let timeoutMs = min(max(call.getInt("timeoutMs") ?? 2200, 500), 10000)
        let cfg = parseMDNSConfig(call)

        DispatchQueue.main.async { [weak self] in
            guard let self = self else { return }
            self.currentConfig = cfg
            self.discoveredDevices.removeAll()
            self.serviceNameToDeviceId.removeAll()
            self.startBonjourDiscovery(cfg)

            DispatchQueue.main.asyncAfter(deadline: .now() + .milliseconds(timeoutMs)) { [weak self] in
                guard let self = self else { return }
                let devices = Array(self.discoveredDevices.values)
                call.resolve([
                    "devices": devices,
                    "count": devices.count,
                    "localIp": Self.detectLocalWiFiIPv4()
                ])
            }
        }
    }

    @objc func mdnsTriggerQuery(_ call: CAPPluginCall) {
        DispatchQueue.main.async { [weak self] in
            guard let self = self else { return }
            self.startBonjourDiscovery(self.currentConfig)
            call.resolve(["ok": true])
        }
    }

    @objc func mdnsGetDevices(_ call: CAPPluginCall) {
        DispatchQueue.main.async { [weak self] in
            guard let self = self else { return }
            call.resolve([
                "devices": Array(self.discoveredDevices.values),
                "localIp": Self.detectLocalWiFiIPv4(),
                "advertising": self.isAdvertising,
                "discovering": self.isDiscovering
            ])
        }
    }

    @objc func mdnsStop(_ call: CAPPluginCall) {
        let stopAdv = call.getBool("stopAdvertise") ?? true
        let stopDisc = call.getBool("stopDiscover") ?? true

        DispatchQueue.main.async { [weak self] in
            guard let self = self else { return }
            if stopAdv { self.stopBonjourAdvertise() }
            if stopDisc { self.stopBonjourDiscovery() }
            call.resolve([
                "advertising": self.isAdvertising,
                "discovering": self.isDiscovering
            ])
        }
    }

    private func parseMDNSConfig(_ call: CAPPluginCall) -> MDNSLocalConfig {
        var cfg = currentConfig
        if let v = call.getString("deviceId"), !v.isEmpty { cfg.deviceId = v }
        if cfg.deviceId.isEmpty { cfg.deviceId = "ios_\(UUID().uuidString.prefix(8))" }
        if let v = call.getString("deviceName"), !v.isEmpty { cfg.deviceName = v }
        if let v = call.getString("platform"), !v.isEmpty { cfg.platform = v }
        if let v = call.getString("deviceType"), !v.isEmpty { cfg.deviceType = v }
        if let v = call.getString("fingerprint") { cfg.fingerprint = v }
        if let v = call.getString("protocol"), !v.isEmpty { cfg.proto = v }
        if let p = call.getInt("port"), p > 0 { cfg.port = p }
        if let s = call.getString("serviceType"), !s.isEmpty { cfg.serviceType = s }
        if let inc = call.getBool("includeSelf") { cfg.includeSelf = inc }
        return cfg
    }

    private func normalizedBonjourType(_ raw: String) -> String {
        var s = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        if s.isEmpty { s = "_superlink._udp" }
        if s.hasSuffix(".local.") { s = String(s.dropLast(7)) }
        if s.hasSuffix(".local") { s = String(s.dropLast(6)) }
        if !s.hasSuffix(".") { s += "." }
        return s
    }

    private func startBonjourAdvertise(_ cfg: MDNSLocalConfig) {
        stopBonjourAdvertise()
        let bonjourType = normalizedBonjourType(cfg.serviceType)
        let service = NetService(domain: "local.", type: bonjourType, name: cfg.deviceId, port: Int32(cfg.port))
        service.delegate = self

        var txt: [String: Data] = [
            "id": Data(cfg.deviceId.utf8),
            "name": Data(cfg.deviceName.utf8),
            "platform": Data(cfg.platform.utf8),
            "deviceType": Data(cfg.deviceType.utf8),
            "protocol": Data(cfg.proto.utf8),
            "ver": Data(SharelibVersion().utf8)
        ]
        if !cfg.fingerprint.isEmpty {
            txt["fingerprint"] = Data(cfg.fingerprint.utf8)
        }
        service.setTXTRecord(NetService.data(fromTXTRecord: txt))
        service.publish()
        publishedService = service
        isAdvertising = true
    }

    private func stopBonjourAdvertise() {
        publishedService?.stop()
        publishedService?.delegate = nil
        publishedService = nil
        isAdvertising = false
    }

    private func startBonjourDiscovery(_ cfg: MDNSLocalConfig) {
        stopBonjourDiscovery()
        let browser = NetServiceBrowser()
        browser.delegate = self
        browser.searchForServices(ofType: normalizedBonjourType(cfg.serviceType), inDomain: "local.")
        serviceBrowser = browser
        isDiscovering = true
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
        isDiscovering = false
    }

    // MARK: - QUIC Server, Client, SpeedTest, Clipboard & Zero-Copy File Transfer

    private func getOrCreateQUICNode() -> SharelibQUICNode? {
        stateLock.lock()
        defer { stateLock.unlock() }
        if let existing = quicNode {
            return existing
        }
        guard let created = SharelibNewQUICNode() else { return nil }
        if let recvDir = resolveReceiveDir() {
            created.setReceiveDir(recvDir.path)
        }
        let bridge = QUICListenerBridge(plugin: self)
        created.setListener(bridge)
        quicNode = created
        quicListenerBridge = bridge
        return created
    }

    private func resolveReceiveDir() -> URL? {
        guard let docs = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask).first else {
            return nil
        }
        let dir = docs.appendingPathComponent("SuperLink", isDirectory: true)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        return dir
    }

    @objc func quicStartServer(_ call: CAPPluginCall) {
        let port = call.getInt("port") ?? 4433
        workQueue.async { [weak self] in
            guard let self = self, let node = self.getOrCreateQUICNode() else {
                call.reject("QUICNode 初始化失败")
                return
            }
            var boundPort: Int = 0
            do {
                try node.startServer(port, ret0_: &boundPort)
                call.resolve([
                    "running": node.isServerRunning(),
                    "port": boundPort
                ])
            } catch {
                call.reject("QUIC 服务启动失败: \(error.localizedDescription)")
            }
        }
    }

    @objc func quicStopServer(_ call: CAPPluginCall) {
        workQueue.async { [weak self] in
            guard let self = self else { return }
            self.stateLock.lock()
            let node = self.quicNode
            self.stateLock.unlock()
            node?.stopServer()
            call.resolve(["running": node?.isServerRunning() ?? false])
        }
    }

    @objc func quicStatus(_ call: CAPPluginCall) {
        workQueue.async { [weak self] in
            guard let self = self else { return }
            self.stateLock.lock()
            let node = self.quicNode
            self.stateLock.unlock()
            call.resolve([
                "running": node?.isServerRunning() ?? false,
                "port": node?.serverPort() ?? 0
            ])
        }
    }

    @objc func quicPing(_ call: CAPPluginCall) {
        let addr = (call.getString("addr") ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let timeoutMs = call.getInt("timeoutMs") ?? 3000
        guard !addr.isEmpty else {
            call.reject("目标地址 addr 不能为空")
            return
        }
        workQueue.async { [weak self] in
            guard let self = self, let node = self.getOrCreateQUICNode() else {
                call.reject("QUICNode 不可用")
                return
            }
            var rttMs: Double = 0
            do {
                try node.ping(addr, timeoutMs: timeoutMs, ret0_: &rttMs)
                call.resolve(["addr": addr, "rttMs": rttMs])
            } catch {
                call.reject("QUIC Ping 失败: \(error.localizedDescription)")
            }
        }
    }

    @objc func quicSendMessage(_ call: CAPPluginCall) {
        let addr = (call.getString("addr") ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let message = call.getString("message") ?? ""
        guard !addr.isEmpty else {
            call.reject("目标地址 addr 不能为空")
            return
        }
        workQueue.async { [weak self] in
            guard let self = self, let node = self.getOrCreateQUICNode() else {
                call.reject("QUICNode 不可用")
                return
            }
            var err: NSError?
            let ack = node.sendMessage(addr, message: message, error: &err)
            if let err = err {
                call.reject("QUIC 发送消息失败: \(err.localizedDescription)")
                return
            }
            call.resolve(["addr": addr, "ack": ack])
        }
    }

    @objc func quicSendClipboard(_ call: CAPPluginCall) {
        let addr = (call.getString("addr") ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let senderId = call.getString("senderId") ?? ""
        let senderName = call.getString("senderName") ?? UIDevice.current.name
        let content = call.getString("content") ?? ""
        let contentType = call.getString("contentType") ?? "text"
        let openUrl = call.getBool("openUrl") ?? false
        let autoCopy = call.getBool("autoCopy") ?? true

        guard !addr.isEmpty else {
            call.reject("目标地址 addr 不能为空")
            return
        }
        workQueue.async { [weak self] in
            guard let self = self, let node = self.getOrCreateQUICNode() else {
                call.reject("QUICNode 不可用")
                return
            }
            var err: NSError?
            let id = node.sendClipboard(
                addr,
                senderID: senderId,
                senderName: senderName,
                content: content,
                contentType: contentType,
                openURL: openUrl,
                autoCopy: autoCopy,
                error: &err
            )
            if let err = err {
                call.reject("QUIC 剪贴板同步失败: \(err.localizedDescription)")
                return
            }
            call.resolve(["id": id, "addr": addr])
        }
    }

    @objc func quicSendChat(_ call: CAPPluginCall) {
        let addr = (call.getString("addr") ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let msgId = call.getString("msgId") ?? ""
        let senderId = call.getString("senderId") ?? ""
        let senderName = call.getString("senderName") ?? UIDevice.current.name
        let senderPlatform = call.getString("senderPlatform") ?? "ios"
        let content = call.getString("content") ?? ""
        let contentType = call.getString("contentType") ?? "text"
        let replyToId = call.getString("replyToId") ?? ""
        let replyPreview = call.getString("replyPreview") ?? ""

        guard !addr.isEmpty else {
            call.reject("目标地址 addr 不能为空")
            return
        }
        workQueue.async { [weak self] in
            guard let self = self, let node = self.getOrCreateQUICNode() else {
                call.reject("QUICNode 不可用")
                return
            }
            var err: NSError?
            let resJSON = node.sendChat(
                addr,
                msgID: msgId,
                senderID: senderId,
                senderName: senderName,
                senderPlatform: senderPlatform,
                content: content,
                contentType: contentType,
                replyToID: replyToId,
                replyPreview: replyPreview,
                error: &err
            )
            if let err = err {
                call.reject("QUIC 聊天发送失败: \(err.localizedDescription)")
                return
            }
            if let dict = Self.parseJSONObject(resJSON) {
                call.resolve(dict)
            } else {
                call.resolve(["id": msgId, "ok": true, "receivedAtMs": Int64(Date().timeIntervalSince1970 * 1000)])
            }
        }
    }

    @objc func quicSendFile(_ call: CAPPluginCall) {
        let addr = (call.getString("addr") ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let filePath = (call.getString("filePath") ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let transferId = call.getString("transferId") ?? ""
        let mimeType = call.getString("mimeType") ?? "application/octet-stream"
        let senderId = call.getString("senderId") ?? ""
        let senderName = call.getString("senderName") ?? UIDevice.current.name
        let syncToClipboard = call.getBool("syncToClipboard") ?? false

        guard !addr.isEmpty, !filePath.isEmpty else {
            call.reject("addr 和 filePath 不能为空")
            return
        }
        let url = URL(fileURLWithPath: filePath)
        sendFileURLOverQUIC(
            call: call,
            addr: addr,
            url: url,
            transferId: transferId,
            fileName: url.lastPathComponent,
            fileSizeHint: 0,
            mimeType: mimeType,
            senderId: senderId,
            senderName: senderName,
            syncToClipboard: syncToClipboard
        )
    }

    @objc func quicSendUri(_ call: CAPPluginCall) {
        let addr = (call.getString("addr") ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let uriStr = (call.getString("uri") ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let transferId = call.getString("transferId") ?? ""
        let fileName = call.getString("fileName") ?? ""
        let fileSize = Int64(call.getInt("fileSize") ?? 0)
        let mimeType = call.getString("mimeType") ?? "application/octet-stream"
        let senderId = call.getString("senderId") ?? ""
        let senderName = call.getString("senderName") ?? UIDevice.current.name
        let syncToClipboard = call.getBool("syncToClipboard") ?? false

        guard !addr.isEmpty, !uriStr.isEmpty else {
            call.reject("addr 和 uri 不能为空")
            return
        }
        let url = URL(string: uriStr) ?? URL(fileURLWithPath: uriStr)
        sendFileURLOverQUIC(
            call: call,
            addr: addr,
            url: url,
            transferId: transferId,
            fileName: fileName.isEmpty ? url.lastPathComponent : fileName,
            fileSizeHint: fileSize,
            mimeType: mimeType,
            senderId: senderId,
            senderName: senderName,
            syncToClipboard: syncToClipboard
        )
    }

    private func sendFileURLOverQUIC(
        call: CAPPluginCall,
        addr: String,
        url: URL,
        transferId: String,
        fileName: String,
        fileSizeHint: Int64,
        mimeType: String,
        senderId: String,
        senderName: String,
        syncToClipboard: Bool
    ) {
        workQueue.async { [weak self] in
            guard let self = self, let node = self.getOrCreateQUICNode() else {
                call.reject("QUICNode 不可用")
                return
            }
            let accessed = url.startAccessingSecurityScopedResource()
            defer {
                if accessed { url.stopAccessingSecurityScopedResource() }
            }

            let rawFd = open(url.path, O_RDONLY)
            guard rawFd >= 0 else {
                call.reject("无法打开文件: \(url.path)")
                return
            }

            var actualSize = fileSizeHint
            if actualSize <= 0,
               let attrs = try? FileManager.default.attributesOfItem(atPath: url.path),
               let sz = attrs[.size] as? NSNumber {
                actualSize = sz.int64Value
            }

            // Go SendFileFD takes ownership of rawFd and closes it when done.
            var err: NSError?
            let resJSON = node.sendFileFD(
                addr,
                fd: Int(rawFd),
                transferID: transferId,
                fileName: fileName,
                fileSize: actualSize,
                mimeType: mimeType,
                senderID: senderId,
                senderName: senderName,
                syncToClipboard: syncToClipboard,
                listener: nil,
                error: &err
            )
            if let err = err {
                call.reject("QUIC 文件发送失败: \(err.localizedDescription)")
                return
            }
            if let dict = Self.parseJSONObject(resJSON) {
                call.resolve(dict)
            } else {
                call.resolve(["ok": true])
            }
        }
    }

    @objc func quicSpeedTest(_ call: CAPPluginCall) {
        let addr = (call.getString("addr") ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let direction = call.getString("direction") ?? "both"
        let durationMs = call.getInt("durationMs") ?? 3000
        let streams = call.getInt("streams") ?? 4

        guard !addr.isEmpty else {
            call.reject("测速目标地址 addr 不能为空")
            return
        }
        workQueue.async { [weak self] in
            guard let self = self, let node = self.getOrCreateQUICNode() else {
                call.reject("QUICNode 不可用")
                return
            }
            let progressBridge = SpeedListenerBridge(plugin: self)
            var err: NSError?
            let resJSON = node.runSpeedTest(
                addr,
                direction: direction,
                durationMs: durationMs,
                streams: streams,
                listener: progressBridge,
                error: &err
            )
            if let err = err {
                call.reject("QUIC 测速失败: \(err.localizedDescription)")
                return
            }
            if let dict = Self.parseJSONObject(resJSON) {
                call.resolve(dict)
            } else {
                call.reject("测速结果解析失败")
            }
        }
    }

    @objc func quicCancelTransfer(_ call: CAPPluginCall) {
        let transferId = call.getString("transferId") ?? ""
        workQueue.async { [weak self] in
            guard let self = self else { return }
            self.stateLock.lock()
            let node = self.quicNode
            self.stateLock.unlock()
            let cancelled = !transferId.isEmpty && (node?.cancelTransfer(transferId) ?? false)
            call.resolve(["cancelled": cancelled])
        }
    }

    // MARK: - Serverless P2P (STUN + UPnP + IPv6 + QR Ticket)

    @objc func p2pGatherTicket(_ call: CAPPluginCall) {
        let deviceId = call.getString("deviceId") ?? ""
        let deviceName = call.getString("deviceName") ?? UIDevice.current.name
        let platform = call.getString("platform") ?? "ios"
        let timeoutMs = call.getInt("timeoutMs") ?? 3500
        workQueue.async { [weak self] in
            guard let self = self, let node = self.getOrCreateQUICNode() else {
                call.reject("QUICNode 不可用")
                return
            }
            var err: NSError?
            let resJSON = node.gatherP2PTicket(
                deviceId,
                deviceName: deviceName,
                platform: platform,
                timeoutMs: timeoutMs,
                error: &err
            )
            if let err = err {
                call.reject("生成 P2P 连接码失败: \(err.localizedDescription)")
                return
            }
            if let dict = Self.parseJSONObject(resJSON) {
                call.resolve(dict)
            } else {
                call.reject("P2P 连接码结果解析失败")
            }
        }
    }

    @objc func p2pStopKeepalive(_ call: CAPPluginCall) {
        workQueue.async { [weak self] in
            guard let self = self else { return }
            self.stateLock.lock()
            let node = self.quicNode
            self.stateLock.unlock()
            node?.stopP2PKeepalive()
            call.resolve(["ok": true])
        }
    }

    @objc func p2pParseTicket(_ call: CAPPluginCall) {
        let token = (call.getString("token") ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        guard !token.isEmpty else {
            call.reject("连接码不能为空")
            return
        }
        workQueue.async { [weak self] in
            guard let self = self, let node = self.getOrCreateQUICNode() else {
                call.reject("QUICNode 不可用")
                return
            }
            var err: NSError?
            let resJSON = node.parseP2PTicket(token, error: &err)
            if let err = err {
                call.reject("连接码格式无效: \(err.localizedDescription)")
                return
            }
            if let dict = Self.parseJSONObject(resJSON) {
                call.resolve(dict)
            } else {
                call.reject("连接码解析失败")
            }
        }
    }

    @objc func p2pConnect(_ call: CAPPluginCall) {
        let remoteToken = (call.getString("remoteToken") ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let timeoutMs = call.getInt("timeoutMs") ?? 6000
        guard !remoteToken.isEmpty else {
            call.reject("对方连接码不能为空")
            return
        }
        workQueue.async { [weak self] in
            guard let self = self, let node = self.getOrCreateQUICNode() else {
                call.reject("QUICNode 不可用")
                return
            }
            var err: NSError?
            let resJSON = node.connectP2P(remoteToken, timeoutMs: timeoutMs, error: &err)
            if let err = err {
                call.reject("P2P 直连失败: \(err.localizedDescription)")
                return
            }
            if let dict = Self.parseJSONObject(resJSON) {
                call.resolve(dict)
            } else {
                call.reject("P2P 连接结果解析失败")
            }
        }
    }

    @objc func p2pPunch(_ call: CAPPluginCall) {
        let remoteToken = (call.getString("remoteToken") ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let durationMs = call.getInt("durationMs") ?? 25000
        guard !remoteToken.isEmpty else {
            call.reject("对方连接码不能为空")
            return
        }
        workQueue.async { [weak self] in
            guard let self = self, let node = self.getOrCreateQUICNode() else {
                call.reject("QUICNode 不可用")
                return
            }
            var err: NSError?
            let resJSON = node.punchP2P(remoteToken, durationMs: durationMs, error: &err)
            if let err = err {
                call.reject("P2P 双向打洞失败: \(err.localizedDescription)")
                return
            }
            if let dict = Self.parseJSONObject(resJSON) {
                call.resolve(dict)
            } else {
                call.reject("P2P 打洞结果解析失败")
            }
        }
    }

    @objc func p2pCancelPunch(_ call: CAPPluginCall) {
        workQueue.async { [weak self] in
            guard let self = self else { return }
            self.stateLock.lock()
            let node = self.quicNode
            self.stateLock.unlock()
            let cancelled = node?.cancelP2PPunch() ?? false
            call.resolve(["cancelled": cancelled])
        }
    }

    @objc func ensureMediaPermissions(_ call: CAPPluginCall) {
        let needVideo = call.getBool("video") ?? false
        let requestMic: (@escaping (Bool) -> Void) -> Void = { done in
            AVAudioSession.sharedInstance().requestRecordPermission { granted in
                done(granted)
            }
        }
        let requestCam: (@escaping (Bool) -> Void) -> Void = { done in
            if !needVideo {
                done(true)
                return
            }
            let status = AVCaptureDevice.authorizationStatus(for: .video)
            if status == .authorized {
                done(true)
            } else if status == .notDetermined {
                AVCaptureDevice.requestAccess(for: .video) { granted in
                    done(granted)
                }
            } else {
                done(false)
            }
        }

        requestMic { audioGranted in
            requestCam { videoGranted in
                DispatchQueue.main.async {
                    call.resolve([
                        "granted": audioGranted && (!needVideo || videoGranted),
                        "audio": audioGranted,
                        "video": needVideo ? videoGranted : false
                    ])
                }
            }
        }
    }

    @objc func setCallAudioRoute(_ call: CAPPluginCall) {
        let active = call.getBool("active") ?? false
        let speaker = call.getBool("speaker") ?? false
        DispatchQueue.main.async {
            UIApplication.shared.isIdleTimerDisabled = active
            let session = AVAudioSession.sharedInstance()
            do {
                if active {
                    var options: AVAudioSession.CategoryOptions = [.allowBluetooth]
                    if speaker {
                        options.insert(.defaultToSpeaker)
                    }
                    try session.setCategory(.playAndRecord, mode: .voiceChat, options: options)
                    try session.setActive(true, options: [])
                    try session.overrideOutputAudioPort(speaker ? .speaker : .none)
                } else {
                    try session.overrideOutputAudioPort(.none)
                    try session.setActive(false, options: [.notifyOthersOnDeactivation])
                }
                call.resolve(["ok": true, "active": active, "speaker": speaker])
            } catch {
                call.resolve(["ok": false, "error": error.localizedDescription])
            }
        }
    }

    @objc func scanQrCode(_ call: CAPPluginCall) {
        DispatchQueue.main.async { [weak self] in
            guard let self = self, let rootVC = self.bridge?.viewController else {
                call.reject("视图控制器不可用")
                return
            }
            let presenter = Self.topMostViewController(from: rootVC)
            let scanner = SuperLinkQRScannerViewController { scannedText in
                if let text = scannedText, !text.isEmpty {
                    call.resolve(["text": text, "cancelled": false])
                } else {
                    call.resolve(["text": "", "cancelled": true])
                }
            }
            scanner.modalPresentationStyle = .fullScreen
            presenter.present(scanner, animated: true)
        }
    }

    @objc func notifyIncomingMessage(_ call: CAPPluginCall) {
        let title = call.getString("title") ?? "SuperLink 新消息"
        let body = call.getString("body") ?? ""
        let playSound = call.getBool("playSound") ?? true
        let showBanner = call.getBool("showBanner") ?? true

        DispatchQueue.main.async {
            if playSound {
                // Standard crisp iOS incoming message chime (SMS Received tone 1007)
                AudioServicesPlaySystemSound(1007)
            }
            if showBanner && UIApplication.shared.applicationState != .active {
                let center = UNUserNotificationCenter.current()
                center.requestAuthorization(options: [.alert, .sound, .badge]) { granted, _ in
                    guard granted else { return }
                    let content = UNMutableNotificationContent()
                    content.title = title
                    content.body = body
                    if playSound {
                        content.sound = .default
                    }
                    let req = UNNotificationRequest(
                        identifier: "sl_msg_\(UUID().uuidString)",
                        content: content,
                        trigger: nil
                    )
                    center.add(req, withCompletionHandler: nil)
                }
            }
            call.resolve(["ok": true])
        }
    }

    // MARK: - Native System Clipboard, URL Opener, File Picker & File Viewer

    @objc func setClipboardAutoSync(_ call: CAPPluginCall) {
        let enabled = call.getBool("enabled") ?? true
        stateLock.lock()
        clipboardAutoSync = enabled
        stateLock.unlock()
        call.resolve(["enabled": enabled])
    }

    @objc func getSystemClipboard(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            call.resolve(["text": UIPasteboard.general.string ?? ""])
        }
    }

    @objc func setSystemClipboard(_ call: CAPPluginCall) {
        let text = call.getString("text") ?? ""
        DispatchQueue.main.async { [weak self] in
            self?.writeSystemClipboardInternal(text)
            call.resolve(["ok": true])
        }
    }

    @objc func openUrl(_ call: CAPPluginCall) {
        let raw = (call.getString("url") ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        guard (raw.hasPrefix("http://") || raw.hasPrefix("https://")), let url = URL(string: raw) else {
            call.reject("仅支持打开 http/https 链接")
            return
        }
        DispatchQueue.main.async {
            UIApplication.shared.open(url, options: [:]) { ok in
                if ok {
                    call.resolve(["ok": true])
                } else {
                    call.reject("无法在浏览器中打开该链接")
                }
            }
        }
    }

    @objc func pickFiles(_ call: CAPPluginCall) {
        DispatchQueue.main.async { [weak self] in
            guard let self = self, let rootVC = self.bridge?.viewController else {
                call.reject("视图控制器不可用")
                return
            }
            let presenter = Self.topMostViewController(from: rootVC)
            self.pendingPickCall = call
            let mime = (call.getString("mimeType") ?? "*/*").lowercased()
            let types: [UTType]
            if mime.hasPrefix("image/") {
                types = [.image]
            } else if mime.hasPrefix("video/") {
                types = [.movie, .video]
            } else {
                types = [.item, .data, .content]
            }
            // asCopy: true avoids iOS security-scoped / document-provider crashes and guarantees
            // readable local files for QUIC zero-copy FD transfer.
            let picker = UIDocumentPickerViewController(forOpeningContentTypes: types, asCopy: true)
            picker.allowsMultipleSelection = true
            picker.delegate = self
            if let popover = picker.popoverPresentationController {
                popover.sourceView = presenter.view
                popover.sourceRect = CGRect(
                    x: presenter.view.bounds.midX,
                    y: presenter.view.bounds.midY,
                    width: 1,
                    height: 1
                )
                popover.permittedArrowDirections = []
            }
            presenter.present(picker, animated: true)
        }
    }

    private static func topMostViewController(from root: UIViewController) -> UIViewController {
        var current = root
        while let presented = current.presentedViewController, !presented.isBeingDismissed {
            current = presented
        }
        return current
    }

    @objc func openLocalFile(_ call: CAPPluginCall) {
        let filePath = (call.getString("filePath") ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        guard !filePath.isEmpty, FileManager.default.fileExists(atPath: filePath) else {
            call.reject("文件不存在")
            return
        }
        DispatchQueue.main.async { [weak self] in
            guard let self = self, let presenter = self.bridge?.viewController else {
                call.reject("视图控制器不可用")
                return
            }
            let url = URL(fileURLWithPath: filePath)
            let docCtrl = UIDocumentInteractionController(url: url)
            docCtrl.delegate = self
            self.documentInteractionController = docCtrl
            if docCtrl.presentPreview(animated: true) {
                call.resolve(["ok": true])
            } else if docCtrl.presentOptionsMenu(from: presenter.view.bounds, in: presenter.view, animated: true) {
                call.resolve(["ok": true])
            } else {
                call.reject("无法打开该文件")
            }
        }
    }

    private func setupClipboardObservers() {
        pasteboardObserver = NotificationCenter.default.addObserver(
            forName: UIPasteboard.changedNotification,
            object: nil,
            queue: .main
        ) { [weak self] _ in
            self?.checkSystemClipboardChange()
        }
        becomeActiveObserver = NotificationCenter.default.addObserver(
            forName: UIApplication.didBecomeActiveNotification,
            object: nil,
            queue: .main
        ) { [weak self] _ in
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.35) {
                self?.checkSystemClipboardChange()
            }
        }
    }

    private func teardownClipboardObservers() {
        if let o = pasteboardObserver { NotificationCenter.default.removeObserver(o) }
        if let o = becomeActiveObserver { NotificationCenter.default.removeObserver(o) }
    }

    fileprivate func writeSystemClipboardInternal(_ text: String) {
        stateLock.lock()
        lastClipboardText = text
        clipboardSuppressUntil = Date().addingTimeInterval(1.8)
        stateLock.unlock()
        UIPasteboard.general.string = text
    }

    fileprivate func isClipboardAutoSyncEnabled() -> Bool {
        stateLock.lock()
        defer { stateLock.unlock() }
        return clipboardAutoSync
    }

    private func checkSystemClipboardChange() {
        Self.globalSuppressLock.lock()
        let globallySuppressed = Date() < Self.globalClipboardSuppressUntil
        Self.globalSuppressLock.unlock()

        stateLock.lock()
        let enabled = clipboardAutoSync
        let suppressed = globallySuppressed || Date() < clipboardSuppressUntil
        let prev = lastClipboardText
        stateLock.unlock()
        guard enabled, !suppressed else { return }

        // Never treat our own Share Extension handoff packet as a clipboard text sync
        if UIPasteboard.general.data(forPasteboardType: ShareReceivePlugin.pasteboardManifestType) != nil {
            return
        }

        guard UIPasteboard.general.hasStrings,
              let text = UIPasteboard.general.string?.trimmingCharacters(in: .whitespacesAndNewlines),
              !text.isEmpty,
              text != prev.trimmingCharacters(in: .whitespacesAndNewlines) else {
            return
        }

        stateLock.lock()
        lastClipboardText = text
        stateLock.unlock()
        notifyListeners("systemClipboardChanged", data: ["text": text])
    }

    // MARK: - Helpers

    fileprivate static func parseJSONObject(_ json: String?) -> [String: Any]? {
        guard let str = json, let data = str.data(using: .utf8) else { return nil }
        return (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
    }

    fileprivate static func detectLocalWiFiIPv4() -> String {
        var address = "0.0.0.0"
        var ifaddr: UnsafeMutablePointer<ifaddrs>?
        guard getifaddrs(&ifaddr) == 0, let firstAddr = ifaddr else { return address }
        defer { freeifaddrs(ifaddr) }

        for ptr in sequence(first: firstAddr, next: { $0.pointee.ifa_next }) {
            let flags = Int32(ptr.pointee.ifa_flags)
            guard (flags & IFF_UP) != 0, (flags & IFF_LOOPBACK) == 0 else { continue }
            guard let addr = ptr.pointee.ifa_addr, addr.pointee.sa_family == UInt8(AF_INET) else { continue }
            let name = String(cString: ptr.pointee.ifa_name)
            var hostname = [CChar](repeating: 0, count: Int(NI_MAXHOST))
            if getnameinfo(addr, socklen_t(addr.pointee.sa_len), &hostname, socklen_t(hostname.count), nil, 0, NI_NUMERICHOST) == 0 {
                let ip = String(cString: hostname)
                if name == "en0" {
                    return ip
                }
                if address == "0.0.0.0" {
                    address = ip
                }
            }
        }
        return address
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

// MARK: - Bonjour Delegates (NetServiceBrowserDelegate & NetServiceDelegate)

extension SharelibPlugin: NetServiceBrowserDelegate, NetServiceDelegate {
    public func netServiceBrowser(_ browser: NetServiceBrowser, didFind service: NetService, moreComing: Bool) {
        resolvingServices.insert(service)
        service.delegate = self
        service.resolve(withTimeout: 5.0)
    }

    public func netServiceBrowser(_ browser: NetServiceBrowser, didRemove service: NetService, moreComing: Bool) {
        resolvingServices.remove(service)
        let id = serviceNameToDeviceId.removeValue(forKey: service.name) ?? service.name
        if discoveredDevices.removeValue(forKey: id) != nil {
            notifyListeners("mdnsDeviceLost", data: ["id": id])
        }
    }

    public func netServiceDidResolveAddress(_ sender: NetService) {
        let txtRaw = sender.txtRecordData().map { NetService.dictionary(fromTXTRecord: $0) } ?? [:]
        func txtStr(_ key: String) -> String {
            guard let d = txtRaw[key], let s = String(data: d, encoding: .utf8) else { return "" }
            return s.trimmingCharacters(in: .whitespacesAndNewlines)
        }

        let deviceId = txtStr("id").isEmpty ? sender.name : txtStr("id")
        if !currentConfig.includeSelf && deviceId == currentConfig.deviceId {
            return
        }
        guard let ip = Self.extractIPv4(from: sender.addresses) else { return }

        let payload: [String: Any] = [
            "id": deviceId,
            "instance": sender.name,
            "name": txtStr("name").isEmpty ? sender.name : txtStr("name"),
            "host": sender.hostName ?? "",
            "ip": ip,
            "port": sender.port > 0 ? sender.port : 4433,
            "platform": txtStr("platform").isEmpty ? "linux" : txtStr("platform"),
            "deviceType": txtStr("deviceType").isEmpty ? "desktop" : txtStr("deviceType"),
            "fingerprint": txtStr("fingerprint"),
            "protocol": txtStr("protocol").isEmpty ? "QUIC" : txtStr("protocol"),
            "version": txtStr("ver"),
            "serviceType": currentConfig.serviceType,
            "lastSeenMs": Int64(Date().timeIntervalSince1970 * 1000),
            "ttl": 30
        ]

        serviceNameToDeviceId[sender.name] = deviceId
        discoveredDevices[deviceId] = payload
        notifyListeners("mdnsDeviceFound", data: payload)
    }
}

// MARK: - UIDocumentPickerDelegate & UIDocumentInteractionControllerDelegate

extension SharelibPlugin: UIDocumentPickerDelegate, UIDocumentInteractionControllerDelegate {
    public func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) {
        guard let call = pendingPickCall else { return }
        pendingPickCall = nil

        let pickedDir = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first?
            .appendingPathComponent("SuperLinkPicked/\(UUID().uuidString)", isDirectory: true)
        if let pickedDir = pickedDir {
            try? FileManager.default.createDirectory(at: pickedDir, withIntermediateDirectories: true)
        }

        var list: [[String: Any]] = []
        for url in urls {
            let accessed = url.startAccessingSecurityScopedResource()
            defer {
                if accessed { url.stopAccessingSecurityScopedResource() }
            }

            var finalURL = url
            if let pickedDir = pickedDir {
                let dest = pickedDir.appendingPathComponent(url.lastPathComponent.isEmpty ? UUID().uuidString : url.lastPathComponent)
                if FileManager.default.fileExists(atPath: dest.path) {
                    try? FileManager.default.removeItem(at: dest)
                }
                if (try? FileManager.default.copyItem(at: url, to: dest)) != nil {
                    finalURL = dest
                }
            }

            var size: Int64 = 0
            if let attrs = try? FileManager.default.attributesOfItem(atPath: finalURL.path),
               let sz = attrs[.size] as? NSNumber {
                size = sz.int64Value
            }
            let mime = UTType(filenameExtension: finalURL.pathExtension)?.preferredMIMEType ?? "application/octet-stream"
            list.append([
                "uri": finalURL.absoluteString,
                "name": finalURL.lastPathComponent,
                "size": size,
                "mimeType": mime
            ])
        }
        call.resolve(["files": list])
    }

    public func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) {
        guard let call = pendingPickCall else { return }
        pendingPickCall = nil
        call.resolve(["files": []])
    }

    public func documentInteractionControllerViewControllerForPreview(_ controller: UIDocumentInteractionController) -> UIViewController {
        return bridge?.viewController ?? UIViewController()
    }
}

// MARK: - Gomobile Callback Bridges

private final class ClientListenerBridge: NSObject, SharelibEventListenerProtocol {
    weak var plugin: SharelibPlugin?
    init(plugin: SharelibPlugin) { self.plugin = plugin }

    func onMessage(_ msg: String?) {
        plugin?.notifyListeners("message", data: ["message": msg ?? ""])
    }

    func onError(_ code: Int, message: String?) {
        plugin?.notifyListeners("error", data: ["code": code, "error": message ?? ""])
    }
}

private final class QUICListenerBridge: NSObject, SharelibQUICListenerProtocol {
    weak var plugin: SharelibPlugin?
    init(plugin: SharelibPlugin) { self.plugin = plugin }

    func onPeerConnected(_ remoteAddr: String?) {
        plugin?.notifyListeners("quicPeerConnected", data: ["remoteAddr": remoteAddr ?? ""])
    }

    func onMessage(_ remoteAddr: String?, message: String?) {
        plugin?.notifyListeners("quicMessage", data: [
            "remoteAddr": remoteAddr ?? "",
            "message": message ?? ""
        ])
    }

    func onClipboardReceived(_ clipboardJSON: String?) {
        guard var ev = SharelibPlugin.parseJSONObject(clipboardJSON) else { return }
        let content = (ev["content"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let openUrl = (ev["openUrl"] as? Bool) ?? false
        let autoCopy = (ev["autoCopy"] as? Bool) ?? false

        DispatchQueue.main.async { [weak self] in
            guard let self = self, let plugin = self.plugin else { return }
            var opened = false
            var copied = false

            if openUrl && (content.hasPrefix("http://") || content.hasPrefix("https://")),
               let url = URL(string: content) {
                UIApplication.shared.open(url, options: [:], completionHandler: nil)
                opened = true
            }
            if (autoCopy || plugin.isClipboardAutoSyncEnabled()) && !content.isEmpty {
                plugin.writeSystemClipboardInternal(content)
                copied = true
            }

            ev["openedInBrowser"] = opened
            ev["copiedToSystem"] = copied
            plugin.notifyListeners("quicClipboardReceived", data: ev)
        }
    }

    func onFileReceived(_ fileJSON: String?) {
        guard let ev = SharelibPlugin.parseJSONObject(fileJSON) else { return }
        plugin?.notifyListeners("quicFileReceived", data: ev)
    }

    func onTransferProgress(_ progressJSON: String?) {
        guard let ev = SharelibPlugin.parseJSONObject(progressJSON) else { return }
        plugin?.notifyListeners("quicTransferProgress", data: ev)
    }

    func onChatReceived(_ chatJSON: String?) {
        guard let ev = SharelibPlugin.parseJSONObject(chatJSON) else { return }
        plugin?.notifyListeners("quicChatReceived", data: ev)
    }

    func onError(_ code: Int, message: String?) {
        plugin?.notifyListeners("quicError", data: ["code": code, "error": message ?? ""])
    }
}

private final class SpeedListenerBridge: NSObject, SharelibQUICSpeedListenerProtocol {
    weak var plugin: SharelibPlugin?
    init(plugin: SharelibPlugin) { self.plugin = plugin }

    func onProgress(_ progressJSON: String?) {
        guard let ev = SharelibPlugin.parseJSONObject(progressJSON) else { return }
        plugin?.notifyListeners("quicSpeedProgress", data: ev)
    }
}

// MARK: - Native Full-Screen QR Code Scanner (AVFoundation + Vision + PHPicker)

private final class SuperLinkQRScannerViewController: UIViewController, AVCaptureMetadataOutputObjectsDelegate, PHPickerViewControllerDelegate {
    private let onFinish: (String?) -> Void
    private var didFinish = false

    private let session = AVCaptureSession()
    private let sessionQueue = DispatchQueue(label: "com.superlink.qr.session")
    private var previewLayer: AVCaptureVideoPreviewLayer?
    private var torchEnabled = false

    private let overlayLayer = CAShapeLayer()
    private let borderLayer = CAShapeLayer()
    private let scanLine = UIView()
    private let statusLabel = UILabel()
    private let torchButton = UIButton(type: .system)

    init(onFinish: @escaping (String?) -> Void) {
        self.onFinish = onFinish
        super.init(nibName: nil, bundle: nil)
    }

    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    override var preferredStatusBarStyle: UIStatusBarStyle { .lightContent }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .black
        setupOverlayUI()
        checkCameraPermissionAndStart()
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        previewLayer?.frame = view.bounds
        updateCutoutFrame()
    }

    override func viewWillDisappear(_ animated: Bool) {
        super.viewWillDisappear(animated)
        stopSession()
    }

    private func setupOverlayUI() {
        overlayLayer.fillRule = .evenOdd
        overlayLayer.fillColor = UIColor.black.withAlphaComponent(0.56).cgColor
        view.layer.addSublayer(overlayLayer)

        borderLayer.strokeColor = UIColor(red: 0.0, green: 0.48, blue: 1.0, alpha: 1.0).cgColor
        borderLayer.fillColor = UIColor.clear.cgColor
        borderLayer.lineWidth = 3.0
        borderLayer.lineCap = .round
        view.layer.addSublayer(borderLayer)

        scanLine.backgroundColor = UIColor(red: 0.2, green: 0.65, blue: 1.0, alpha: 0.9)
        scanLine.layer.cornerRadius = 1.5
        scanLine.layer.shadowColor = UIColor(red: 0.0, green: 0.55, blue: 1.0, alpha: 1.0).cgColor
        scanLine.layer.shadowOpacity = 0.9
        scanLine.layer.shadowRadius = 6
        scanLine.layer.shadowOffset = .zero
        view.addSubview(scanLine)

        let closeBtn = makePillButton(title: "关闭", systemImage: "xmark")
        closeBtn.addTarget(self, action: #selector(handleClose), for: .touchUpInside)

        torchButton.setImage(UIImage(systemName: "bolt.slash.fill"), for: .normal)
        torchButton.setTitle(" 手电筒", for: .normal)
        stylePillButton(torchButton)
        torchButton.addTarget(self, action: #selector(handleToggleTorch), for: .touchUpInside)

        let albumBtn = makePillButton(title: "相册", systemImage: "photo.on.rectangle")
        albumBtn.addTarget(self, action: #selector(handleOpenAlbum), for: .touchUpInside)

        let topBar = UIStackView(arrangedSubviews: [closeBtn, UIView(), torchButton, albumBtn])
        topBar.axis = .horizontal
        topBar.alignment = .center
        topBar.spacing = 10
        topBar.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(topBar)

        statusLabel.text = "将 SuperLink P2P 二维码放入框内，自动扫码直连"
        statusLabel.textColor = UIColor.white.withAlphaComponent(0.92)
        statusLabel.font = UIFont.systemFont(ofSize: 13.5, weight: .medium)
        statusLabel.textAlignment = .center
        statusLabel.numberOfLines = 2
        statusLabel.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(statusLabel)

        NSLayoutConstraint.activate([
            topBar.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor, constant: 12),
            topBar.leadingAnchor.constraint(equalTo: view.leadingAnchor, constant: 16),
            topBar.trailingAnchor.constraint(equalTo: view.trailingAnchor, constant: -16),

            statusLabel.leadingAnchor.constraint(equalTo: view.leadingAnchor, constant: 24),
            statusLabel.trailingAnchor.constraint(equalTo: view.trailingAnchor, constant: -24),
            statusLabel.bottomAnchor.constraint(equalTo: view.safeAreaLayoutGuide.bottomAnchor, constant: -44)
        ])
    }

    private func makePillButton(title: String, systemImage: String) -> UIButton {
        let btn = UIButton(type: .system)
        btn.setImage(UIImage(systemName: systemImage), for: .normal)
        btn.setTitle(" \(title)", for: .normal)
        stylePillButton(btn)
        return btn
    }

    private func stylePillButton(_ btn: UIButton) {
        btn.tintColor = .white
        btn.setTitleColor(.white, for: .normal)
        btn.titleLabel?.font = UIFont.systemFont(ofSize: 13, weight: .semibold)
        btn.backgroundColor = UIColor.black.withAlphaComponent(0.48)
        btn.layer.cornerRadius = 18
        btn.contentEdgeInsets = UIEdgeInsets(top: 8, left: 13, bottom: 8, right: 13)
    }

    private func scanBoxRect() -> CGRect {
        let side = min(view.bounds.width - 76, 270)
        return CGRect(
            x: (view.bounds.width - side) / 2,
            y: (view.bounds.height - side) / 2 - 20,
            width: side,
            height: side
        )
    }

    private func updateCutoutFrame() {
        let box = scanBoxRect()
        let full = UIBezierPath(rect: view.bounds)
        let hole = UIBezierPath(roundedRect: box, cornerRadius: 20)
        full.append(hole)
        overlayLayer.path = full.cgPath

        // Draw 4 crisp corner brackets
        let corner: CGFloat = 26
        let corners = UIBezierPath()
        // Top-left
        corners.move(to: CGPoint(x: box.minX, y: box.minY + corner))
        corners.addLine(to: CGPoint(x: box.minX, y: box.minY + 12))
        corners.addQuadCurve(to: CGPoint(x: box.minX + 12, y: box.minY), controlPoint: CGPoint(x: box.minX, y: box.minY))
        corners.addLine(to: CGPoint(x: box.minX + corner, y: box.minY))
        // Top-right
        corners.move(to: CGPoint(x: box.maxX - corner, y: box.minY))
        corners.addLine(to: CGPoint(x: box.maxX - 12, y: box.minY))
        corners.addQuadCurve(to: CGPoint(x: box.maxX, y: box.minY + 12), controlPoint: CGPoint(x: box.maxX, y: box.minY))
        corners.addLine(to: CGPoint(x: box.maxX, y: box.minY + corner))
        // Bottom-right
        corners.move(to: CGPoint(x: box.maxX, y: box.maxY - corner))
        corners.addLine(to: CGPoint(x: box.maxX, y: box.maxY - 12))
        corners.addQuadCurve(to: CGPoint(x: box.maxX - 12, y: box.maxY), controlPoint: CGPoint(x: box.maxX, y: box.maxY))
        corners.addLine(to: CGPoint(x: box.maxX - corner, y: box.maxY))
        // Bottom-left
        corners.move(to: CGPoint(x: box.minX + corner, y: box.maxY))
        corners.addLine(to: CGPoint(x: box.minX + 12, y: box.maxY))
        corners.addQuadCurve(to: CGPoint(x: box.minX, y: box.maxY - 12), controlPoint: CGPoint(x: box.minX, y: box.maxY))
        corners.addLine(to: CGPoint(x: box.minX, y: box.maxY - corner))
        borderLayer.path = corners.cgPath

        scanLine.layer.removeAllAnimations()
        scanLine.frame = CGRect(x: box.minX + 16, y: box.minY + 14, width: box.width - 32, height: 3)
        UIView.animate(
            withDuration: 2.0,
            delay: 0,
            options: [.repeat, .autoreverse, .curveEaseInOut],
            animations: {
                self.scanLine.frame.origin.y = box.maxY - 17
            }
        )
    }

    private func checkCameraPermissionAndStart() {
        switch AVCaptureDevice.authorizationStatus(for: .video) {
        case .authorized:
            startCameraSession()
        case .notDetermined:
            AVCaptureDevice.requestAccess(for: .video) { [weak self] granted in
                DispatchQueue.main.async {
                    if granted {
                        self?.startCameraSession()
                    } else {
                        self?.statusLabel.text = "未授予相机权限，可点击右上角「相册」选择二维码图片"
                    }
                }
            }
        default:
            statusLabel.text = "请在系统设置中允许 SuperLink 使用相机，或点击右上角「相册」识别"
        }
    }

    private func startCameraSession() {
        sessionQueue.async { [weak self] in
            guard let self = self else { return }
            guard let device = AVCaptureDevice.default(for: .video),
                  let input = try? AVCaptureDeviceInput(device: device) else {
                DispatchQueue.main.async {
                    self.statusLabel.text = "当前设备相机不可用，请点击右上角「相册」选择二维码图片"
                }
                return
            }

            self.session.beginConfiguration()
            if self.session.canSetSessionPreset(.high) {
                self.session.sessionPreset = .high
            }
            if self.session.canAddInput(input) {
                self.session.addInput(input)
            }
            let output = AVCaptureMetadataOutput()
            if self.session.canAddOutput(output) {
                self.session.addOutput(output)
                output.setMetadataObjectsDelegate(self, queue: DispatchQueue.main)
                if output.availableMetadataObjectTypes.contains(.qr) {
                    output.metadataObjectTypes = [.qr]
                }
            }
            self.session.commitConfiguration()

            if device.isFocusModeSupported(.continuousAutoFocus) {
                try? device.lockForConfiguration()
                device.focusMode = .continuousAutoFocus
                device.unlockForConfiguration()
            }

            DispatchQueue.main.async {
                let layer = AVCaptureVideoPreviewLayer(session: self.session)
                layer.videoGravity = .resizeAspectFill
                layer.frame = self.view.bounds
                self.view.layer.insertSublayer(layer, at: 0)
                self.previewLayer = layer
            }

            self.session.startRunning()
        }
    }

    private func stopSession() {
        sessionQueue.async { [weak self] in
            guard let self = self else { return }
            if self.session.isRunning {
                self.session.stopRunning()
            }
        }
    }

    private func finish(with text: String?) {
        guard !didFinish else { return }
        didFinish = true
        stopSession()
        if text != nil {
            let gen = UINotificationFeedbackGenerator()
            gen.notificationOccurred(.success)
        }
        dismiss(animated: true) { [onFinish] in
            onFinish(text)
        }
    }

    @objc private func handleClose() {
        finish(with: nil)
    }

    @objc private func handleToggleTorch() {
        guard let device = AVCaptureDevice.default(for: .video), device.hasTorch else { return }
        do {
            try device.lockForConfiguration()
            torchEnabled.toggle()
            device.torchMode = torchEnabled ? .on : .off
            device.unlockForConfiguration()
            torchButton.setImage(
                UIImage(systemName: torchEnabled ? "bolt.fill" : "bolt.slash.fill"),
                for: .normal
            )
        } catch {
            // ignore torch error
        }
    }

    @objc private func handleOpenAlbum() {
        var config = PHPickerConfiguration(photoLibrary: .shared())
        config.selectionLimit = 1
        config.filter = .images
        let picker = PHPickerViewController(configuration: config)
        picker.delegate = self
        present(picker, animated: true)
    }

    func metadataOutput(
        _ output: AVCaptureMetadataOutput,
        didOutput metadataObjects: [AVMetadataObject],
        from connection: AVCaptureConnection
    ) {
        for obj in metadataObjects {
            if let readable = obj as? AVMetadataMachineReadableCodeObject,
               readable.type == .qr,
               let value = readable.stringValue?.trimmingCharacters(in: .whitespacesAndNewlines),
               !value.isEmpty {
                finish(with: value)
                return
            }
        }
    }

    func picker(_ picker: PHPickerViewController, didFinishPicking results: [PHPickerResult]) {
        picker.dismiss(animated: true)
        guard let item = results.first?.itemProvider, item.canLoadObject(ofClass: UIImage.self) else {
            return
        }
        statusLabel.text = "正在识别相册二维码…"
        item.loadObject(ofClass: UIImage.self) { [weak self] object, _ in
            guard let self = self, let image = object as? UIImage else {
                DispatchQueue.main.async {
                    self?.statusLabel.text = "图片读取失败，请重试"
                }
                return
            }
            let decoded = Self.decodeQRCode(from: image)
            DispatchQueue.main.async {
                if let text = decoded, !text.isEmpty {
                    self.finish(with: text)
                } else {
                    self.statusLabel.text = "未在图片中识别到二维码，请换一张更清晰的图片"
                }
            }
        }
    }

    private static func decodeQRCode(from image: UIImage) -> String? {
        if let cgImage = image.cgImage {
            let request = VNDetectBarcodesRequest()
            request.symbologies = [.qr]
            let handler = VNImageRequestHandler(cgImage: cgImage, options: [:])
            if (try? handler.perform([request])) != nil,
               let results = request.results {
                for obs in results {
                    if let payload = obs.payloadStringValue?.trimmingCharacters(in: .whitespacesAndNewlines),
                       !payload.isEmpty {
                        return payload
                    }
                }
            }
        }
        // Fallback to CoreImage CIDetector
        if let ciImage = CIImage(image: image),
           let detector = CIDetector(
               ofType: CIDetectorTypeQRCode,
               context: nil,
               options: [CIDetectorAccuracy: CIDetectorAccuracyHigh]
           ),
           let features = detector.features(in: ciImage) as? [CIQRCodeFeature] {
            for f in features {
                if let msg = f.messageString?.trimmingCharacters(in: .whitespacesAndNewlines), !msg.isEmpty {
                    return msg
                }
            }
        }
        return nil
    }
}
