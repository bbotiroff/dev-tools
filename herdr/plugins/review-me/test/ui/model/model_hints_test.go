package model_test

import (
	"strings"
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/test/ui/uitest"
)

func TestModel_Hints_ANarrowFooterKeepsTheFileCount(t *testing.T) {
	m := narrowModel(uitest.NewSource())
	uitest.Press(m, "j")

	rows := uitest.Drawn(m, uitest.Narrow)
	if footer := rows[len(rows)-1]; !strings.Contains(footer, "2/3") {
		t.Errorf("footer %q lost the position in the list", footer)
	}
}

func TestModel_Hints_ANarrowCommitPickerStillSaysHowToMarkARange(t *testing.T) {
	m := narrowModel(uitest.NewSource())
	uitest.Press(m, "G")

	rows := uitest.Drawn(m, 44)
	if footer := rows[len(rows)-1]; !strings.Contains(footer, "tab") {
		t.Errorf("footer %q does not mention tab", footer)
	}
}

func TestModel_Hints_TheFooterOffersStagingWhereItWorks(t *testing.T) {
	m := uitest.Sized(uitest.StagingSource(), 200)

	uitest.WantDrawn(t, m, 200, "space stage")
	uitest.Press(m, "b")
	uitest.WantNotDrawn(t, m, 200, "space stage")
}
