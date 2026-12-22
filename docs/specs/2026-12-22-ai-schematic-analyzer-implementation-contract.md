# DTIT AI Schematic Analyzer — Implementation Contract

**Project:** DTIT BoardRipper  
**Target branch:** `feature/ai-schematic-analyzer`  
**Baseline commit:** `f3449513e738bb02527a7359610ce3d8a7dc14fc`  
**Status:** P0 architecture and integration contract  
**Date:** 2026-12-22

## 1. Objective

Add an AI-assisted schematic analysis capability to DTIT BoardRipper while preserving all existing boardview parsing, rendering, PDF viewing, lookup, and backend-free build behavior.

The analyzer must connect evidence from:
- The currently loaded BoardView (`BoardData`, parts, pins, nets).
- The currently opened schematic PDF and its extracted text / page geometry.
- Optional OCR output for scanned or text-deficient pages.
- A deterministic circuit graph built from extracted and verified schematic evidence.
- AI-generated explanations that are constrained by the evidence graph.

The feature must not claim electrical connectivity solely because two labels look similar or appear on the same page.

## 2. Existing integration points verified in source

| Existing path | Current responsibility | Integration rule |
|---|---|---|
| `src/frontend/src/parsers/types.ts` | BoardView types including `Part`, `Pin`, `Net`, `BoardData` | Consume existing types; do not replace or fork them. |
| `src/frontend/src/store/pdf-store.ts` | PDF document lifecycle, text extraction, merged-line search and lookup | Reuse the existing open-document text cache and page coordinates. Do not add a duplicate full-document extraction pass. |
| `src/frontend/src/panels/PdfViewerPanel.tsx` | PDF viewing, navigation, highlighting and linked interactions | Add analyzer navigation through existing PDF state/actions; avoid duplicating the PDF renderer. |
| `src/frontend/src/renderer/BoardRenderer.ts` | Board rendering and board-to-PDF lookup | Use existing board selection and focus mechanisms for synchronized navigation. |
| `src/backend/mcpserver/tools_live.go` | Live MCP tools for open board/PDF context | Extend only where an existing tool cannot expose the required evidence safely. |
| `docs/specs/2026-06-23-heuristic-component-net-lookup-design.md` | Existing component/net occurrence scoring design | Preserve and reuse its context-aware lookup approach. |

The repository contains both backend-enabled and backend-free frontend build modes. The analyzer's core document parsing and evidence display must remain usable in backend-free mode; AI-provider features must degrade gracefully when no backend/provider is configured.

## 3. Non-negotiable engineering constraints

1. Do not regress any supported BoardView parser or renderer.
2. Do not duplicate PDF document loading or the existing text extraction cache.
3. Do not modify existing plain PDF search semantics.
4. Keep native PDF text extraction as the first extraction path.
5. OCR is a fallback for scanned pages or pages with insufficient native text; OCR results must be marked as OCR-derived.
6. AI/LLM output is not an authority for pin-to-net connectivity.
7. Connectivity must be supported by deterministic extraction evidence, with explicit uncertainty.
8. Preserve page number, page coordinate, source text, extraction method, and mapping provenance for every finding.
9. Never convert a candidate match into a verified connection without adequate evidence or technician confirmation.
10. No network call, API key, or AI provider is required for opening a board or PDF.
11. Keep existing BoardRipper features and build modes operational.
12. Respect the repository's AGPL-3.0 license and third-party notices.

## 4. Evidence model

Every extracted or linked fact must carry an evidence status:

- **verified** — supported by explicit source evidence and deterministic rules.
- **strong_match** — multiple independent signals agree, but a human confirmation may still be needed.
- **candidate** — plausible association; not safe to treat as connectivity.
- **unknown** — evidence is absent, conflicting, or insufficient.
- **manual_confirmed** — explicitly confirmed by the technician; retain who/when if identity is available.

Confidence is a ranking aid, not a calibrated probability. UI and reports must show the evidence status and source, not just a percentage.

Evidence records should retain:
- Source document identity and page index (0-based internally; 1-based in UI).
- Bounding box / text item references where available.
- Original extracted text and normalized token.
- Extraction method: native PDF text, OCR, board data, or manual.
- Component reference, pin identifier, net label, and mapping status where applicable.
- Any rule or user correction that produced the association.

## 5. Proposed subsystem boundaries

Names are proposals; confirm repository conventions before adding files.

### Frontend domain types
- Schematic document/session identity.
- Page text spans and bounding boxes.
- Schematic component references and pin labels.
- Net-label and cross-sheet reference candidates.
- Evidence records and status.
- Circuit graph nodes / edges.
- Board-to-schematic link results.
- Analysis and diagnostic result records.

### Extraction and normalization
- Reuse PDF text items already extracted by `pdf-store.ts`.
- Normalize whitespace and identifiers without losing original source strings.
- Detect component designators (for example U, Q, R, C, L, D, J, F, PQ, PR, PC) using configurable, testable rules.
- Preserve pin-number tokens, pin names, rail labels, and page coordinates.
- Use OCR only as a fallback and keep OCR output separate from native text evidence.
- Detect cross-page labels as references/candidates until continuity is established.

