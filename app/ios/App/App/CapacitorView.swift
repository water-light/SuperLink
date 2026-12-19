import UIKit
import WebKit
import Capacitor
import Sharelib

public final class SuperLinkBridgeViewController: CAPBridgeViewController {
    private var didScheduleBootCheck = false
    private weak var diagContainer: UIView?

    public static var adaptiveBackgroundColor: UIColor {
        UIColor { trait in
            trait.userInterfaceStyle == .dark
                ? UIColor(red: 11.0 / 255.0, green: 13.0 / 255.0, blue: 18.0 / 255.0, alpha: 1.0)
                : UIColor(red: 244.0 / 255.0, green: 246.0 / 255.0, blue: 251.0 / 255.0, alpha: 1.0)
        }
    }

    override public func capacitorDidLoad() {
        bridge?.registerPluginInstance(SharelibPlugin())
        let bg = Self.adaptiveBackgroundColor
        view.backgroundColor = bg
        webView?.backgroundColor = bg
        webView?.scrollView.backgroundColor = bg
        if #available(iOS 16.4, *) {
            webView?.isInspectable = true
        }
    }

    override public func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        guard !didScheduleBootCheck else { return }
        didScheduleBootCheck = true

        DispatchQueue.main.asyncAfter(deadline: .now() + 3.5) { [weak self] in
            self?.runBootHealthCheck()
        }
    }

    private func runBootHealthCheck() {
        guard let wv = webView else {
            showNativeDiagnostic(reason: "webView 为 nil", jsProbe: "N/A")
            return
        }

        // Capacitor sets webView.isOpaque = false during initial load; if provisional navigation failed
        // it never gets restored, leaving a transparent hole over the window.
        if !wv.isOpaque && !wv.isLoading {
            wv.isOpaque = true
        }

        let script = """
        (function() {
          try {
            var a = document.getElementById('app');
            return JSON.stringify({
              rs: document.readyState,
              href: String(location.href),
              kids: a ? a.childElementCount : -1,
              txt: a ? (a.innerText || '').trim().length : 0,
              title: document.title || ''
            });
          } catch (e) {
            return 'JS_ERR:' + String(e);
          }
        })()
        """

        wv.evaluateJavaScript(script) { [weak self] result, error in
            guard let self = self else { return }
            if let error = error {
                self.showNativeDiagnostic(reason: "WKWebView JS 探针失败", jsProbe: error.localizedDescription)
                return
            }

            let raw = (result as? String) ?? String(describing: result)
            if let data = raw.data(using: .utf8),
               let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
               let kids = obj["kids"] as? Int,
               let txt = obj["txt"] as? Int,
               kids > 0 && txt > 0 {
                // Vue app mounted and rendered visible text; everything is healthy.
                return
            }

            self.showNativeDiagnostic(reason: "前端界面 3.5s 内未渲染完成", jsProbe: raw)
        }
    }

    private func showNativeDiagnostic(reason: String, jsProbe: String) {
        guard diagContainer == nil else { return }
        webView?.isOpaque = true

        let publicURL = Bundle.main.url(forResource: "public", withExtension: nil)
        let indexURL = publicURL?.appendingPathComponent("index.html")
        let indexExists = indexURL.map { FileManager.default.fileExists(atPath: $0.path) } ?? false
        var indexSize = -1
        if let path = indexURL?.path,
           let attrs = try? FileManager.default.attributesOfItem(atPath: path),
           let size = attrs[.size] as? Int {
            indexSize = size
        }

        let cfgURL = Bundle.main.url(forResource: "capacitor.config", withExtension: "json")
        let cfgText = cfgURL.flatMap { try? String(contentsOf: $0, encoding: .utf8) } ?? "(missing)"

        let wv = webView
        let report = """
        [SuperLink iOS 原生启动诊断]
        原因: \(reason)
        iOS: \(UIDevice.current.systemVersion) (\(UIDevice.current.model))
        View Bounds: \(NSCoder.string(for: view.bounds))
        WebView Frame: \(wv.map { NSCoder.string(for: $0.frame) } ?? "nil")
        WebView URL: \(wv?.url?.absoluteString ?? "nil")
        isLoading: \(wv?.isLoading ?? false) | progress: \(wv?.estimatedProgress ?? -1) | isOpaque: \(wv?.isOpaque ?? false)
        serverURL: \(bridge?.config.serverURL.absoluteString ?? "nil")
        localURL: \(bridge?.config.localURL.absoluteString ?? "nil")
        appLocation: \(bridge?.config.appLocation.path ?? "nil")
        public/index.html: exists=\(indexExists), bytes=\(indexSize)
        JS Probe: \(jsProbe)

        --- capacitor.config.json ---
        \(cfgText)
        """

        let container = UIView(frame: view.bounds)
        container.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        container.backgroundColor = UIColor(red: 244.0 / 255.0, green: 246.0 / 255.0, blue: 251.0 / 255.0, alpha: 1.0)

        let textView = UITextView()
        textView.translatesAutoresizingMaskIntoConstraints = false
        textView.isEditable = false
        textView.backgroundColor = .white
        textView.textColor = UIColor(red: 15.0 / 255.0, green: 23.0 / 255.0, blue: 42.0 / 255.0, alpha: 1.0)
        textView.font = UIFont.monospacedSystemFont(ofSize: 12, weight: .regular)
        textView.layer.cornerRadius = 12
        textView.layer.borderWidth = 1
        textView.layer.borderColor = UIColor.systemGray4.cgColor
        textView.text = report

        let reloadBtn = UIButton(type: .system)
        reloadBtn.translatesAutoresizingMaskIntoConstraints = false
        reloadBtn.setTitle("重新加载 WebView", for: .normal)
        reloadBtn.titleLabel?.font = UIFont.boldSystemFont(ofSize: 15)
        reloadBtn.backgroundColor = UIColor.systemBlue
        reloadBtn.setTitleColor(.white, for: .normal)
        reloadBtn.layer.cornerRadius = 10
        reloadBtn.addTarget(self, action: #selector(handleDiagReload), for: .touchUpInside)

        let closeBtn = UIButton(type: .system)
        closeBtn.translatesAutoresizingMaskIntoConstraints = false
        closeBtn.setTitle("关闭诊断", for: .normal)
        closeBtn.titleLabel?.font = UIFont.systemFont(ofSize: 15, weight: .medium)
        closeBtn.backgroundColor = UIColor.systemGray5
        closeBtn.setTitleColor(.label, for: .normal)
        closeBtn.layer.cornerRadius = 10
        closeBtn.addTarget(self, action: #selector(handleDiagClose), for: .touchUpInside)

        let btnStack = UIStackView(arrangedSubviews: [reloadBtn, closeBtn])
        btnStack.translatesAutoresizingMaskIntoConstraints = false
        btnStack.axis = .horizontal
        btnStack.spacing = 12
        btnStack.distribution = .fillEqually

        container.addSubview(textView)
        container.addSubview(btnStack)
        view.addSubview(container)
        diagContainer = container

        let guide = container.safeAreaLayoutGuide
        NSLayoutConstraint.activate([
            textView.topAnchor.constraint(equalTo: guide.topAnchor, constant: 16),
            textView.leadingAnchor.constraint(equalTo: guide.leadingAnchor, constant: 16),
            textView.trailingAnchor.constraint(equalTo: guide.trailingAnchor, constant: -16),
            textView.bottomAnchor.constraint(equalTo: btnStack.topAnchor, constant: -14),

            btnStack.leadingAnchor.constraint(equalTo: guide.leadingAnchor, constant: 16),
            btnStack.trailingAnchor.constraint(equalTo: guide.trailingAnchor, constant: -16),
            btnStack.bottomAnchor.constraint(equalTo: guide.bottomAnchor, constant: -16),
            btnStack.heightAnchor.constraint(equalToConstant: 46)
        ])

        DispatchQueue.global(qos: .userInitiated).async { [weak textView] in
            let ver = SharelibVersion()
            DispatchQueue.main.async {
                textView?.text += "\nSharelibVersion(): \(ver)\n"
            }
        }
    }

    @objc private func handleDiagReload() {
        diagContainer?.removeFromSuperview()
        diagContainer = nil
        didScheduleBootCheck = false
        loadWebView()
        DispatchQueue.main.asyncAfter(deadline: .now() + 3.5) { [weak self] in
            self?.runBootHealthCheck()
        }
    }

    @objc private func handleDiagClose() {
        diagContainer?.removeFromSuperview()
        diagContainer = nil
    }
}
