param(
    [ValidateSet("android", "ios")]
    [string]$Target = "android",
    [int]$AndroidApi = 21,
    [string]$OutDir = "build"
)

$ErrorActionPreference = "Stop"

if (-not (Get-Command gomobile -ErrorAction SilentlyContinue)) {
    Write-Error "gomobile not found in PATH. Install with: go install golang.org/x/mobile/cmd/gomobile@latest"
}

if (-not (Get-Command gobind -ErrorAction SilentlyContinue)) {
    Write-Error "gobind not found in PATH. Install with: go install golang.org/x/mobile/cmd/gobind@latest"
}

if (-not (Test-Path $OutDir)) {
    New-Item -ItemType Directory -Path $OutDir | Out-Null
}

if ($Target -eq "android") {
    $sdkRoot = if ($env:ANDROID_HOME) { $env:ANDROID_HOME } elseif ($env:ANDROID_SDK_ROOT) { $env:ANDROID_SDK_ROOT } else { "" }
    $hasNdk = $false
    if ($env:ANDROID_NDK_HOME -and (Test-Path $env:ANDROID_NDK_HOME)) {
        $hasNdk = $true
    } elseif ($sdkRoot -and (Test-Path (Join-Path $sdkRoot "ndk"))) {
        $ndkVersions = Get-ChildItem (Join-Path $sdkRoot "ndk") -Directory -ErrorAction SilentlyContinue
        if ($ndkVersions.Count -gt 0) {
            $hasNdk = $true
        }
    } elseif ($sdkRoot -and (Test-Path (Join-Path $sdkRoot "ndk-bundle"))) {
        $hasNdk = $true
    } elseif ($env:LOCALAPPDATA -and (Test-Path (Join-Path $env:LOCALAPPDATA "Android\Sdk\ndk"))) {
        $ndkVersions = Get-ChildItem (Join-Path $env:LOCALAPPDATA "Android\Sdk\ndk") -Directory -ErrorAction SilentlyContinue | Sort-Object Name -Descending
        if ($ndkVersions.Count -gt 0) {
            $env:ANDROID_NDK_HOME = $ndkVersions[0].FullName
            Write-Host "Auto-detected NDK: $env:ANDROID_NDK_HOME"
            $hasNdk = $true
        }
    }

    if (-not $hasNdk) {
        Write-Warning "Android NDK not detected under ANDROID_HOME ($sdkRoot) or ANDROID_NDK_HOME."
        Write-Warning "Please install NDK (Side by side) via Android Studio SDK Manager, or set ANDROID_NDK_HOME."
    }

    $outFile = Join-Path $OutDir "sharelib.aar"
    Write-Host "Building Android AAR -> $outFile (androidapi=$AndroidApi)..."
    gomobile bind -target=android "-androidapi=$AndroidApi" -o $outFile .
    if ($LASTEXITCODE -ne 0) {
        exit $LASTEXITCODE
    }
    Write-Host "Build succeeded: $outFile"
} elseif ($Target -eq "ios") {
    $outFile = Join-Path $OutDir "Sharelib.xcframework"
    Write-Host "Building iOS XCFramework -> $outFile (requires macOS + Xcode)..."
    gomobile bind -target=ios -o $outFile .
    if ($LASTEXITCODE -ne 0) {
        exit $LASTEXITCODE
    }
    Write-Host "Build succeeded: $outFile"
}

