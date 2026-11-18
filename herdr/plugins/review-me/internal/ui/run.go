package ui

import "github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/tty"

// Run drives the model from the terminal until the model asks to quit or the
// terminal goes away. It also takes in the results of work the model runs in
// the background, and what a running commit's watch reports, so the pane
// keeps drawing and taking keys meanwhile. The model is only ever touched
// from here.
func Run(term *tty.Terminal, model *Model) {
	width, height := term.Size()
	model.Update(tty.Resize{Width: width, Height: height})
	model.Init()
	term.Draw(model.View(), width)

	for {
		var ev tty.Event
		select {
		case input, open := <-term.Events():
			if !open {
				return
			}
			ev = input
		case result := <-model.Events():
			ev = result
		case report := <-model.Progress():
			ev = report
		}
		if resize, ok := ev.(tty.Resize); ok {
			width = resize.Width
			term.Invalidate()
		}
		if model.Update(ev) {
			return
		}
		term.Draw(model.View(), width)
	}
}
