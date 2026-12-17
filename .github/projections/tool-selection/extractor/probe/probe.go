//go:build ignore

// Command probe reports how github-mcp-server selects its tools. The
// tool-selection extractor compiles it inside the examined revision's module
// (with go run -overlay), so it reads that revision's own registry rather than
// parsing source. It asks the inventory which tools each configuration
// enables, so it keeps working however a revision implements selection.
package main

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"reflect"
	"slices"
	"sort"

	"github.com/github/github-mcp-server/v2/pkg/github"
	"github.com/github/github-mcp-server/v2/pkg/inventory"
)

type toolsetFact struct {
	ID          string `json:"id"`
	Description string `json:"description"`
	Default     bool   `json:"default"`
	RemoteOnly  bool   `json:"remoteOnly"`
	Icon        string `json:"icon,omitempty"`
}

type toolFact struct {
	Name                   string          `json:"name"`
	Toolset                string          `json:"toolset"`
	Title                  string          `json:"title,omitempty"`
	Description            string          `json:"description"`
	ReadOnly               bool            `json:"readOnly"`
	Annotations            json.RawMessage `json:"annotations,omitempty"`
	InputSchema            json.RawMessage `json:"inputSchema,omitempty"`
	HasOutputSchema        bool            `json:"hasOutputSchema"`
	Definition             string          `json:"definition"`
	InDefault              bool            `json:"inDefault"`
	InDefaultReadOnly      bool            `json:"inDefaultReadOnly"`
	InDefaultInsiders      bool            `json:"inDefaultInsiders"`
	InAll                  bool            `json:"inAll"`
	ByName                 bool            `json:"byName"`
	ByToolset              bool            `json:"byToolset"`
	OnlyWith               []string        `json:"onlyWith,omitempty"`
	HiddenBy               []string        `json:"hiddenBy,omitempty"`
	AppOnly                bool            `json:"appOnly"`
	Scopes                 []string        `json:"scopes,omitempty"`
	MinimumProtocolVersion string          `json:"minimumProtocolVersion,omitempty"`
	Aliases                []string        `json:"aliases,omitempty"`
}

// selectionFact is one configuration's selection. Definitions is the JSON
// array of its tools' definitions, as a client lists them.
type selectionFact struct {
	ID          string   `json:"id"`
	Label       string   `json:"label"`
	Config      string   `json:"config"`
	Tools       []string `json:"tools"`
	Definitions string   `json:"definitions"`
	Toolsets    []string `json:"toolsets"`
}

type flagFact struct {
	Name     string `json:"name"`
	Insiders bool   `json:"insiders"`
}

type report struct {
	Toolsets   []toolsetFact   `json:"toolsets"`
	Tools      []toolFact      `json:"tools"`
	Selections []selectionFact `json:"selections"`
	Flags      []flagFact      `json:"flags"`
}

func translate(_ string, fallback string) string { return fallback }

func checker(flags ...string) inventory.FeatureFlagChecker {
	return func(_ context.Context, flag string) (bool, error) {
		return slices.Contains(flags, flag), nil
	}
}

type config struct {
	toolsets []string
	tools    []string
	readOnly bool
	flags    []string
}

func available(c config) []inventory.ServerTool {
	b := github.NewInventory(translate).
		WithToolsets(c.toolsets).
		WithReadOnly(c.readOnly).
		WithFeatureChecker(checker(c.flags...))
	if c.tools != nil {
		b = b.WithTools(c.tools)
	}
	inv, err := b.Build()
	if err != nil {
		fail(err)
	}
	return inv.AvailableTools(context.Background())
}

func names(tools []inventory.ServerTool) map[string]bool {
	set := make(map[string]bool, len(tools))
	for _, tool := range tools {
		set[tool.Tool.Name] = true
	}
	return set
}

func definition(tool inventory.ServerTool) string {
	encoded, err := json.Marshal(tool.Tool)
	if err != nil {
		fail(fmt.Errorf("marshal %s: %w", tool.Tool.Name, err))
	}
	return string(encoded)
}

