// Command tool-selection is a Projections extractor for github-mcp-server's
// tool selection: every tool with its toolset, access, description, input
// schema and definition size, which toolsets and tools the default selection
// loads, and what else selects a tool (read-only mode, insiders mode, feature
// flags, the remote server's own toolsets).
//
// It compiles probe/probe.go inside the examined revision's own Go module
// (go run -overlay, so nothing is written to the revision) and shapes what the
// probe reports into an api/v0 extraction.
package main

import (
	"bytes"
	_ "embed"
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"sort"
	"strings"

	"github.com/githubnext/projections/packages/extractors/sdk-go/extractor"
)

// probeSource is built with //go:build ignore so this module never compiles
// it; runProbe drops that line when it overlays the probe into the revision.
//
//go:embed probe/probe.go
var probeSource []byte

const probeConstraint = "//go:build ignore\n"

func main() {
	extractor.Main(extract)
}

func extract(request *extractor.Request) (extractor.Extraction, error) {
	root, err := request.Root()
	if err != nil {
		return extractor.Extraction{}, err
	}
	present, err := request.SubjectExists("pkg/github/tools.go")
	if err != nil || !present {
		return extractor.Extraction{Schema: "api/v0"}, err
	}
	if !request.Trusted() {
		return extractor.Extraction{}, fmt.Errorf("compiling the revision's tool registry runs its code: run with --trust")
	}
	report, err := runProbe(root)
	if err != nil {
		return extractor.Extraction{}, err
	}
	files, err := request.Files()
	if err != nil {
		return extractor.Extraction{}, err
	}
	return shape(report, toolSources(root, files), func(text string) (extractor.TokenEstimate, error) {
		return request.EstimateTokens(text, "")
	})
}

// estimator estimates a text's tokens with the token estimator the
// definition's tokens names.
type estimator func(text string) (extractor.TokenEstimate, error)

func runProbe(root string) (*report, error) {
	scratch, err := os.MkdirTemp("", "tool-selection-probe")
	if err != nil {
		return nil, err
	}
	defer os.RemoveAll(scratch)

	probe := filepath.Join(scratch, "probe.go")
	source := bytes.TrimPrefix(probeSource, []byte(probeConstraint))
	if err := os.WriteFile(probe, source, 0o600); err != nil {
		return nil, err
	}
	overlay, err := json.Marshal(map[string]map[string]string{
		"Replace": {filepath.Join(root, "projectionsprobe", "main.go"): probe},
	})
	if err != nil {
		return nil, err
	}
	overlayPath := filepath.Join(scratch, "overlay.json")
	if err := os.WriteFile(overlayPath, overlay, 0o600); err != nil {
		return nil, err
	}

	var stdout, stderr bytes.Buffer
	cmd := exec.Command("go", "run", "-overlay", overlayPath, "./projectionsprobe")
	cmd.Dir = root
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr
	if err := cmd.Run(); err != nil {
		return nil, fmt.Errorf("go run probe: %w\n%s", err, stderr.String())
	}
	var r report
	if err := json.Unmarshal(stdout.Bytes(), &r); err != nil {
		return nil, fmt.Errorf("read probe output: %w", err)
	}
	return &r, nil
}

type report struct {
	Toolsets []struct {
		ID          string `json:"id"`
		Description string `json:"description"`
		Default     bool   `json:"default"`
		RemoteOnly  bool   `json:"remoteOnly"`
		Icon        string `json:"icon"`
	} `json:"toolsets"`
	Tools      []tool `json:"tools"`
	Selections []struct {
		ID          string   `json:"id"`
		Label       string   `json:"label"`
		Config      string   `json:"config"`
		Tools       []string `json:"tools"`
		Definitions string   `json:"definitions"`
		Toolsets    []string `json:"toolsets"`
	} `json:"selections"`
	Flags []struct {
		Name     string `json:"name"`
		Insiders bool   `json:"insiders"`
	} `json:"flags"`
}

