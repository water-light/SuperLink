# share_lib (gomobile)

基于 Go + `gomobile bind` 构建的移动端跨平台共享库（Android `.aar` / iOS `.xcframework`）。

## 项目结构

- `sharelib.go`：导出给移动端调用的 Go API 示例（顶层函数、结构体方法、回调接口 `EventListener`）
- `sharelib_test.go`：Go 单元测试
- `tools.go`：保留 `golang.org/x/mobile/bind` 依赖，避免 `go mod tidy` 移除它
- `build.ps1`：Windows PowerShell 一键构建脚本

## 环境要求

1. **Go**（已安装）
2. **gomobile & gobind**：
   ```powershell
   go install golang.org/x/mobile/cmd/gomobile@latest
   go install golang.org/x/mobile/cmd/gobind@latest
   gomobile init
   ```
3. **Android 构建（Windows/macOS/Linux）**：
   - JDK（`JAVA_HOME`）
   - Android SDK（`ANDROID_HOME`）
   - **Android NDK**：在 Android Studio 的 **SDK Manager -> SDK Tools -> NDK (Side by side)** 中安装，或设置 `ANDROID_NDK_HOME` 指向 NDK 目录
4. **iOS 构建（仅限 macOS）**：
   - Xcode 及 Command Line Tools

## 常用命令

### 运行单元测试

```powershell
go test -v ./...
```

### 构建 Android AAR

直接运行 `gomobile bind`：

```powershell
mkdir -Force build | Out-Null
gomobile bind -target=android -androidapi=21 -o build/sharelib.aar .
```

或使用脚本（如系统限制 PowerShell 脚本签名策略，可加 `-ExecutionPolicy Bypass`）：

```powershell
powershell -ExecutionPolicy Bypass -File .\build.ps1 -Target android -AndroidApi 21
```

产物位于 `build/sharelib.aar`（以及对应的 `build/sharelib-sources.jar`）。

### 构建 iOS XCFramework（macOS）

```bash
gomobile bind -target=ios -o build/Sharelib.xcframework .
```

## gomobile 导出类型注意事项

`gomobile bind` 仅支持以下导出类型：
- 基础类型：有符号整型、浮点型、`string`、`bool`、`[]byte`
- 导出结构体（字段类型也需受支持）
- 导出接口（用于原生回调 Go）
- `error` 作为返回值（最后一个或唯一返回值）

不支持切片（除 `[]byte` 外）、`map`、泛型、无符号整型（如 `uint`）直接出现在导出签名中。