func raw(value any) json.RawMessage {
	if value == nil || (reflect.ValueOf(value).Kind() == reflect.Pointer && reflect.ValueOf(value).IsNil()) {
		return nil
	}
	encoded, err := json.Marshal(value)
	if err != nil {
		fail(err)
	}
	if string(encoded) == "null" {
		return nil
	}
	return encoded
}

// optionalField reads a ServerTool field that only some revisions declare.
func optionalField(tool inventory.ServerTool, path ...string) reflect.Value {
	value := reflect.ValueOf(tool)
	for _, name := range path {
		if value.Kind() != reflect.Struct {
			return reflect.Value{}
		}
		value = value.FieldByName(name)
		if !value.IsValid() {
			return reflect.Value{}
		}
	}
	return value
}

func appOnly(tool inventory.ServerTool) bool {
	ui, ok := tool.Tool.Meta["ui"].(map[string]any)
	if !ok {
		return false
	}
	var visibility []string
	switch v := ui["visibility"].(type) {
	case []string:
		visibility = v
	case []any:
		for _, item := range v {
			if s, ok := item.(string); ok {
				visibility = append(visibility, s)
			}
		}
	}
	return len(visibility) > 0 && !slices.Contains(visibility, "model")
}

func selection(id, label, cfg string, tools []inventory.ServerTool) selectionFact {
	fact := selectionFact{ID: id, Label: label, Config: cfg, Tools: []string{}, Toolsets: []string{}}
	sorted := slices.Clone(tools)
	sort.Slice(sorted, func(i, j int) bool { return sorted[i].Tool.Name < sorted[j].Tool.Name })
	toolsets := map[string]bool{}
	definitions := make([]any, 0, len(sorted))
	for _, tool := range sorted {
		fact.Tools = append(fact.Tools, tool.Tool.Name)
		definitions = append(definitions, tool.Tool)
		toolsets[string(tool.Toolset.ID)] = true
	}
	for id := range toolsets {
		fact.Toolsets = append(fact.Toolsets, id)
	}
	sort.Strings(fact.Toolsets)
	encoded, err := json.Marshal(definitions)
	if err != nil {
		fail(fmt.Errorf("marshal selection %s: %w", id, err))
	}
	fact.Definitions = string(encoded)
	return fact
}