type tool struct {
	Name                   string          `json:"name"`
	Toolset                string          `json:"toolset"`
	Title                  string          `json:"title"`
	Description            string          `json:"description"`
	ReadOnly               bool            `json:"readOnly"`
	Annotations            map[string]any  `json:"annotations"`
	InputSchema            json.RawMessage `json:"inputSchema"`
	HasOutputSchema        bool            `json:"hasOutputSchema"`
	Definition             string          `json:"definition"`
	InDefault              bool            `json:"inDefault"`
	InDefaultReadOnly      bool            `json:"inDefaultReadOnly"`
	InDefaultInsiders      bool            `json:"inDefaultInsiders"`
	InAll                  bool            `json:"inAll"`
	ByName                 bool            `json:"byName"`
	ByToolset              bool            `json:"byToolset"`
	OnlyWith               []string        `json:"onlyWith"`
	HiddenBy               []string        `json:"hiddenBy"`
	AppOnly                bool            `json:"appOnly"`
	Scopes                 []string        `json:"scopes"`
	MinimumProtocolVersion string          `json:"minimumProtocolVersion"`
	Aliases                []string        `json:"aliases"`
}

// Selection is how the stock server (no feature flags) offers a tool.
const (
	selectionDefault     = "default"
	selectionOptIn       = "opt-in"
	selectionFeatureFlag = "feature-flag"
)

func selectionOf(t tool) string {
	switch {
	case t.InDefault:
		return selectionDefault
	case t.InAll:
		return selectionOptIn
	default:
		return selectionFeatureFlag
	}
}

