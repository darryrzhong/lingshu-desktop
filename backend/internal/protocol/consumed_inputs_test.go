package protocol

import (
	"strings"
	"testing"
)

func assertDeclaredParameterConsumed(t *testing.T, pkgFile, providerID string, parameter Parameter, consumed *ConsumedInputs) {
	t.Helper()
	if consumed == nil {
		return
	}
	check := map[string]bool{
		"model":         consumed.Model,
		"prompt":        consumed.Prompt,
		"messages":      consumed.Messages,
		"instructions":  consumed.Instructions || consumed.Messages,
		"images":        consumed.Images,
		"videos":        consumed.Videos,
		"audios":        consumed.Audios,
		"duration":      consumed.Duration,
		"aspectRatio":   consumed.AspectRatio,
		"resolution":    consumed.Resolution,
		"generateAudio": consumed.GenerateAudio,
		"watermark":     consumed.Watermark,
		"imageCount":    consumed.ImageCount,
		"quality":       consumed.Quality,
	}
	if used, known := check[parameter.Name]; known && !used {
		t.Fatalf("%s provider %s declares parameter %q but create/variables never consume it", pkgFile, providerID, parameter.Name)
	}
	if parameter.Name == "images" {
		combined := strings.ToLower(parameter.Mapping + " " + parameter.Description)
		if !consumed.ImageRoles && (strings.Contains(combined, "显式 role") || strings.Contains(combined, "first/last") || strings.Contains(combined, "first_frame") || strings.Contains(combined, "last_frame")) {
			t.Fatalf("%s provider %s documents image role support (%q / %q) without reading media.role", pkgFile, providerID, parameter.Mapping, parameter.Description)
		}
		if !consumed.LastFrame && (strings.Contains(combined, "first/last") || strings.Contains(combined, "last_frame")) {
			t.Fatalf("%s provider %s documents last_frame support (%q / %q) without consuming last_frame", pkgFile, providerID, parameter.Mapping, parameter.Description)
		}
	}
}

