package main

import (
	"context"
	_ "embed"
	"flag"
	"fmt"
	"log"
	"runtime"
	"strings"
	"sync/atomic"
	"time"

	"github.com/wailsapp/wails/v3/pkg/application"
	"github.com/wailsapp/wails/v3/pkg/events"
)

var (
	version = "dev"
	commit  = "none"
	date    = "unknown"
)

//go:embed assets/icon.png
var appIcon []byte

//go:embed assets/tray-icon.png
var trayIcon []byte

func main() {
	remoteFlag := flag.String("url", "", "Optional remote ontherecord URL to connect to immediately")
	modeFlag := flag.String("mode", "", "Optional startup mode override: local or remote")
	noAutoStart := flag.Bool("setup", false, "Open the launcher setup screen without auto-connecting")
	flag.Parse()

	dirs, err := ResolveAppDirs()
	if err != nil {
		log.Fatalf("resolve app dirs: %v", err)
	}
	if err := dirs.Ensure(); err != nil {
		log.Fatalf("prepare app dirs: %v", err)
	}

	settings, existed, err := LoadDesktopSettings(dirs.DesktopCfg)
	if err != nil {
		log.Printf("warning: failed to load %s: %v (using defaults)", dirs.DesktopCfg, err)
		settings = defaultDesktopSettings()
	}

	if u := strings.TrimSpace(*remoteFlag); u != "" {
		settings.Mode = ModeRemote
		settings.RemoteURL = strings.TrimRight(u, "/")
	} else if m := strings.ToLower(strings.TrimSpace(*modeFlag)); m == ModeLocal || m == ModeRemote {
		settings.Mode = m
	}

	bins := DiscoverBinaries()
	supervisor := NewBackendSupervisor(dirs, bins, settings)

	var (
		app        *application.App
		mainWindow *application.WebviewWindow
		quitting   atomic.Bool
	)

	showWindow := func() {
		if mainWindow == nil {
			return
		}
		mainWindow.Show()
		mainWindow.Focus()
	}

	openLauncher := func() {
		if mainWindow == nil {
			return
		}
		mainWindow.SetURL("/")
		showWindow()
	}

	openDataDir := func() {
		if app != nil {
			_ = app.Browser.OpenFile(dirs.Base)
		}
	}

	launcherHandler := NewLauncherHandler(supervisor, LauncherCallbacks{
		OnNavigate: func(targetURL string) {
			if mainWindow != nil && targetURL != "" {
				mainWindow.SetURL(targetURL)
				showWindow()
			}
		},
		OnOpenDataDir: openDataDir,
	})

	ctx, cancel := context.WithCancel(context.Background())

	app = application.New(application.Options{
		Name:        "OnTheRecord",
		Description: fmt.Sprintf("Radio stream archiver, DVR player, and broadcast search (%s)", version),
		Icon:        appIcon,
		Assets: application.AssetOptions{
			Handler:        launcherHandler,
			DisableLogging: true,
		},
		Mac: application.MacOptions{
			ApplicationShouldTerminateAfterLastWindowClosed: false,
		},
		SingleInstance: &application.SingleInstanceOptions{
			UniqueID: "dev.cslecours.ontherecord.desktop",
			OnSecondInstanceLaunch: func(_ application.SecondInstanceData) {
				showWindow()
			},
		},
		OnShutdown: func() {
			quitting.Store(true)
			cancel()
			supervisor.Stop()
		},
	})

	mainWindow = app.Window.NewWithOptions(application.WebviewWindowOptions{
		Name:             "main",
		Title:            "OnTheRecord",
		Width:            1360,
		Height:           860,
		MinWidth:         960,
		MinHeight:        620,
		URL:              "/",
		BackgroundColour: application.NewRGB(17, 17, 19),
		Mac: application.MacWindow{
			TitleBar:                application.MacTitleBarHiddenInsetUnified,
			InvisibleTitleBarHeight: 38,
		},
		JS: macDesktopChromeJS(),
	})

	// Hide to tray instead of quitting when the user clicks the window close button,
	// so local scheduled recordings continue uninterrupted.
	mainWindow.RegisterHook(events.Common.WindowClosing, func(e *application.WindowEvent) {
		if !quitting.Load() {
			e.Cancel()
			mainWindow.Hide()
		}
	})

	if runtime.GOOS == "darwin" {
		app.Event.OnApplicationEvent(events.Mac.ApplicationShouldHandleReopen, func(_ *application.ApplicationEvent) {
			showWindow()
		})
	}

	// Native Application Menu (includes Edit roles so Cmd+C/V/A work inside the webview).
	appMenu := application.NewMenu()
	if runtime.GOOS == "darwin" {
		appMenu.AddRole(application.AppMenu)
	}
	fileMenu := appMenu.AddSubmenu("OnTheRecord")
	fileMenu.Add("Connection & Setup…").SetAccelerator("CmdOrCtrl+,").OnClick(func(_ *application.Context) {
		openLauncher()
	})
	fileMenu.Add("Open in Browser").OnClick(func(_ *application.Context) {
		if u := supervisor.Status().TargetURL; u != "" {
			_ = app.Browser.OpenURL(u)
		}
	})
	fileMenu.Add("Open Data Folder").OnClick(func(_ *application.Context) {
		openDataDir()
	})
	fileMenu.AddSeparator()
	fileMenu.Add("Quit OnTheRecord").SetAccelerator("CmdOrCtrl+Q").OnClick(func(_ *application.Context) {
		quitting.Store(true)
		app.Quit()
	})
	appMenu.AddRole(application.EditMenu)
	viewMenu := appMenu.AddSubmenu("View")
	viewMenu.Add("Reload").SetAccelerator("CmdOrCtrl+R").OnClick(func(_ *application.Context) {
		mainWindow.Reload()
	})
	viewMenu.Add("Toggle Developer Tools").SetAccelerator("CmdOrCtrl+Alt+I").OnClick(func(_ *application.Context) {
		mainWindow.OpenDevTools()
	})
	if runtime.GOOS == "darwin" {
		appMenu.AddRole(application.WindowMenu)
	}
	app.Menu.SetApplicationMenu(appMenu)

	// System Tray / macOS Menu Bar Icon
	tray := app.SystemTray.New()
	tray.SetIcon(trayIcon)
	tray.SetTooltip("OnTheRecord")

	trayMenu := application.NewMenu()
	statusItem := trayMenu.Add("Status: Starting…")
	statusItem.SetEnabled(false)
	trayMenu.AddSeparator()
	trayMenu.Add("Show OnTheRecord").OnClick(func(_ *application.Context) {
		showWindow()
	})
	trayMenu.Add("Open in Browser").OnClick(func(_ *application.Context) {
		if u := supervisor.Status().TargetURL; u != "" {
			_ = app.Browser.OpenURL(u)
		}
	})
	trayMenu.Add("Connection & Setup…").OnClick(func(_ *application.Context) {
		openLauncher()
	})
	trayMenu.Add("Open Data Folder").OnClick(func(_ *application.Context) {
		openDataDir()
	})
	trayMenu.AddSeparator()
	trayMenu.Add("Quit OnTheRecord").OnClick(func(_ *application.Context) {
		quitting.Store(true)
		app.Quit()
	})
	tray.SetMenu(trayMenu)

	updateTrayLabel := func(st RuntimeStatus, live *LiveSummary) {
		label := "Status: Idle"
		switch st.State {
		case "starting":
			label = "Status: Starting…"
		case "error":
			label = "Status: Needs Setup"
		case "ready":
			if live != nil && live.Reachable && live.StationCount > 0 {
				label = fmt.Sprintf("Recording %d/%d stations", live.RecordingCount, live.StationCount)
			} else if st.Mode == ModeRemote {
				label = "Connected (Remote)"
			} else {
				label = "Running (Local)"
			}
		}
		statusItem.SetLabel(label)
		trayMenu.Update()
	}

	supervisor.SetOnChange(func(st RuntimeStatus) {
		updateTrayLabel(st, nil)
	})

	// Background tray telemetry poll
	go func() {
		ticker := time.NewTicker(15 * time.Second)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				st := supervisor.Status()
				if st.State == "ready" {
					live := supervisor.FetchLiveSummary(ctx)
					updateTrayLabel(st, &live)
				}
			}
		}
	}()

	// Auto-connect if settings are ready (or CLI --url was passed).
	shouldAutoStart := !*noAutoStart && (strings.TrimSpace(*remoteFlag) != "" ||
		(settings.Mode == ModeRemote && settings.RemoteURL != "") ||
		(settings.Mode == ModeLocal && supervisor.Status().CanLocal) ||
		(existed && settings.Mode == ModeRemote && settings.RemoteURL != ""))

	if shouldAutoStart {
		go func() {
			// Give the webview a brief moment to initialize before navigating.
			time.Sleep(350 * time.Millisecond)
			if targetURL, err := supervisor.Start(ctx, settings); err == nil && targetURL != "" {
				mainWindow.SetURL(targetURL)
			}
		}()
	} else {
		updateTrayLabel(supervisor.Status(), nil)
	}

	if err := app.Run(); err != nil {
		log.Fatalf("wails app exited with error: %v", err)
	}
}