func shape(r *report, sources map[string]string, estimate estimator) (extractor.Extraction, error) {
	extraction := extractor.Extraction{Schema: "api/v0", Metadata: map[string]any{}}

	defaultToolsets := map[string]bool{}
	for _, ts := range r.Toolsets {
		defaultToolsets[ts.ID] = ts.Default
		role := "opt-in toolset"
		switch {
		case ts.RemoteOnly:
			role = "remote server only"
		case ts.Default:
			role = "default toolset"
		}
		extraction.Entities = append(extraction.Entities, extractor.Entity{
			ID:    "toolset:" + ts.ID,
			Kind:  "toolset",
			Label: ts.ID,
			Data: map[string]any{
				"description": ts.Description,
				"default":     ts.Default,
				"remoteOnly":  ts.RemoteOnly,
				"icon":        ts.Icon,
				"attributes":  []any{attribute("selection", role, false)},
			},
			Evidence: []extractor.Evidence{{Kind: "file", Source: "pkg/github/tools.go"}},
		})
	}

	for _, t := range r.Tools {
		selection := selectionOf(t)
		tokens, err := estimate(t.Definition)
		if err != nil {
			return extractor.Extraction{}, fmt.Errorf("estimate %s's tokens: %w", t.Name, err)
		}
		var schema any
		if len(t.InputSchema) > 0 {
			_ = json.Unmarshal(t.InputSchema, &schema)
		}
		data := map[string]any{
			"signature":       signature(t.InputSchema),
			"toolset":         t.Toolset,
			"selection":       selection,
			"defaultToolset":  defaultToolsets[t.Toolset],
			"readOnly":        t.ReadOnly,
			"title":           t.Title,
			"description":     t.Description,
			"inputSchema":     schema,
			"hasOutputSchema": t.HasOutputSchema,
			"bytes":           len(t.Definition),
			"tokens":          tokens,
			"availability": map[string]any{
				"byName":          t.ByName,
				"byToolset":       t.ByToolset,
				"defaultReadOnly": t.InDefaultReadOnly,
				"defaultInsiders": t.InDefaultInsiders,
				"appOnly":         t.AppOnly,
			},
			"attributes": toolAttributes(t, selection, tokens),
		}
		if t.Annotations != nil {
			data["annotations"] = t.Annotations
		}
		if len(t.OnlyWith) > 0 || len(t.HiddenBy) > 0 {
			data["featureFlags"] = map[string]any{"onlyWith": orEmpty(t.OnlyWith), "hiddenBy": orEmpty(t.HiddenBy)}
		}
		if len(t.Scopes) > 0 {
			data["scopes"] = t.Scopes
		}
		if t.MinimumProtocolVersion != "" {
			data["minimumProtocolVersion"] = t.MinimumProtocolVersion
		}
		if len(t.Aliases) > 0 {
			data["aliases"] = t.Aliases
		}
		entity := extractor.Entity{ID: "tool:" + t.Name, Kind: "tool", Label: t.Name, Data: data}
		if source, ok := sources[t.Name]; ok {
			entity.Evidence = append(entity.Evidence, extractor.Evidence{Kind: "file", Source: source})
		}
		if _, ok := sources["snap:"+t.Name]; ok {
			entity.Evidence = append(entity.Evidence, extractor.Evidence{Kind: "file", Source: sources["snap:"+t.Name]})
		}
		extraction.Entities = append(extraction.Entities, entity)
		extraction.Relationships = append(extraction.Relationships, extractor.Relationship{
			ID: "contains:" + t.Toolset + ":" + t.Name, Kind: "contains", From: "toolset:" + t.Toolset, To: "tool:" + t.Name,
		})
		for _, flag := range t.OnlyWith {
			extraction.Relationships = append(extraction.Relationships, extractor.Relationship{
				ID: "enables:" + flag + ":" + t.Name, Kind: "enables", From: "feature-flag:" + flag, To: "tool:" + t.Name,
			})
		}
		for _, flag := range t.HiddenBy {
			extraction.Relationships = append(extraction.Relationships, extractor.Relationship{
				ID: "hides:" + flag + ":" + t.Name, Kind: "hides", From: "feature-flag:" + flag, To: "tool:" + t.Name,
			})
		}
	}

	for _, flag := range r.Flags {
		extraction.Entities = append(extraction.Entities, extractor.Entity{
			ID:    "feature-flag:" + flag.Name,
			Kind:  "feature-flag",
			Label: flag.Name,
			Data: map[string]any{
				"insiders":   flag.Insiders,
				"attributes": []any{attribute("insiders", yesNo(flag.Insiders), true)},
			},
			Evidence: []extractor.Evidence{{Kind: "file", Source: "pkg/github/feature_flags.go"}},
		})
	}

	// A selection's tokens are estimated over the definitions a client lists
	// for it, as one text, rather than summed from its tools' estimates: the
	// list is what a model reads, and one estimate keeps one range.
	for _, s := range r.Selections {
		tokens, err := estimate(s.Definitions)
		if err != nil {
			return extractor.Extraction{}, fmt.Errorf("estimate the %s selection's tokens: %w", s.ID, err)
		}
		extraction.Entities = append(extraction.Entities, extractor.Entity{
			ID:    "selection:" + s.ID,
			Kind:  "selection",
			Label: s.Label,
			Data: map[string]any{
				"signature": fmt.Sprintf("%d tools · %s", len(s.Tools), tokensText(tokens)),
				"config":    s.Config,
				"tools":     len(s.Tools),
				"bytes":     len(s.Definitions),
				"tokens":    tokens,
				"toolsets":  s.Toolsets,
			},
		})
		if s.ID == "default" {
			extraction.Metadata["defaultTools"] = len(s.Tools)
			extraction.Metadata["defaultTokens"] = tokens.Estimate
		}
	}
	return extraction, nil
}

// tokensText writes an estimate with the range a real count is expected to
// fall in: "26,348 tokens (24,100–28,900)".
func tokensText(tokens extractor.TokenEstimate) string {
	return fmt.Sprintf("%s tokens (%s–%s)", thousands(tokens.Estimate), thousands(tokens.Low), thousands(tokens.High))
}

func toolAttributes(t tool, selection string, tokens extractor.TokenEstimate) []any {
	value := selection
	switch selection {
	case selectionOptIn:
		if t.ByName {
			value = "opt-in (X-MCP-Tools or toolset)"
		} else {
			value = "opt-in (toolset)"
		}
	case selectionFeatureFlag:
		value = "feature flag: " + strings.Join(t.OnlyWith, ", ")
	}
	access := "write"
	if t.ReadOnly {
		access = "read-only"
	}
	return []any{
		attribute("selection", value, false),
		attribute("access", access, true),
		attribute("size", tokensText(tokens), true),
	}
}