func main() {
	flags := slices.Clone(github.AllowedFeatureFlags)
	sort.Strings(flags)
	insiders := slices.Clone(github.InsidersFeatureFlags)

	defaults := available(config{toolsets: nil})
	defaultsReadOnly := available(config{toolsets: nil, readOnly: true})
	defaultsInsiders := available(config{toolsets: nil, flags: insiders})
	all := available(config{toolsets: []string{"all"}})
	allReadOnly := available(config{toolsets: []string{"all"}, readOnly: true})
	allInsiders := available(config{toolsets: []string{"all"}, flags: insiders})

	inDefault, inDefaultReadOnly, inDefaultInsiders, inAll := names(defaults), names(defaultsReadOnly), names(defaultsInsiders), names(all)

	// The definition each tool name lists with: the stock variant, else the
	// first feature flag (in name order) that makes the name available.
	listed := map[string]inventory.ServerTool{}
	enabler := map[string][]string{}
	for _, tool := range all {
		listed[tool.Tool.Name] = tool
	}
	withFlag := map[string]map[string]bool{}
	for _, flag := range flags {
		tools := available(config{toolsets: []string{"all"}, flags: []string{flag}})
		withFlag[flag] = names(tools)
		for _, tool := range tools {
			if _, ok := listed[tool.Tool.Name]; !ok {
				listed[tool.Tool.Name] = tool
				enabler[tool.Tool.Name] = []string{flag}
			}
		}
	}
	for _, tool := range allInsiders {
		if _, ok := listed[tool.Tool.Name]; !ok {
			listed[tool.Tool.Name] = tool
			enabler[tool.Tool.Name] = insiders
		}
	}

	aliases := map[string][]string{}
	for alias, canonical := range github.DeprecatedToolAliases {
		aliases[canonical] = append(aliases[canonical], alias)
	}

	toolsets := map[string]toolsetFact{}
	for _, tool := range github.AllTools(translate) {
		meta := tool.Toolset
		toolsets[string(meta.ID)] = toolsetFact{ID: string(meta.ID), Description: meta.Description, Default: meta.Default, Icon: meta.Icon}
	}
	for _, meta := range github.RemoteOnlyToolsets() {
		toolsets[string(meta.ID)] = toolsetFact{ID: string(meta.ID), Description: meta.Description, Default: meta.Default, Icon: meta.Icon, RemoteOnly: true}
	}

	var out report
	for _, id := range sortedKeys(toolsets) {
		out.Toolsets = append(out.Toolsets, toolsets[id])
	}

	for _, name := range sortedKeys(listed) {
		tool := listed[name]
		fact := toolFact{
			Name:              name,
			Toolset:           string(tool.Toolset.ID),
			Description:       tool.Tool.Description,
			ReadOnly:          tool.IsReadOnly(),
			Annotations:       raw(tool.Tool.Annotations),
			InputSchema:       raw(tool.Tool.InputSchema),
			HasOutputSchema:   raw(tool.Tool.OutputSchema) != nil,
			Definition:        definition(tool),
			InDefault:         inDefault[name],
			InDefaultReadOnly: inDefaultReadOnly[name],
			InDefaultInsiders: inDefaultInsiders[name],
			InAll:             inAll[name],
			AppOnly:           appOnly(tool),
			Aliases:           aliases[name],
		}
		if tool.Tool.Annotations != nil {
			fact.Title = tool.Tool.Annotations.Title
		}
		sort.Strings(fact.Aliases)
		for _, flag := range flags {
			switch {
			case !inAll[name] && withFlag[flag][name]:
				fact.OnlyWith = append(fact.OnlyWith, flag)
			case inAll[name] && !withFlag[flag][name]:
				fact.HiddenBy = append(fact.HiddenBy, flag)
			}
		}
		if !inAll[name] && len(fact.OnlyWith) == 0 {
			fact.OnlyWith = enabler[name]
		}
		probeFlags := enabler[name]
		fact.ByName = names(available(config{toolsets: []string{}, tools: []string{name}, flags: probeFlags}))[name]
		fact.ByToolset = names(available(config{toolsets: []string{fact.Toolset}, flags: probeFlags}))[name]
		if scopes := optionalField(tool, "ScopeAccess", "Scopes"); scopes.IsValid() && scopes.Kind() == reflect.Slice {
			for i := 0; i < scopes.Len(); i++ {
				fact.Scopes = append(fact.Scopes, scopes.Index(i).String())
			}
			sort.Strings(fact.Scopes)
		}
		if version := optionalField(tool, "MinimumProtocolVersion"); version.IsValid() && version.Kind() == reflect.String {
			fact.MinimumProtocolVersion = version.String()
		}
		out.Tools = append(out.Tools, fact)
	}

	out.Selections = []selectionFact{
		selection("default", "Default", "--toolsets=default", defaults),
		selection("default-read-only", "Default, read-only", "--read-only", defaultsReadOnly),
		selection("default-insiders", "Default, insiders", "--insiders", defaultsInsiders),
		selection("all", "All toolsets", "--toolsets=all", all),
		selection("all-read-only", "All toolsets, read-only", "--toolsets=all --read-only", allReadOnly),
	}

	for _, flag := range flags {
		out.Flags = append(out.Flags, flagFact{Name: flag, Insiders: slices.Contains(insiders, flag)})
	}

	encoder := json.NewEncoder(os.Stdout)
	if err := encoder.Encode(out); err != nil {
		fail(err)
	}
}

func sortedKeys[V any](m map[string]V) []string {
	keys := make([]string, 0, len(m))
	for key := range m {
		keys = append(keys, key)
	}
	sort.Strings(keys)
	return keys
}

func fail(err error) {
	fmt.Fprintln(os.Stderr, "probe:", err)
	os.Exit(1)
}
