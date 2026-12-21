package boarddb

import (
	"path/filepath"
	"regexp"
	"strings"
)

// ODMPattern maps a compiled regex to the ODM (board manufacturer) that uses it.
type ODMPattern struct {
	ODM     string
	Type    string
	Pattern *regexp.Regexp
	// Normalize, when set, rewrites a match into the canonical number, or
	// returns "" to reject it.
	Normalize func(string) string
}

// normalizeMSI turns "MS_17A31", "MS16F21", "ms-7a21" into "MS-17A31",
// "MS-16F21", "MS-7A21". A code without a digit is a word, not a code.
func normalizeMSI(m string) string {
	code := strings.ToUpper(strings.TrimLeft(m[2:], "-_ "))
	if !strings.ContainsAny(code, "0123456789") {
		return ""
	}
	return "MS-" + code
}

// insertHyphen writes "LA7852P" as "LA-7852P" and "NSB192" as "NS-B192".
func insertHyphen(m string) string {
	if len(m) > 2 && m[2] != '-' {
		return m[:2] + "-" + m[2:]
	}
	return m
}

var msiBareRe = regexp.MustCompile(`(?i)^(V\d{3}|[4-9][0-9A-F]{3}|1[0-9A-Z]{3,4})(?:[-_]\d|v\d|$)`)

// MSIBareCode reads an MSI board code written without its prefix at the
// start of a file name — "7C95_0C.pcb", "16371-01S.pcb", "V379_70.pcb",
// "7309v10.cad" — and returns it as "MS-7C95". MSI's own archives name files
// this way; the caller must know the path is MSI's, because outside one
// "7900" or "1660" at the start of a name is a graphics chip.
func MSIBareCode(filename string) string {
	stem := strings.TrimSuffix(filename, filepath.Ext(filename))
	m := msiBareRe.FindStringSubmatch(stem)
	if m == nil {
		return ""
	}
	return "MS-" + strings.ToUpper(m[1])
}

// Board number patterns use (?:^|[\s_\-/.,(]) as a left boundary instead of \b,
// because Go's \b treats underscores as word characters — filenames like
// "Quanta_Z8IA_DAZ8IAMBAC0" would fail to match with \b before DA.
// Right boundaries are omitted where revision suffixes may follow (e.g., R10, Rev1.0).

const lb = `(?:^|[\s_\-/.,(\[=])` // left boundary: start-of-string or common filename separators (incl. = for Apple archives)

