# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

### Added
### Changed
### Deprecated
### Removed
### Fixed
### Security

## [1.10.0] - 2026-12-20
### Added
- percentage widths in table headings such as `Description {60%}` for Markdown preview and DOCX export, with automatic sizing for tables without width attributes
- `md2gost.tables.editor.saveColumnWidths` to save resized columns in all `.g.md` tables by default, only in tables with existing widths, or never
- fixed column widths in the DOCX viewer and DOCX-to-`.g.md` conversion for tables with a fixed grid
- percentage image dimensions such as `{60%}`, `{x60%}`, and `{60%x300}` in Markdown preview and export
- per-section margins in millimeters with `!!section margin`, inheritance for unspecified sides, and `margin default` to restore the standard margins
- completion and hover help for heading attributes, built-in `fmt` values, and section margins
### Changed
- update the report-writing skill and chat guide with examples of column widths, image sizes, and section margins
### Fixed
- start the table of contents on a new page without duplicating an existing page break
- align table-of-contents page numbers with the section margins and prevent LibreOffice from clipping them

## [1.9.0] - 2026-12-09
### Added
- `!!rule pages offset` to adjust the `[!pages]` counter in body text and headers or footers when external DOCX or PDF inserts change the final page count, with editor completion and PDF export through Word and LibreOffice

## [1.8.2] - 2026-12-07
### Changed
- update the report-writing skill and chat guide with guidance on preserving the author's style and rereading the instructions before the final editorial pass
- expand the skill reference with heading attribute examples, page and element counters, supported HTML entities, and a complete list of `!!rule` settings
### Fixed
- sort numbers within grouped source references in ascending order
- limit whitespace in syntax highlighting of references, counters, and directives to ordinary spaces
- correct the documented default marker for unordered lists and the unit for Admonition icon size

## [1.8.1] - 2026-12-01
### Added
- separate `!!rule typography nbsp dashes` and `!!rule typography nbsp hyphens` controls for non-breaking spaces before dashes and non-breaking hyphens inside words and identifiers
- HTML entity completion after `&` in `.g.md` files, with common entities listed first
### Changed
- use VS Code-style numeric suffixes such as `image-1.png` when replacing a pasted image
- disable spelling and grammar checks in Word listing styles
### Fixed
- preserve appendix headings, letter numbering, and references after a bibliography spanning multiple paragraphs

## [1.8.0] - 2026-11-30
### Added
- heading attributes for standalone structural sections, exclusion from the table of contents, and explicit formats for all built-in sections
- custom introductory paragraphs for terms and abbreviations sections
### Changed
- update the report-writing skill with a final editorial pass, relative paths and reference ranges, and source rules for practical reports
### Fixed
- suppress automatic hyphenation in code listings when `!!rule hyphenation` is enabled
- restore bibliography indentation, with the number and entry start aligned on the first line and wrapped lines at the left margin
- wrap pasted image destinations with spaces and preserve empty image destinations when expanding Markdown templates

## [1.7.2] - 2026-11-27
### Fixed
- left-align table-of-contents entries and reserve room for dotted leaders and page numbers when long headings wrap

## [1.7.1] - 2026-11-27
### Changed
- make a brief practical-work report the default in `md2gost-report` when the report type is unspecified
- clarify how the report skill handles requested example results and describes limitations that affect the findings
- create DOCX and PDF reports only on explicit request, with visual review on request or when a layout fix requires it
### Fixed
- preserve spacing after tables and around display formulas, using the larger configured gap at a shared boundary
- apply spacing before untitled listings, including consecutive listings and those with syntax highlighting
- remove the empty caption paragraph above captionless tables