// macDesktopChromeJS injects lightweight top-inset rules into otr-app's Shadow DOM
// on macOS so the webview canvas flows seamlessly under the transparent titlebar
// while keeping interactive controls clear of the 38px drag strip and traffic lights.
func macDesktopChromeJS() string {
	if runtime.GOOS != "darwin" {
		return ""
	}
	return `(() => {
  const CSS = ` + "`" + `
    body {
      padding: 0;
    }
    :host .topbar {
      padding-top: 38px !important;
    }
    @media (min-width: 1280px) {
      :host .sidebar {
        top: 8px !important;
      }
      :host .sidebar-head {
        min-height: 68px !important;
        padding-top: 38px !important;
      }
      :host main {
        padding-top: 40px !important;
      }
    }
  ` + "`" + `;
  function patch() {
    if (!document.getElementById('otr-macos-document-chrome')) {
      const documentStyle = document.createElement('style');
      documentStyle.id = 'otr-macos-document-chrome';
      documentStyle.textContent = ` + "`" + `
        body { padding: var(--space-4, 16px) !important; }
        .card { margin-top: 22px; }
      ` + "`" + `;
      document.head.appendChild(documentStyle);
    }
    const el = document.querySelector('otr-app');
    if (!el || !el.shadowRoot) return false;
    if (!el.shadowRoot.getElementById('otr-macos-chrome')) {
      const style = document.createElement('style');
      style.id = 'otr-macos-chrome';
      style.textContent = CSS;
      el.shadowRoot.appendChild(style);
    }
    return true;
  }
  if (patch()) return;
  const obs = new MutationObserver(() => {
    if (patch()) obs.disconnect();
  });
  obs.observe(document.documentElement, { childList: true, subtree: true });
  setTimeout(() => { patch(); obs.disconnect(); }, 4000);
})();`
}