// odmPatterns is the registry of all known board number patterns,
// ordered by specificity (most distinctive first).
var odmPatterns = []ODMPattern{
	{ODM: "Apple", Type: "apple_820", Pattern: regexp.MustCompile(`(?i)` + lb + `(820-\d{4,5}(?:-[A-Z0-9]+)?)`)},
	{ODM: "Apple", Type: "apple_661", Pattern: regexp.MustCompile(lb + `(661-\d{5})`)},
	// NM-D821 or NMD821 (LCFC files often omit the hyphen and append revision like R10)
	// Left boundary includes digits because LCFC project codes (JY575) end with digits before NM
	{ODM: "LCFC", Type: "lenovo_nm", Pattern: regexp.MustCompile(`(?i)(?:^|[\s_\-/.,(\[0-9])(NM-?[A-Z]\d{3,4})`)},
	{ODM: "Compal", Type: "compal_la", Pattern: regexp.MustCompile(`(?i)` + lb + `(LA-[A-Z]?\d{3,4}[A-Z]?)`)},
	// Compal and LCFC numbers written without the hyphen: "LA7852PR10-0319",
	// "LAC351P-R1A"; LCFC's sub-board series "NSB192R10" (NS-B192).
	{ODM: "Compal", Type: "compal_la", Pattern: regexp.MustCompile(`(?i)` + lb + `(LA[A-Z]?\d{3,4}P)(?:R\d|[^0-9A-Za-z]|$)`), Normalize: insertHyphen},
	{ODM: "LCFC", Type: "lcfc_ns", Pattern: regexp.MustCompile(`(?i)(?:^|[\s_\-/.,(\[0-9])(NS-?[A-Z]\d{3})(?:[^0-9]|$)`), Normalize: insertHyphen},
	{ODM: "Quanta", Type: "quanta_da0", Pattern: regexp.MustCompile(`(?i)` + lb + `(DA[0A-Z][A-Z0-9]{2,8}MB[0-9A-Z]{2,5})`)},
	{ODM: "ASUS", Type: "asus_60nb", Pattern: regexp.MustCompile(`(?i)` + lb + `(60N[BR][A-Z0-9]{4}-MB[A-Z0-9]{4,5})`)},
	{ODM: "Wistron", Type: "wistron_448", Pattern: regexp.MustCompile(lb + `(448\.\d{2}[A-Z]\d{2}\.\d{3,4})`)},
	{ODM: "Inventec", Type: "inventec_6050a", Pattern: regexp.MustCompile(lb + `(6050A\d{7,10})`)},
	{ODM: "Acer", Type: "acer_mb", Pattern: regexp.MustCompile(lb + `(MB\.[A-Z0-9]{5}\.\d{3})`)},
	{ODM: "Lenovo", Type: "lenovo_fru_new", Pattern: regexp.MustCompile(lb + `(5B\d{2}[A-Z]\d{5})`)},
	{ODM: "Lenovo", Type: "lenovo_fru_old", Pattern: regexp.MustCompile(lb + `(\d{2}X\d{4,5})`)},
	{ODM: "MSI", Type: "msi_ms", Pattern: regexp.MustCompile(`(?i)` + lb + `(MS-\d{4,5})`)},
	// MSI codes are letters and digits, not digits only: MS-7A21, MS-16H81,
	// MS-V379, also written MS_17A31 and MS16F21. The digits-only pattern
	// above stays first so the numbers it always read keep their reading.
	{ODM: "MSI", Type: "msi_ms", Pattern: regexp.MustCompile(`(?i)` + lb + `(MS(?:[-_ ][0-9A-Z]|[0-9])[0-9A-Z]{3,4})(?:[^0-9A-Za-z]|$)`), Normalize: normalizeMSI},
	{ODM: "Sony", Type: "sony_mbx", Pattern: regexp.MustCompile(`(?i)` + lb + `(MBX-\d{2,3})`)},
	{ODM: "Samsung", Type: "samsung_ba", Pattern: regexp.MustCompile(lb + `(BA4[12]-\d{5})`)},
	{ODM: "Razer", Type: "razer_rz", Pattern: regexp.MustCompile(`(?i)` + lb + `(RZ09-\d{4})`)},
	{ODM: "Clevo", Type: "clevo", Pattern: regexp.MustCompile(`(?i)` + lb + `(N[HPB]\d{2}[A-Z]{2,4})`)},
	// Microsoft Surface part numbers: M1007506-015 (the dash number is a
	// revision, left out), X911788-008. Ahead of hp_spare, whose letter +
	// six digits + dash shape the X-numbers also have.
	{ODM: "Microsoft", Type: "microsoft_m", Pattern: regexp.MustCompile(lb + `(M1\d{6})(?:-\d{3})?(?:[^0-9]|$)`)},
	{ODM: "Microsoft", Type: "microsoft_x", Pattern: regexp.MustCompile(lb + `(X[89]\d{5}-\d{3})(?:[^0-9]|$)`)},
	{ODM: "HP", Type: "hp_spare", Pattern: regexp.MustCompile(lb + `([A-Z]\d{5,6}-\d{3})`)},
	{ODM: "Samsung", Type: "samsung_sm", Pattern: regexp.MustCompile(`(?i)` + lb + `(SM-[A-Z]\d{3,4}[A-Z]?)`)},
	{ODM: "Wistron", Type: "wistron_numeric", Pattern: regexp.MustCompile(lb + `(\d{5,6}-\d[A-Z]?)`)},
}