func attribute(name, value string, quiet bool) map[string]any {
	a := map[string]any{"name": name, "value": value}
	if quiet {
		a["quiet"] = true
	}
	return a
}

// signature writes a tool's parameters the way a reader scans them: required
// ones first, then optional ones (marked ?), each alphabetically, with enums as
// unions of their values.
func signature(inputSchema json.RawMessage) string {
	var schema struct {
		Properties map[string]json.RawMessage `json:"properties"`
		Required   []string                   `json:"required"`
	}
	if len(inputSchema) == 0 || json.Unmarshal(inputSchema, &schema) != nil {
		return "()"
	}
	required := map[string]bool{}
	for _, name := range schema.Required {
		required[name] = true
	}
	names := make([]string, 0, len(schema.Properties))
	for name := range schema.Properties {
		names = append(names, name)
	}
	sort.Slice(names, func(i, j int) bool {
		if required[names[i]] != required[names[j]] {
			return required[names[i]]
		}
		return names[i] < names[j]
	})
	params := make([]string, 0, len(names))
	for _, name := range names {
		marker := "?"
		if required[name] {
			marker = ""
		}
		params = append(params, name+marker+": "+typeOf(schema.Properties[name]))
	}
	return "(" + strings.Join(params, ", ") + ")"
}

func typeOf(raw json.RawMessage) string {
	var s struct {
		Type  any               `json:"type"`
		Enum  []json.RawMessage `json:"enum"`
		Items json.RawMessage   `json:"items"`
		AnyOf []json.RawMessage `json:"anyOf"`
		OneOf []json.RawMessage `json:"oneOf"`
	}
	if json.Unmarshal(raw, &s) != nil {
		return "unknown"
	}
	if len(s.Enum) > 0 {
		values := make([]string, len(s.Enum))
		for i, v := range s.Enum {
			values[i] = string(v)
		}
		return strings.Join(values, " | ")
	}
	if alternatives := append(s.AnyOf, s.OneOf...); len(alternatives) > 0 {
		types := make([]string, len(alternatives))
		for i, alt := range alternatives {
			types[i] = typeOf(alt)
		}
		return strings.Join(types, " | ")
	}
	switch t := s.Type.(type) {
	case string:
		if t == "array" {
			item := "unknown"
			if len(s.Items) > 0 {
				item = typeOf(s.Items)
			}
			if strings.Contains(item, " ") {
				item = "(" + item + ")"
			}
			return item + "[]"
		}
		return t
	case []any:
		types := make([]string, 0, len(t))
		for _, v := range t {
			types = append(types, fmt.Sprint(v))
		}
		return strings.Join(types, " | ")
	}
	return "unknown"
}

var toolNamePattern = regexp.MustCompile(`Name:\s+"([a-z0-9_]+)"`)

// toolSources maps each tool name to the file that names it, and
// "snap:<name>" to its schema snapshot, for evidence.
func toolSources(root string, files []string) map[string]string {
	sources := map[string]string{}
	for _, file := range files {
		switch {
		case strings.HasPrefix(file, "pkg/github/__toolsnaps__/") && strings.HasSuffix(file, ".snap"):
			name := strings.TrimSuffix(filepath.Base(file), ".snap")
			sources["snap:"+name] = file
		case strings.HasPrefix(file, "pkg/github/") && strings.HasSuffix(file, ".go") && !strings.HasSuffix(file, "_test.go"):
			text, err := os.ReadFile(filepath.Join(root, file))
			if err != nil {
				continue
			}
			for _, match := range toolNamePattern.FindAllSubmatch(text, -1) {
				name := string(match[1])
				if _, seen := sources[name]; !seen {
					sources[name] = file
				}
			}
		}
	}
	return sources
}

func thousands(n int64) string {
	s := fmt.Sprint(n)
	for i := len(s) - 3; i > 0; i -= 3 {
		s = s[:i] + "," + s[i:]
	}
	return s
}

func yesNo(b bool) string {
	if b {
		return "yes"
	}
	return "no"
}

func orEmpty(values []string) []string {
	if values == nil {
		return []string{}
	}
	return values
}
