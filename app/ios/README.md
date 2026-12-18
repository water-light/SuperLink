# SuperLink iOS 无 Mac 构建与真机测试指南

## 架构说明
- **局域网设备发现（mDNS）**：使用 Apple 原生 Bonjour（`NetService` / `NetServiceBrowser`）广播与发现 `_superlink._udp.`，与 Android / Desktop 端的 `share_lib` mDNS 协议 100% 互通，**个人免费 Apple ID 侧载即可使用，无需申请 `com.apple.developer.networking.multicast` 权限**。
- **高速 QUIC 通信 / 测速 / 剪贴板 / 4 流并行文件传输**：复用 Go 编译生成的 `Sharelib.xcframework`。
- **接收文件位置**：保存至 App 的「文件 (Files) → 我的 iPhone → SuperLink → SuperLink」，并支持一键预览/分享。

## 在 Windows 上无 Mac 编包与安装到 iPhone

1. 将整个仓库推送到 GitHub（公开或私有仓库均可）。
2. 在 GitHub 仓库顶部打开 **Actions → Build iOS App (Unsigned IPA)**，点击 **Run workflow**。
3. 等待云端 `macos-latest` 自动完成：
   - 编译 `Sharelib.xcframework`
   - 构建 Vue 前端并同步 Capacitor iOS
   - 输出未签名的 `SuperLink-ios-unsigned.ipa`
4. 在本次 Workflow 页面底部的 **Artifacts** 下载 `SuperLink-ios-unsigned-ipa` 并解压得到 `.ipa` 文件。
5. 在 Windows 上安装 **Sideloadly**（https://sideloadly.io）或 **AltStore**：
   - 用数据线连接 iPhone，在 Sideloadly 中拖入 `SuperLink-ios-unsigned.ipa`；
   - 输入普通免费 Apple ID 点击 **Start** 自动个人签名并安装；
   - 首次在 iPhone 打开前，前往 **设置 → 通用 → VPN与设备管理** 信任对应开发者证书，并确保 iPhone 与电脑/Android 处于同一 Wi-Fi（首次弹窗允许「本地网络」权限）。

