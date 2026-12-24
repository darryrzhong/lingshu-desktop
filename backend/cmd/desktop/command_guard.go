package main

import (
	"fmt"
	"strings"
)

// Desktop platform flags may be supplied by LaunchServices/WebView. Positional
// CLI commands must never continue into desktop startup or open a database.
func validateDesktopArgs(args []string) error {
	for i := 0; i < len(args); i++ {
		arg := args[i]
		if arg == "--data-dir" {
			if i+1 == len(args) {
				return fmt.Errorf("--data-dir 需要明确的绝对目录")
			}
			if _, err := explicitDesktopDataDir(args[i+1]); err != nil {
				return err
			}
			i++
			continue
		}
		if strings.HasPrefix(arg, "lingshu-desktop:") {
			continue
		}
		switch arg {
		case "mcp", "ops", "canvas", "asset", "task", "client", "help", "--help", "-h", "--version", "--json", "-json":
			return fmt.Errorf("此程序是灵枢画布桌面应用，不支持命令行子命令 %q", arg)
		}
		// Cocoa also accepts preference overrides as flag/value pairs.
		if (strings.HasPrefix(arg, "-NS") || strings.HasPrefix(arg, "-Apple")) && i+1 < len(args) && !strings.HasPrefix(args[i+1], "-") {
			i++
			continue
		}
		if !strings.HasPrefix(arg, "-") {
			return fmt.Errorf("灵枢画布桌面应用不支持命令 %q", arg)
		}
	}
	return nil
}