## [1.7.0] - 2026-11-22
### Added
- DOCX/PDF export through LibreOffice on Windows and Linux, office engine selection, and Docker support; macOS integration is untested
- a DOCX viewer in VS Code that works without Word or LibreOffice
- DOCX-to-`.g.md` conversion with image extraction, plus document inspection through CLI and API
- the `md2gost-report` skill for writing reports, standalone instructions for chat, and CLI version/skill metadata options
- typed relative references `[i#]`, `[t#]`, `[c#]`, and `[f#]` for images, tables, listings, and formulas
- formatting rules for fonts, caption alignment, listing line spacing, hyperlink appearance, and non-breaking spaces
- section aliases `СОДЕРЖАНИЕ` and `СПИСОК ЛИТЕРАТУРЫ`, and heading escapes such as `# \РЕФЕРАТ` to disable special section handling
### Changed
- set default spacing after body paragraphs to 0 pt and left-align table captions; inline monospace text shares the listing font, Courier New by default
- warn instead of failing when images are missing; keep empty captions unnumbered and omit the dash from number-only captions
- align Markdown table cell contents according to column alignment by default, configurable through `md2gost.tables.alignCellContents`
- replace `MDRenderConfig.useLibreOffice` with `engine` and rename `MDRenderError.powershellLog` to `officeLog`
### Fixed
- heading and element numbering, including references in headings, manually numbered sections at any heading level, and appendices
- preserve code and its indentation during formatting, including fenced blocks inside lists and inline code
- comment removal, escaped Markdown, caption formatting, adjacent document inserts, and output directories containing dots
- formula export with Cyrillic text and mathematical symbols, and formula warning line numbers
- table widths, section headers/footers, unwanted blank pages, and table/listing continuations across pages
- table-of-contents layout and PDF links when combining documents
- office error messages and access to generated DOCX files after postprocessing failures

## [1.6.1] - 2026-10-10
### Fixed
- allow pasting image into image tag with empty url

## [1.6.0] - 2026-10-01
### Added
- LaTeX formula support: inline `$…$` and display `$$…$$` formulas export as editable Office Math (OMML), with identifiers, automatic and manual numbering, formula references, `[!formulas]`, preview placeholders, and configurable `!!rule formula spacing before|after` offsets
- configurable `!!header` and `!!footer` blocks with text, Markdown tables, alignment, editor IntelliSense, and enhanced Markdown preview
- text var `[!page]` for current page
- unit and integration tests for Markdown parsing, enrichment, numbering, DOCX serialization, and utility functions
- Admonition blocks (`:::note`, `:::info`, `:::tip`, `:::warning`, and `:::danger`) with optional titles and attributes
- `!!rule admonition` directives to configure block spacing, indentation, padding, colours, left border, icons, and default titles
- Admonition support in editor completion, diagnostics, hover help, syntax highlighting, and enhanced Markdown preview
- source-line tracking for parsed Markdown nodes, so parser and conversion warnings and errors identify their originating line
- render warnings with a `Line N:` prefix are highlighted in the editor and shown in the Problems panel; affected diagnostics are cleared as the document is edited
- Markdown file includes (`!!(file.md){...}`) with nested includes, inherited typed variables, `{{variable.path}}` substitution, default values `{{name || "Empty name"}}` and `{{name ?? "No name"}}`, relative-path rewriting, npm API root variables, editor completion, highlighting, and preview
- template conditions (`{{#if ...}}`), loops (`{{#for ... in ...}}`), arithmetic, comparison and logical expressions, and whitespace-trimming markers for expressions and Markdown includes
- template execution limits through `MDRenderConfig.templateOptions` and VS Code settings for total loop iterations and include depth
- paste a clipboard image onto an existing Markdown image to create a numbered replacement file and update its path
- automatic non-breaking spaces for short words, element references, initials, dates, standards, addresses, and numbers with units
### Changed
- reject output file extensions that do not match the selected render format
### Deprecated
### Removed
### Fixed
- preserve table-of-contents links when PDF inserts precede the table of contents
- fix the ESM package entry point and asset directory resolution
- fix test compilation producing declarations instead of executable JavaScript
- prevent conflicting output paths from overwriting or deleting rendered PDF files
- escape document metadata before writing it to DOCX XML
- preserve leading and trailing whitespace in fenced code blocks
- align code highlighting with the VS Code Light+ palette and cover nested Prism tokens
- preserve disabled page numbering across section breaks
- report successful completion only after render errors have been checked
- avoid showing a successful render notification after PowerShell, VBA, or PDF errors
- fix macros on non-Russian system locales
- fix trailing commas parsing by using JSONC for parsing doc and include dictionary
- limit special section detection to H1
- fix inline fenced code handling
- fix table continuation title insertion
### Security
- escape serialized table data embedded into the table editor webview
- open rendered files without passing their paths through a command shell
- update `image-size`, `docx`, and the transitive `nanoid` dependency to patched versions

## [1.5.1] - 2026-09-18
### Fixed
* expand tables to fill the width of landscape sections
* fix macros for paths containing UTF-8 characters
* switch Word to Print Layout view before processing pagination

