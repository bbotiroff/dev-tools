package model_test

import (
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/tty"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/ui"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/test/ui/uitest"
)

func narrowModel(src *uitest.FakeSource) *ui.Model {
	m := uitest.Start(src, ui.Options{})
	m.Update(tty.Resize{Width: uitest.Narrow, Height: 20})
	return m
}
