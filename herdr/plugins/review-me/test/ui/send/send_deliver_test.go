package send_test

import (
	"errors"
	"fmt"
	"strings"
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/app"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/ui"
	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/test/ui/uitest"
)

func TestModel_Deliver_SThenYSendsEveryUnsentCommentInOnePaste(t *testing.T) {
	m, store, sender := uitest.Sending(t, ui.Options{}, "first remark", "second remark")

	uitest.Press(m, "s")
	if len(sender.Sent) != 0 {
		t.Fatal("s alone sent the comments; it must ask first")
	}
	uitest.WantDrawn(t, m, uitest.Medium, "Send 2 comments", "claude", "w3:p1")

	uitest.Press(m, "y")

	if len(sender.Sent) != 1 {
		t.Fatalf("delivered %d times, want exactly one paste", len(sender.Sent))
	}
	got := sender.Sent[0]
	if got.Target != uitest.Claude || got.EvenIfUnknown {
		t.Errorf("delivery = %+v", got)
	}
	for _, want := range []string{"Review comments (2)", "a.go, line 1", "first remark", "a.go, line 2", "second remark"} {
		if !strings.Contains(got.Text, want) {
			t.Errorf("payload has no %q:\n%s", want, got.Text)
		}
	}
	if unsent := store.Unsent(); len(unsent) != 0 {
		t.Errorf("%d comments are still unsent", len(unsent))
	}
	// The message may wrap, so compare with the line breaks taken out.
	message := strings.Join(strings.Fields(uitest.DrawnText(m, uitest.Medium)), " ")
	if !strings.Contains(message, "Sent 2 comments to claude (w3:p1). They are in its input; nothing was submitted.") {
		t.Errorf("the screen does not confirm the delivery and that nothing was submitted:\n%s", uitest.DrawnText(m, uitest.Medium))
	}
}

func TestModel_Deliver_ABlockedAgentIsRefusedAndTheCommentsAreKept(t *testing.T) {
	m, store, sender := uitest.Sending(t, ui.Options{}, "a remark")
	sender.SendErrs = []error{app.ErrBlocked}

	uitest.Press(m, "s", "y")

	uitest.WantDrawn(t, m, uitest.Medium, "Not sent", "permission prompt", "kept")
	if len(store.Unsent()) != 1 {
		t.Error("the comment is no longer unsent after a refused delivery")
	}
	if m.Confirm != nil {
		t.Error("a blocked agent must not be offered a way to send anyway")
	}
}

func TestModel_Deliver_AnAgentInAnUnknownStateNeedsASecondYes(t *testing.T) {
	m, store, sender := uitest.Sending(t, ui.Options{}, "a remark")
	sender.SendErrs = []error{app.ErrUnknown}

	uitest.Press(m, "s", "y")
	uitest.WantDrawn(t, m, uitest.Medium, "cannot tell", "y sends")
	if len(store.Unsent()) != 1 {
		t.Fatal("the comment was marked sent before the second answer")
	}

	uitest.Press(m, "y")
	if len(sender.Sent) != 2 || !sender.Sent[1].EvenIfUnknown {
		t.Fatalf("deliveries = %+v, want a second one that insists", sender.Sent)
	}
	if len(store.Unsent()) != 0 {
		t.Error("the comment is still unsent after the second yes")
	}

	// And declining the second question sends nothing.
	m, store, sender = uitest.Sending(t, ui.Options{}, "a remark")
	sender.SendErrs = []error{app.ErrUnknown}
	uitest.Press(m, "s", "y", "n")
	if len(sender.Sent) != 1 || len(store.Unsent()) != 1 {
		t.Errorf("after declining: deliveries %d, unsent %d; want 1 and 1", len(sender.Sent), len(store.Unsent()))
	}
}

func TestModel_Deliver_AFailedDeliveryKeepsTheComments(t *testing.T) {
	m, store, sender := uitest.Sending(t, ui.Options{}, "a remark")
	sender.SendErrs = []error{errors.New("herdr pane.send_input: read: no response within 5s")}

	uitest.Press(m, "s", "y")

	uitest.WantDrawn(t, m, uitest.Medium, "Not sent", "kept")
	if len(store.Unsent()) != 1 {
		t.Error("the comment is no longer unsent after a failed delivery")
	}
}

func TestModel_Deliver_SentCommentsAreNeverSentAgain(t *testing.T) {
	m, _, sender := uitest.Sending(t, ui.Options{}, "the first one")
	uitest.Press(m, "s", "y")

	uitest.Press(m, "s")
	uitest.WantDrawn(t, m, uitest.Medium, "No unsent comments")

	uitest.Press(m, "c")
	uitest.Press(m, "the later one", "enter")
	uitest.Press(m, "s", "y")

	if len(sender.Sent) != 2 {
		t.Fatalf("deliveries = %d, want 2", len(sender.Sent))
	}
	second := sender.Sent[1].Text
	if strings.Contains(second, "the first one") || !strings.Contains(second, "the later one") || !strings.Contains(second, "Review comments (1)") {
		t.Errorf("the second paste should hold only the new comment:\n%s", second)
	}
}

func TestModel_Deliver_TheReviewPrefixGoesAboveTheComments(t *testing.T) {
	m, _, sender := uitest.Sending(t, ui.Options{ReviewPrefix: "Fix each comment, then run the tests."}, "a remark")

	uitest.Press(m, "s", "y")

	if text := sender.Sent[0].Text; !strings.HasPrefix(text, "Fix each comment, then run the tests.\n\nReview comments (1)") {
		t.Errorf("payload:\n%s", text)
	}
}

// The review covers the whole tab, so the agent's pane cannot be seen while
// it is open. Every message that sends the reviewer to that pane says how to
// get there.
func TestModel_Deliver_SendMessagesSayHowToReachTheAgentUnderTheReview(t *testing.T) {
	outcomes := map[string]error{
		"sent":      nil,
		"unknown":   app.ErrUnknown,
		"uncertain": fmt.Errorf("%w: read: no response within 5s", app.ErrUncertain),
	}
	for name, outcome := range outcomes {
		t.Run(name, func(t *testing.T) {
			m, _, sender := uitest.Sending(t, ui.Options{}, "a remark")
			sender.SendErrs = []error{outcome}

			uitest.Press(m, "s", "y")

			// The message is in the footer, or in the box for a question.
			message := strings.Join(strings.Fields(uitest.DrawnText(m, uitest.Medium)), " ") + " " + uitest.ModalText(m)
			if !strings.Contains(message, "q closes the review") {
				t.Errorf("the message does not say how to get to the agent's pane:\n%s", uitest.DrawnText(m, uitest.Medium))
			}
		})
	}
}

// Found by an independent review: a failure after the paste had been
// requested was reported as "Not sent", which invites sending it twice.
func TestModel_Deliver_AnUncertainPasteSaysSoAndDoesNotMarkAnythingSent(t *testing.T) {
	m, store, sender := uitest.Sending(t, ui.Options{}, "a remark")
	sender.SendErrs = []error{fmt.Errorf("%w: read: no response within 5s", app.ErrUncertain)}

	uitest.Press(m, "s", "y")

	message := strings.Join(strings.Fields(uitest.DrawnText(m, uitest.Medium)), " ")
	if strings.Contains(message, "Not sent") || !strings.Contains(message, "may") || !strings.Contains(message, "before sending again") {
		t.Errorf("the message should say the paste may have arrived and to check first:\n%s", uitest.DrawnText(m, uitest.Medium))
	}
	if len(store.Unsent()) != 1 {
		t.Error("the comment was marked sent although the outcome is unknown")
	}
}