## [1.5.0] - 2026-09-11
### Added
- support docx/pdf file drop into editor (`editor.dropIntoEditor.enabled` user setting must be set to `true`)
- table editor: add new row when "tab" in last cell
- auto-replace hyphens with Unicode non-breaking hyphens (`\u2011`) to prevent mid-word text wrapping between letters and numbers.
- CLI options for configuring or disabling the file boundary check (`--check-files-inside <path>` and `-x, --allow-files-outside`)
### Changed
- Replaced the `allowExternalFiles` API option with `checkFilesIsInsidePath`, added symlink-safe path containment.
### Fixed
- table editor: fix ``` `code` ``` blocks chars replacment

## [1.4.1] - 2026-09-07
### Fixed
- fix bug with image size (rem dev code from prev release)

## [1.4.0] - 2026-09-06
### Added
- totalPagesOffset property of Doc to modify TOTAL_PAGES field value (`!!rule` isn't implemented yet)
- make render process cancellable
- add `userInput` error code to `MDRenderError`
- add `abortSignal` property to `MDRenderConfig`
- add `allowExternalFiles` property to `MDRenderConfig`
- support page orientation (`landscape`/`portrait`) and disable numbering (`unpaged`) in `!!section` directive
### Changed
- `!!section` directive now accepts multiple optional parameters in any order (orientation and numbering)
### Fixed
- fix typos in readme
- fix `<br>` display in image title in preview

## [1.3.2] - 2026-07-12
### Added
* **Directory Output Support**: `renderMarkdown` now accepts directory paths for `config.output`, auto-generating the filename from the input file with the correct extension (`.pdf`/`.docx`).
### Fixed
* Fixed a bug where intermediate `.docx` path was returned even when `removeIntermediateDocx` was active.

## [1.3.1] - 2026-07-09
### Fixed
- assert that macros are enabled for pdf output format
- fix import in CLI

## [1.3.0] - 2026-07-09
### Added
- NPM package support alongside the existing VS Code extension (dual distribution).
- Command Line Interface (CLI) powered by `commander`.

## [1.2.2] - 2026-05-27
### Changed
- allow simple list in "СПИСОК ИСПОЛЬЗОВАННЫХ ИСТОЧНИКОВ"
### Fixed
- fix macros on non-Russian system locales
- add count of appendices in "РЕФЕРАТ"

## [1.2.1] - 2026-05-23
### Fixed
- fix link parsing
- fix sources list parsing
- fix macros for large docs
- fix AutoListingContinuation
- fix count of elements in "РЕФЕРАТ"
- keep table and code caption styles in continuations

## [1.2.0] - 2026-05-21
### Added
- support Appendix section
- new rules to configure styles
- support multiline markdown comments
- `md2gost.completion.tableSeparator` and `md2gost.completion.listItem` options to toggle text suggestions
- `md2gost.render.removeIntermediateDocx` option to clean up temporary DOCX file after PDF generation
### Changed
- rename option `md2gost.ui.enhancedMarkdownPreview` to `md2gost.ui.enhancedPreview`
- rename option `md2gost.ui.disableHighlighting` to `md2gost.ui.enhancedHighlighting`
### Fixed
- support for triple-backtick (```) blocks in paragraph text
- AutoTableContinuation: dont left single row at page
- fix formatter: skip text inside triple-backtick (```) blocks
- fix formatter: keep em dashes inside "СПИСОК ИСПОЛЬЗОВАННЫХ ИСТОЧНИКОВ"
- fix list formatting
- fix json parsing in rendering to PDF
- fix macros on non-Russian system locales
- fix custom md syntax highlighting

## [1.1.1] - 2026-05-10
### Fixed
- fix titles in Markdown preview

## [1.1.0] - 2026-05-09
### Added
- new rules to configure styles
- echance Markdown preview to support custom syntax
- show warnings for uncorrect rules
- add "open readme" button
### Fixed
- fix render of section without page numbers
- enable table editor for all md files

## [1.0.3] - 2026-04-26
### Added
- html codes: `&laquo; &raquo; &lsaquo; &rsaquo;` for `« » ‹ ›`
### Fixed
- fix quote replacement for non‑ASCII characters and punctuation after closing quotes
- add missing intellisense
- fix AutoListingContinuation

## [1.0.1] - 2026-04-26
### Fixed
- convert `&Star;` to `*`

## [1.0.0] - 2026-04-26
### Added
- intellisense (CompletionItem, InlineCompletionItem, Hover, InlayHints)
- formatter
- table editor
- html codes for ~60 symbol (e.g. `&pi;` to `π`)
- add AutoTableContinuation
- feature: sources list
- allow pdf in doc include
### Changed
- rule `backtick_mono`: `off` - no style now, added `italic` option instead
### Fixed
- fix one-column table parsing
- allow table title without newline
- signicantly speed up vba macros (up to 20 times)
- fix (allow) svg images
- fix metadata changes lost

## [0.7.0] - 2026-04-07
### Added
- convert `&Star;` to `*`
- table columns alignment with colon
- parse ``` `abc` ``` as monotext, render as italic if backtick_mono is off (default)
- new rule: `!!rule backtick_mono <off/on/outline>`
- new rule: `!!rule numbering lazy <off/on>`
### Fixed
- fix disappearing stars due to text style parsing
- fix list indent when >= 10 items
- fix quotes replacing ("a "b" c": «a »b« c» to «a «b» c»)
- fix docx include when not in the beginning
- fix `<br>` duplication

## [0.6.1] - 2026-03-10
### Added
- show what's new page on update

## [0.6.0] - 2026-03-07
### Added
- autonumbering by `[#]`, `[ref_id]`
- refs by `[ref_id]` - allowed chars: a-z A-Z а-я А-Я ёЁ _ 0-9
- text vars `[!pages]` `[!imgs]` `[!tables]` `[!codes]` `[!sources]`
- new rules: `!!rule numbering sections <on/off>` `!!rule numbering autoprefix <on/off>`
- fast render without postprocessing (hold alt when click render button)
### Fixed
- warn message if not win32 instead of error
- black background with `!!rule rainbow`
- fix img path from project root: treat `/img.png` as `./img.png`
- correct work with img path in `<>` like `<img.png>`

## [0.5.2] - 2026-02-27
### Fixed
- detect ru/en language in text for correct markup
- better error messages
- stretch tables to full page width
- dont crash if cant run PS or on PS error

## [0.5.1] - 2026-02-18
### Added
- replacing `---` with page break
### Fixed
- fix using absolute path for images and external doc
- save .md file before rendering

## [0.5.0] - 2026-02-18
### Added
- insert non-breaking space by `&nbsp;`
- insert tab by `&Tab;`
- prevent text stretching due to line breaks
- new rule rainbow: `!!rule rainbow`
- set in doc: edit time (random in 30-120), creation time (as in .md), modification time (now)
- new rules: `!!rule etime <int>`, `!!rule ctime <ISO 8601>`, `!!rule mtime <ISO 8601>`
### Fixed
- fix doc include parsing
- prevent empty image title

## [0.4.0] - 2026-02-17
### Added
- new rule to set title of document: `!!rule title My great title`
- new rule to set author of document: `!!rule author My name`

## [0.3.1] - 2026-02-17
### Fixed
- syntax highlighting: remove bold style

## [0.3.0] - 2026-02-17
### Added
- syntax highlighting in code blocks
	- is enabled by adding `!!rule highlight code` anywhere in file
	- suports: html, xml, css, js, ts, jsx, tsx, json, bash, powershell, python, java, c, cpp, csharp, go, rust, php, ruby, swift, kotlin, sql, yaml, markdown, docker, nginx

## [0.2.1] - 2026-02-17
### Added
- replacing quotes: "abc" to «abc»

## [0.2.0] - 2026-02-17
### Added
- break line by `<br>`
- text decorations parsing: bold, italic, links
### Fixed
- disable row spliting in table

## [0.1.7] - 2026-02-15
### Fixed
- fix AutoListingContinuation

## [0.1.6] - 2026-02-15
### Fixed
- greatly fix PDF render

## [0.1.5] - 2026-02-15
### Fixed
- list: dont auto-lower first char

## [0.1.4] - 2026-02-15
### Fixed
- fix readme

## [0.1.3] - 2026-02-15
### Added
- replacing "ai" dashes with common dash
### Fixed
- list: dont auto-lower first char if second is uppercase
- ToC title uppercase
- improve readme

## [0.1.2] - 2026-02-13
### Fixed
- Correct parsing of tables and lists

## [0.1.0] - 2026-02-13
### Added
- basic functionality
