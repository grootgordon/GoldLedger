package main

import (
	"context"
	"embed"
	"encoding/base64"
	"io/fs"
	"os"
	"path/filepath"

	"github.com/wailsapp/wails/v2"
	"github.com/wailsapp/wails/v2/pkg/options"
	"github.com/wailsapp/wails/v2/pkg/options/assetserver"
	"github.com/wailsapp/wails/v2/pkg/options/windows"
	"github.com/wailsapp/wails/v2/pkg/runtime"
	"github.com/zalando/go-keyring"
)

//go:embed all:www
var ui embed.FS

type Files struct{ ctx context.Context }

const sessionService = "com.example.goldledger.online"

func (f *Files) Recall() (string, error) {
	value, err := keyring.Get(sessionService, "current")
	if err == keyring.ErrNotFound {
		return "", nil
	}
	return value, err
}

func (f *Files) Remember(value string) error {
	if value != "" {
		return keyring.Set(sessionService, "current", value)
	}
	err := keyring.Delete(sessionService, "current")
	if err == keyring.ErrNotFound {
		return nil
	}
	return err
}

// Only write to a path selected in the system save panel.
func (f *Files) Save(name, data string) string {
	bytes, err := base64.StdEncoding.DecodeString(data)
	if err != nil {
		return "error"
	}
	path, err := runtime.SaveFileDialog(f.ctx, runtime.SaveDialogOptions{
		Title: "保存文件", DefaultFilename: filepath.Base(name),
	})
	if err != nil {
		return "error"
	}
	if path == "" {
		return "cancel"
	}
	if os.WriteFile(path, bytes, 0600) != nil {
		return "error"
	}
	return "saved"
}

func main() {
	assets, err := fs.Sub(ui, "www")
	if err != nil {
		panic(err)
	}
	files := &Files{}
	err = wails.Run(&options.App{
		Title: "黄金账户 · 联网版", Width: 1152, Height: 810, MinWidth: 375, MinHeight: 520,
		AssetServer: &assetserver.Options{Assets: assets},
		OnStartup:   func(ctx context.Context) { files.ctx = ctx },
		Windows:     &windows.Options{IsZoomControlEnabled: true},
		Bind:        []interface{}{files},
	})
	if err != nil {
		panic(err)
	}
}
