package text_test

import (
	"testing"

	"github.com/bbotiroff/dev-tools/herdr/plugins/review-me/internal/tty"
)

// Found by an independent review: these draw nothing, so text containing
// them looked clean on screen while the characters were still there, and
// would have been pasted to the agent along with the quoted line.
func TestClean_ExposesCharactersThatDrawNothing(t *testing.T) {
	replaced := map[string]rune{
		"variation selector 16":         0xFE0F,
		"variation selector 1":          0xFE00,
		"variation selector supplement": 0xE0100,
		"combining grapheme joiner":     0x034F,
		"hangul filler":                 0x3164,
		"hangul choseong filler":        0x115F,
		"hangul jungseong filler":       0x1160,
		"halfwidth hangul filler":       0xFFA0,
		"line separator":                0x2028,
		"paragraph separator":           0x2029,
		"tag character":                 0xE0041,
		"zero width space":              0x200B,
		"right-to-left override":        0x202E,
		"word joiner":                   0x2060,
		"mongolian vowel separator":     0x180E,
	}
	for name, code := range replaced {
		got := tty.Clean("ok" + u(code) + "end")
		if got != "ok"+u(0xFFFD)+"end" {
			t.Errorf("%s (%U): Clean gave %q, want it shown as U+FFFD", name, code, got)
		}
		if !tty.Invisible(code) {
			t.Errorf("%s (%U): Invisible() = false", name, code)
		}
	}
}

func TestClean_KeepsAccentsAndVowelSigns(t *testing.T) {
	for name, text := range map[string]string{
		"decomposed e-acute": "cafe" + u(0x0301),
		"thai vowel sign":    u(0x0E01) + u(0x0E34) + u(0x0E19),
		"devanagari":         u(0x0928) + u(0x093F),
		"nonbreaking space":  "a" + u(0x00A0) + "b",
		"emoji":              "ok ✅ 🚀",
	} {
		if got := tty.Clean(text); got != text {
			t.Errorf("%s: Clean changed %q to %q", name, text, got)
		}
	}
}

func TestClean_MakesControlCharactersVisible(t *testing.T) {
	cases := map[string]string{
		"héllo 日本":       "héllo 日本",
		"a\x1b[31mb":     "a␛[31mb",
		"\x00":           "␀",
		"\x7f":           "␡",
		"one\r\ntwo":     "one␍␊two",
		"a\tb":           "a    b",
		"c1:\u0085":      "c1:�",
		"rtl:\u202eevil": "rtl:�evil", // right-to-left override, as in "Trojan Source"
		"zw:\u200bjoin":  "zw:�join",
	}
	for in, want := range cases {
		if got := tty.Clean(in); got != want {
			t.Errorf("Clean(%q) = %q, want %q", in, got, want)
		}
	}
}
