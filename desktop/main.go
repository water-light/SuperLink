package main

import (
	"embed"
	"log"

	"github.com/wailsapp/wails/v3/pkg/application"
	"github.com/wailsapp/wails/v3/pkg/events"
	sharelib "share_lib"
)

//go:embed all:frontend/dist
var assets embed.FS

func init() {
	application.RegisterEvent[sharelib.MDNSDevice]("mdns:device-found")
	application.RegisterEvent[string]("mdns:device-lost")
	application.RegisterEvent[SharelibErrorEvent]("mdns:error")
	application.RegisterEvent[string]("sharelib:message")
	application.RegisterEvent[SharelibErrorEvent]("sharelib:error")
	application.RegisterEvent[string]("quic:peer-connected")
	application.RegisterEvent[QUICIncomingMessage]("quic:message")
	application.RegisterEvent[SharelibErrorEvent]("quic:error")
	application.RegisterEvent[sharelib.QUICSpeedProgress]("quic:speed-progress")
	application.RegisterEvent[sharelib.QUICTransferProgress]("quic:transfer-progress")
	application.RegisterEvent[DesktopClipboardEvent]("clipboard:received")
	application.RegisterEvent[DesktopFileEvent]("clipboard:file-received")
	application.RegisterEvent[string]("clipboard:local-changed")
	application.RegisterEvent[sharelib.QUICChatEvent]("chat:received")
	application.RegisterEvent[[]string]("files:dropped")
}

func main() {
	sharelibSvc := NewSharelibService()

	app := application.New(application.Options{
		Name:        "SuperLink",
		Description: "SuperLink Desktop · 局域网极速互联",
		Services: []application.Service{
			application.NewService(sharelibSvc),
		},
		Assets: application.AssetOptions{
			Handler: application.AssetFileServerFS(assets),
		},
		Mac: application.MacOptions{
			ApplicationShouldTerminateAfterLastWindowClosed: true,
		},
	})

	sharelibSvc.setApp(app)

	win := app.Window.NewWithOptions(application.WebviewWindowOptions{
		Title:            "SuperLink · 局域网极速互联",
		Width:            1140,
		Height:           740,
		MinWidth:         900,
		MinHeight:        600,
		EnableFileDrop:   true,
		BackgroundColour: application.NewRGB(244, 246, 251),
		URL:              "/",
	})

	win.OnWindowEvent(events.Common.WindowFilesDropped, func(event *application.WindowEvent) {
		files := event.Context().DroppedFiles()
		if len(files) > 0 {
			app.Event.Emit("files:dropped", files)
		}
	})

	if err := app.Run(); err != nil {
		log.Fatal(err)
	}
}