### Circuit graph
Represent components, pins, nets, junctions, and cross-sheet references as distinct entities. An edge must record the evidence that supports it. Do not infer a wire connection from proximity alone. Distinguish:
- Explicit wire/junction continuity.
- Repeated named net labels under a documented sheet/global scope.
- Component pin labels.
- Unresolved or ambiguous crossings.
- Candidate links requiring review.

### Board-to-schematic linker
Match BoardView component references and net names to schematic candidates. Use the existing context-aware lookup design and current PDF page geometry. Return all candidates with evidence; rank the best candidate without discarding alternatives.

### Analysis and AI
Use deterministic graph queries for electrical topology and power-domain membership. AI may summarize verified facts, explain candidate interpretations, and suggest diagnostic measurements. It must:
- Cite the graph/evidence record and schematic page for every claim.
- Separate facts from hypotheses.
- State when evidence is missing.
- Never fabricate pin functions, voltages, or component connectivity.
- Avoid declaring a fault confirmed without measured technician evidence.

## 6. User experience target

Add an **AI Schematic Analyzer** entry using existing menu/panel conventions.

Initial panel sections:
1. Overview — document status, board link status, extraction coverage, unresolved evidence.
2. Schematic Map — page index and detected circuit blocks.
3. Component Analysis — component reference, pins, connected nets, evidence.
4. Power Analysis — rail candidates, source / switching stages / loads only where supported.
5. AI Diagnosis — symptom-driven hypotheses, evidence citations, and confirmatory measurements.

Navigation should be synchronized:
- Selecting a component in BoardView can focus the best schematic occurrence.
- Selecting a schematic component can focus the matching BoardView part when a unique match exists.
- Ambiguous matches must show candidates and must not silently focus an arbitrary part.
- Selecting a net should use existing net focus and PDF lookup mechanisms.

## 7. Implementation phases and exit gates

### P0 — Compatibility and baseline
- Verify repository scripts, test conventions, build modes, and current source APIs.
- Record baseline test/build results where an executable environment is available.
- Add this implementation contract.
- Exit: integration points and constraints reviewed; no existing source behavior changed.

### P1 — Extraction model and native text adapter
- Add typed schematic evidence structures.
- Adapt cached PDF text items into page-scoped schematic spans.
- Add normalization and deterministic designator / rail token detection.
- Add unit tests for split text runs, page indexing, and duplicate occurrences.
- Exit: native text adapter works without a second PDF extraction pass.

### P2 — Circuit graph
- Build graph entities from explicit extracted evidence.
- Keep wire continuity, label references, and uncertain links separate.
- Add graph consistency and ambiguity tests.
- Exit: no unsupported connectivity edges.

### P3 — Board/Schematic linker
- Link BoardView parts, pins, and nets to schematic candidates.
- Reuse existing lookup scoring and page navigation.
- Add ambiguous and duplicate-reference tests.
- Exit: candidates and evidence are inspectable and stable.

### P4 — Deterministic circuit analysis
- Add power-domain / rail traversal and component neighborhood queries.
- Require evidence-backed topology.
- Exit: analysis outputs cite graph entities and source pages.

### P5 — AI explanation and diagnosis
- Add provider boundary and structured request/response schema.
- Keep provider credentials and network calls outside frontend-only mode.
- Require evidence IDs in responses and validate claims against available evidence.
- Exit: unsupported claims are rejected or explicitly marked as hypotheses.

### P6 — UI integration
- Add analyzer panel and synchronized BoardView/PDF navigation.
- Add loading, empty, unsupported, ambiguous, and error states.
- Preserve existing panels and keyboard workflows.
- Exit: feature is usable without disrupting existing viewer workflows.

### P7 — Validation and Windows packaging
- Run focused unit tests, existing parser tests, frontend typecheck/lint, backend tests, and relevant Playwright tests.
- Build backend-free and backend-enabled targets.
- Validate Windows 10/11 packaging in a Windows-capable environment.
- Publish a user manual and release notes.
- Exit: attach actual test/build evidence; do not mark unsupported environments as passed.

## 8. Required test matrix

- Existing parser regression suite for all supported formats.
- Existing PDF open, text extraction, search, navigation, and highlight tests.
- Native text split across adjacent PDF text items.
- Same component reference appearing in symbol, BOM, index, and title block.
- Duplicate component references and ambiguous board mappings.
- Net labels repeated across pages with unresolved scope.
- Crossings without junction evidence.
- OCR-derived evidence kept distinct from native text.
- Backend-free mode with no provider configured.
- Backend-enabled mode with provider unavailable / timeout / malformed response.
- AI response containing unsupported connectivity or fabricated pin data.
- Windows 10 and Windows 11 launch and file-open smoke tests.

## 9. Delivery and reporting rules

For every phase, report:
- Files added or changed.
- Exact commit SHA and branch.
- Tests actually run and their results.
- Known limitations and unresolved risks.
- The next user action, only when user action is genuinely required.

Do not claim implementation, test, or packaging completion unless the corresponding operation was actually performed and its result inspected.
