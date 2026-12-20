import * as assert from "node:assert/strict";
import Module from "node:module";
import MarkdownIt from "markdown-it";
import type * as Formatter from "../formatter";
import type * as Preview from "../markdownPlugin";
import type * as IntelliSense from "../intellisense";
import type * as ImagePaste from "../markdownImageReplacePaste";
import type * as TableEditor from "../tableEditor";

// Exercise editor integrations in Node without requiring a running extension host.
const settings: Record<string, unknown> = {};
const existingFiles = new Set<string>();
type Position = { line: number; character: number };
class Range
{
	start: Position;
	end: Position;
	constructor(start: Position, end: Position);
	constructor(startLine: number, startCharacter: number, endLine: number, endCharacter: number);
	constructor(start: Position | number, end: Position | number, endLine?: number, endCharacter?: number)
	{
		this.start = typeof start == "number" ? { line: start, character: end as number } : start;
		this.end = typeof end == "number" ? { line: endLine!, character: endCharacter! } : end;
	}
}
const stub = {
	Range,
	Uri: { file: String },
	ViewColumn: {},
	OverviewRulerLane: {},
	DecorationRangeBehavior: {},
	CompletionItem: class
	{
		constructor(public label: unknown, public kind: unknown) { }
	},
	CompletionItemKind: { Constant: 1, Snippet: 2, Reference: 3 },
	MarkdownString: class
	{
		constructor(public value = "") { }
		appendCodeblock(value: string) { this.value += value; return this; }
		appendMarkdown(value: string) { this.value += value; return this; }
	},
	Hover: class
	{
		constructor(public contents: unknown) { }
	},
	TextEdit: { replace: (range: Range, newText: string) => ({ range, newText }) },
	DocumentDropOrPasteEditKind: { Empty: { append: () => ({}) } },
	DocumentPasteEdit: class {},
	WorkspaceEdit: class
	{
		filePath?: string;
		replacement?: { range: Range; text: string };
		createFile(uri: { path: string }) { this.filePath = uri.path; }
		replace(_uri: unknown, range: Range, text: string) { this.replacement = { range, text }; }
	},
	workspace: {
		getConfiguration: () => ({ get: (key: string, fallback?: unknown) => settings[key] ?? fallback }),
		getWorkspaceFolder: () => undefined,
		fs: { stat: (uri: { path: string }) => existingFiles.has(uri.path) ? Promise.resolve({}) : Promise.reject(new Error("File not found")) },
	},
	window: {},
};
const loader = Module as any;
const originalLoad = loader._load;
let formatter: typeof Formatter;
let preview: typeof Preview;
let intellisense: typeof IntelliSense;
let imagePaste: typeof ImagePaste;
let tableEditor: typeof TableEditor;
try
{
	loader._load = function (name: string, ...args: any[])
	{
		return name == "vscode" ? stub : originalLoad.call(this, name, ...args);
	};
	formatter = require("../formatter");
	preview = require("../markdownPlugin");
	intellisense = require("../intellisense");
	imagePaste = require("../markdownImageReplacePaste");
	tableEditor = require("../tableEditor");
}
finally { loader._load = originalLoad; }

async function format(source: string, fileName = "test.g.md", selection?: [number, number])
{
	const lines = source.split("\n");
	const offset = (position: { line: number; character: number }) => lines.slice(0, position.line).reduce((sum, line) => sum + line.length + 1, 0) + position.character;
	const document: any = {
		fileName, lineCount: lines.length,
		lineAt: (line: number) => ({ text: lines[line]!, range: new Range({ line, character: 0 }, { line, character: lines[line]!.length }) }),
		getText: (range?: Range) => range ? source.slice(offset(range.start), offset(range.end)) : source,
	};
	const [first, last] = selection || [0, lines.length - 1];
	const range = new Range({ line: first, character: 0 }, { line: last, character: lines[last]!.length });
	const edits = await formatter.md_formatter(document, range as any, { insertSpaces: true, tabSize: 4 }, { isCancellationRequested: false } as any);
	for (const edit of [...edits].sort((a, b) => offset(b.range.start) - offset(a.range.start)))
		source = source.slice(0, offset(edit.range.start)) + edit.newText + source.slice(offset(edit.range.end));
	return source;
}

suite("editor integrations", () =>
{
	setup(() =>
	{
		for (const key of Object.keys(settings)) delete settings[key];
		existingFiles.clear();
		settings["formatter.replaceEmDash"] = true;
	});

	test("numbers pasted image files and preserves wrapped destinations and titles", async () =>
	{
		settings["copyFiles.destination"] = { "*": "my images/" };
		for (const file of ["numbered.png", "numbered-1.png", "legacy1.png", "2024-1.png"])
			existingFiles.add(`/project/images/${file}`);
		const provider = new imagePaste.MarkdownImageReplacePasteProvider();
		const uri = { path: "/project/report.g.md", with: (change: { path: string }) => ({ ...uri, ...change }) };
		const data = [["image/png", { asFile: () => ({ name: "my photo.png", data: async () => new Uint8Array() }) }]];
		for (const [source, target, expected] of [
			['![Figure]( "Title"){400}', "my images/my photo.png", '![Figure](<my images/my photo.png> "Title"){400}'],
			['![Figure](<> "Title"){400}', "my images/my photo.png", '![Figure](<my images/my photo.png> "Title"){400}'],
			['![Figure](<my images/previous.png#mark> "Title"){400}', "my images/previous-1.png", '![Figure](<my images/previous-1.png#mark> "Title"){400}'],
			["![Figure](images/previous.png){400}", "images/previous-1.png", "![Figure](images/previous-1.png){400}"],
			["![Figure](images/numbered-1.png)", "images/numbered-2.png", "![Figure](images/numbered-2.png)"],
			["![Figure](images/legacy1.png)", "images/legacy-1.png", "![Figure](images/legacy-1.png)"],
			["![Figure](images/2024-1.png)", "images/2024-2.png", "![Figure](images/2024-2.png)"],
		])
		{
			const document = { uri, lineAt: () => ({ text: source }) };
			const edits = await provider.provideDocumentPasteEdits(document as any, [new Range(0, 1, 0, 1)] as any,
				data as any, {} as any, { isCancellationRequested: false } as any);
			const edit = edits?.[0]?.additionalEdit as unknown as InstanceType<typeof stub.WorkspaceEdit>;
			assert.equal(edit.filePath, `/project/${target}`);
			const { range, text } = edit.replacement!;
			assert.equal(source.slice(0, range.start.character) + text + source.slice(range.end.character), expected);
		}
	});

	test("completes the NBSP block, its groups and the common switch", () =>
	{
		const complete = (text: string) => intellisense.md_completion({ lineAt: () => ({ text, range: { end: { line: 0, character: text.length } } }) } as any, { line: 0, character: text.length } as any) || [];
		assert.ok(complete("!!rule typography ").some(item => item.insertText == "nbsp "));
		const choices = complete("!!rule typography nbsp ");
		assert.ok(choices.some(item => item.insertText == "units on"));
		assert.ok(choices.some(item => item.insertText == "references on"));
		assert.ok(choices.some(item => item.insertText == "dashes on"));
		assert.ok(choices.some(item => item.insertText == "hyphens on"));
		assert.ok(choices.some(item => item.insertText == "on"));
		assert.ok(choices.some(item => item.insertText == "off"));
		assert.deepEqual(complete("!!rule typography nbsp units ").map(item => item.insertText), ["on", "off"]);
		assert.deepEqual(complete("!!rule link underline ").map(item => item.insertText), ["on", "off"]);
		assert.deepEqual(complete("!!rule numbering lazy ").map(item => item.insertText), ["on", "off"]);
		assert.ok(complete("!!rule admonition note spacing ").some(item => item.insertText == "before 8"));
	});

	test("offers one shared font rule for listings and inline monospace", () =>
	{
		const complete = (text: string) => intellisense.md_completion({ lineAt: () => ({ text, range: { end: { line: 0, character: text.length } } }) } as any, { line: 0, character: text.length } as any) || [];
		const font = complete("!!rule code text ").find(item => item.insertText == "font Courier New");
		assert.ok(font);
		assert.match((font.documentation as { value: string }).value, /backtick_mono on/);
		assert.ok(!complete("!!rule backtick_mono ").some(item => String(item.insertText).startsWith("font")));
	});

	test("completes listing line spacing and provides its hover help", () =>
	{
		const text = "!!rule code text ";
		const items = intellisense.md_completion({ lineAt: () => ({ text, range: { end: { line: 0, character: text.length } } }) } as any, { line: 0, character: text.length } as any) || [];
		assert.ok(items.some(item => item.insertText == "line_spacing 1"));
		const rule = "!!rule code text line_spacing 1.25";
		const help = intellisense.md_hover({ lineAt: () => ({ text: rule }) } as any, { line: 0, character: rule.length } as any)!;
		assert.match((help.contents as any).value, /Межстрочный интервал|межстрочный интервал/);
		assert.match((help.contents as any).value, /По умолчанию: `1`/);
	});

	test("uses the specific group's hover instead of the common switch", () =>
	{
		const hover = (text: string) => intellisense.md_hover({ lineAt: () => ({ text }) } as any, { line: 0, character: text.length } as any);
		const units = hover("!!rule typography nbsp units off")!;
		assert.ok((units.contents as any).value.includes("10 кг"));
		assert.equal((units.contents as any).value.includes("отключает все группы"), false);
		assert.ok((hover("!!rule typography nbsp off")!.contents as any).value.includes("все группы"));
	});

	test("completes supported HTML entities after an unescaped ampersand", () =>
	{
		const complete = (text: string, character = text.length) => intellisense.md_completion(
			{ lineAt: () => ({ text, range: { end: { line: 0, character: text.length } } }) } as any,
			{ line: 0, character } as any,
		) || [];
		const suggestions = complete("A&");
		const choices = suggestions.map(item => item.insertText);
		for (const code of ["&nbsp;", "&amp;", "&laquo;", "&#124;", "&#x200B;", "&Tab;", "&Star;"])
			assert.ok(choices.includes(code));
		const ordered = suggestions.sort((a, b) => a.sortText!.localeCompare(b.sortText!)).map(item => item.insertText);
		assert.deepEqual(ordered.slice(0, 7), ["&nbsp;", "&laquo;", "&raquo;", "&amp;", "&lt;", "&gt;", "&#124;"]);
		assert.ok(ordered.indexOf("&alpha;") < ordered.indexOf("&zeta;"));
		assert.deepEqual(complete("A&#1").map(item => item.insertText), ["&#124;"]);
		const item = complete("A&nbsp;B", 3).find(item => item.insertText == "&nbsp;");
		assert.equal(item?.insertText, "&nbsp;");
		assert.deepEqual(item?.range, new Range(0, 1, 0, 7));
		assert.equal(complete(String.raw`A\&nb`).length, 0);
		assert.equal(complete("A&nbsp;").length, 0);
	});

	test("completes plain and typed relative references", () =>
	{
		const complete = (source: string, character = source.length) =>
		{
			const position = { line: 0, character, translate: (line: number, shift: number) => ({ line, character: character + shift }) };
			return intellisense.md_completion({ lineAt: () => ({ text: source, range: { end: position } }) } as any, position as any) || [];
		};
		assert.deepEqual(complete("See [").map(item => item.insertText), ["[#]", "[i#]", "[t#]", "[c#]", "[f#]"]);
		assert.deepEqual(complete("See [#").map(item => item.insertText), ["[#]"]);
		assert.deepEqual((complete("See []", 5)[0]!.range as Range).end, { line: 0, character: 6 });
		const choices = complete("See [t");
		assert.deepEqual(choices.map(item => item.insertText), ["[t#]"]);
		assert.deepEqual((choices[0]!.range as Range).start, { line: 0, character: 4 });
		assert.deepEqual((choices[0]!.range as Range).end, { line: 0, character: 6 });
		assert.deepEqual((complete("See [t]", 6)[0]!.range as Range).end, { line: 0, character: 7 });
		assert.deepEqual((complete("See [t#]", 6)[0]!.range as Range).end, { line: 0, character: 8 });
		assert.equal(complete("See \\[i").length, 0);
		assert.equal(complete("See \\[#").length, 0);
	});

	test("suggests the remaining section margins and keeps the numbering options", () =>
	{
		const complete = (text: string) => intellisense.md_completion(
			{ lineAt: () => ({ text, range: { end: { line: 0, character: text.length } } }) } as any,
			{ line: 0, character: text.length } as any,
		)?.map(item => item.insertText);
		assert.deepEqual(complete("!!section margin "), ["left 30", "right 15", "top 20", "bottom 20", "default"]);
		assert.deepEqual(complete("!!section landscape margin left 25 "), ["right 15", "top 20", "bottom 20", "unpaged", "from 2"]);
		assert.deepEqual(complete("!!section from 3 margin top "), []);
	});

	test("completes heading attributes and replaces only the active entry", () =>
	{
		const complete = (text: string, character = text.length) => intellisense.md_completion(
			{ lineAt: () => ({ text, range: { end: { line: 0, character: text.length } } }) } as any,
			{ line: 0, character } as any,
		) || [];
		const choices = complete("## Заголовок {");
		assert.deepEqual(choices.map(item => item.insertText), ["section}", "no_toc}", "fmt="]);
		assert.equal(choices[2]!.command?.command, "editor.action.triggerSuggest");
		assert.deepEqual(complete("# Заголовок {section, ").map(item => item.insertText), ["no_toc}", "fmt="]);
		assert.equal(complete("# Заголовок {fmt=").length, 9);
		assert.deepEqual(complete("# Заголовок {s, no_toc}", 14).map(item => item.insertText), ["section"]);
		assert.deepEqual(complete("# Заголовок {fmt=toc, fmt=").map(item => item.insertText), []);
		assert.deepEqual(complete("# Заголовок \\{").map(item => item.insertText), []);
		assert.deepEqual(complete("Строка {").map(item => item.insertText), []);

		const text = "## Заголовок {fmt = toq, no_toc}";
		const start = text.indexOf("toq");
		const [toc] = complete(text, start + 2);
		assert.equal(toc?.insertText, "toc");
		assert.deepEqual((toc!.range as Range).start, { line: 0, character: start });
		assert.deepEqual((toc!.range as Range).end, { line: 0, character: start + 3 });
	});

	test("shows hover help for the heading attribute under the cursor", () =>
	{
		const text = "# Заголовок {section, fmt=terms}";
		const hover = (character: number) => intellisense.md_hover({ lineAt: () => ({ text }) } as any, { line: 0, character } as any);
		assert.match((hover(text.indexOf("section") + 2)?.contents as any).value, /Центрирует заголовок/);
		assert.match((hover(text.indexOf("terms") + 2)?.contents as any).value, /список терминов/);
		assert.equal(hover(text.indexOf("Заголовок")), undefined);
	});

	test("formatting preserves fenced code in lists, quotes and longer fences", async () =>
	{
		const blocks = [
			"```js\nconst x = 'A—B';\n```",
			"```js Caption with `inline code`\nconst x = 'A—B';\n```",
			"  ```js\n  const x = 'A—B';\n  ```",
			"- item\n\n    ```js\n    if (true) {\n        const x = 'A—B';\n    }\n    ```",
			"- item\n  - nested\n\n    ```js\n    const x = 'A—B';\n    ```",
			"1. item\n\n   ~~~js\n   const x = 'A—B';\n   ~~~",
			"- ```js\n  const x = 'A—B';\n  ```",
			"- item\n\n\t```js\n\tconst x = 'A—B';\n\t```",
			"> ```js\n> const x = 'A—B';\n> ```",
			"````md\n```js\nA—B\n```\n````",
			"~~~md\n```\nA—B\n~~~not a closer\nA—B\n~~~~",
		];
		for (const block of blocks)
		{
			const result = await format(`Before — text\n\n${block}\n\nAfter — text`);
			assert.equal(result, `Before – text\n\n${block}\n\nAfter – text`, block);
			assert.equal(await format(result), result);
		}
	});

	test("formatting keeps list numbering across a nested code block", async () =>
	{
		const block = "    ```\n    if (true) {\n        A—B\n    }\n    ```";
		const source = `1. First — item\n\n${block}\n\n9. Next — item`;
		assert.equal(await format(source), `1. First – item\n\n${block}\n\n2. Next – item`);
	});

	test("formatting protects code when a selection starts inside it", async () =>
	{
		const source = "Before — text\n\n```\nA—B\n```\n\nAfter — text";
		assert.equal(await format(source, "test.g.md", [3, 3]), source);
		const unclosed = "Before — text\n\n```\nA—B\n\nMore—code";
		assert.equal(await format(unclosed), unclosed.replace("Before — text", "Before – text"));
		assert.equal(await format("```A—B``` text —", "readme.md"), "```A—B``` text –");
		const list = "1. First — item\n9. Next — item";
		assert.equal(await format(list, "test.g.md", [0, 0]), "1. First – item\n9. Next — item");
	});

	test("formatting does not consume code blocks through table or special-section scans", async () =>
	{
		const block = "```\nA—B\n| code | value |\n|---|---|\n```";
		for (const prefix of ["| Head |\n|---|\n| Cell |", "# РЕФЕРАТ", "# Список литературы"])
		{
			const result = await format(`${prefix}\n${block}\n\n# Next\nAfter — text`);
			assert.ok(result.includes(block), result);
			assert.ok(result.endsWith("After – text"));
			assert.equal(await format(result), result);
		}
	});

	test("formatting protects inline code with mixed backtick lengths and line breaks", async () =>
	{
		for (const code of ["`A—B`", "`one `` A—B`", "``one ``` A—B``", "``<tag>—value``"])
		{
			const source = `# Heading — ${code}\n\n- Text — ${code}\n\n| Head |\n|---|\n| Text — ${code} |`;
			const result = await format(source);
			assert.equal(result.split(code).length, 4, result);
			assert.ok(!result.includes("Text —"));
			assert.equal(await format(result), result);
		}
		const multiline = "Text `first\nA—B\nlast` text";
		assert.equal(await format(multiline), multiline);
		assert.equal(await format(multiline, "test.g.md", [1, 1]), multiline);
		assert.equal(await format("# РЕФЕРАТ\n`lower—case` слова."), "# РЕФЕРАТ\n`lower—case` СЛОВА");
		assert.equal(await format("!!rule  title `A  B—C`"), "!!rule title `A  B—C`");
	});

	test("formatting preserves URLs, inline code, bibliography dashes, and escaped headings", async () =>
	{
		const input = "\\# Содержание\n# Содержание\nТекст — https://example.test/foo—bar [ссылка — текст](../foo—bar.docx) `foo—bar`\n# Список литературы\n[book] Источник — описание\n# Раздел\nТекст — текст";
		const result = await format(input);
		assert.ok(result.includes("\\# Содержание\n# СОДЕРЖАНИЕ"));
		assert.ok(result.includes("Текст – https://example.test/foo—bar [ссылка – текст](../foo—bar.docx) `foo—bar`"));
		assert.ok(result.includes("# СПИСОК ЛИТЕРАТУРЫ\n[book] Источник — описание"));
		assert.ok(result.endsWith("Текст – текст"));
		assert.equal(await format(result), result);
	});

	test("formatting retains escaped section names without applying their special formatting", async () =>
	{
		const source = String.raw`# \реферат` + "\nКлючевые слова.\n" + String.raw`# \Список литературы` + "\n[book] Источник — описание\n" + String.raw`# \\РЕФЕРАТ`;
		const result = await format(source);
		assert.ok(result.startsWith(String.raw`# \реферат` + "\nКлючевые слова."));
		assert.ok(result.includes(String.raw`# \Список литературы`));
		assert.ok(result.includes("Источник – описание"));
		assert.ok(result.endsWith(String.raw`# \\РЕФЕРАТ`));
		assert.equal(await format(result), result);
		assert.equal(await format(String.raw`# \РЕФЕРАТ`, "readme.md"), String.raw`# \РЕФЕРАТ`);
	});

	test("applies the column width setting to both dirty notifications and saved edits", async () =>
	{
		const key = "tables.editor.saveColumnWidths";
		const subscribe = () => ({ dispose() {} });
		let receive: (message: unknown) => Promise<void>;
		let dispose: () => void;
		const panel = {
			title: "Table Editor",
			webview: { html: "", asWebviewUri: () => "", onDidReceiveMessage: (fn: typeof receive) => receive = fn },
			onDidChangeViewState: subscribe, onDidDispose: (fn: typeof dispose) => dispose = fn,
			dispose: () => dispose(),
		};
		const uri = { fsPath: "", toString: () => uri.fsPath };
		const original = "|A {25%}|B|\n|---|---|\n|1|2|";
		let text = original;
		Object.assign(stub.window, {
			createWebviewPanel: () => panel, createTextEditorDecorationType: subscribe, visibleTextEditors: [],
			onDidChangeActiveTextEditor: subscribe, onDidChangeVisibleTextEditors: subscribe,
		});
		Object.assign(stub.workspace, {
			textDocuments: [{ uri, getText: () => text }], onDidChangeTextDocument: subscribe,
			applyEdit: async (edit: InstanceType<typeof stub.WorkspaceEdit>) => { text = edit.replacement!.text; return true; },
		});
		const open = tableEditor.onEditTableCommand({
			extensionPath: ".", asAbsolutePath: String, globalState: { get: () => false }, subscriptions: [],
		} as any);
		const change = (kind: string, autosave = false) => receive({ command: "changed", kind, autosave });
		const saveData = (rows: string[][], columnWidths = [40, 60]) =>
			receive({ command: "saveData", newData: { rows, align: columnWidths.map(() => "l"), columnWidths }, silent: true });
		for (const [file, mode, marked, save] of [
			["test.g.md", "off", true, false], ["test.g.md", "existing", false, false],
			["test.g.md", "existing", true, true], ["test.g.md", "on", false, true], ["test.md", "on", true, false],
		] as const)
		{
			uri.fsPath = file;
			settings[key] = mode;
			const source = marked ? original : original.replace(" {25%}", "");
			text = source;
			await open(uri as any, new Range(0, 0, 2, 5) as any);
			const rows = [[file == "test.md" && marked ? "A {25%}" : "A", "B"], ["1", "2"]];
			await saveData(rows);
			assert.equal(text, source);
			await change("resize");
			assert.equal(panel.title.startsWith("●"), save);
			await saveData(rows);
			if (save) assert.match(text, /A \{40%\}.*B \{60%\}/);
			else assert.equal(text, source);
			const saved = text;
			await saveData(rows, [20, 80]);
			assert.equal(text, saved);
			rows[1]![0] = "edited";
			await change("content", true);
			assert.equal(panel.title, "Table Editor");
			await saveData(rows, [20, 80]);
			assert.match(text, /edited/);
			assert.doesNotMatch(text, /\{20%\}/);
			assert.equal(text.includes("{40%}"), save);
			assert.equal(text.includes("{25%}"), marked && !save);
			assert.equal(text.includes("{60%}"), save);
			if (file == "test.g.md")
			{
				settings[key] = "off";
				await change("resize");
				assert.equal(panel.title, "Table Editor");
				await change("content");
				assert.ok(panel.title.startsWith("●"));
				rows[1]![0] = "mixed";
				await saveData(rows, [20, 80]);
				assert.match(text, /mixed/);
				assert.doesNotMatch(text, /\{20%\}/);
				if (!marked && !save)
				{
					rows[0]![0] = "A {30%}";
					await change("content");
					await saveData(rows);
					settings[key] = "existing";
					await change("resize", true);
					await change("content", true);
					rows[0]![0] = "A";
					await saveData(rows);
					assert.match(text, /A \{40%\}.*B \{60%\}/);
				}
			}
			panel.dispose();
		}

		uri.fsPath = "test.g.md";
		settings[key] = "off";
		text = "A | B {25%}\n---|---\n1 | 2";
		await open(uri as any, new Range(0, 0, 2, 5) as any);
		await change("content");
		await saveData([["A", "B"], ["edited", "2"]]);
		assert.match(text, /^A\s*\|\s*B \{25%\}\n/);
		await change("columns");
		await saveData([["A"], ["edited"]], [100]);
		assert.match(text, /^\|/);
		settings[key] = "existing";
		await change("columns");
		await saveData([["A", "C"], ["edited", "3"]]);
		assert.match(text, /^\|\s*A\s*\|\s*C\s*\|/);
		assert.doesNotMatch(text, /%\}/);
		panel.dispose();
	});

	test("formats table cells and supports the configuration opt-out", async () =>
	{
		const source = "| L | Centre | Right |\n|:---|:---:|---:|\n| a | b | 1 |";
		const aligned = await format(source);
		assert.ok(aligned.includes("| a   |   b    |     1 |"));
		assert.equal(await format(aligned), aligned);
		settings["tables.alignCellContents"] = false;
		const legacy = await format(source);
		assert.ok(legacy.includes("| a   | b      | 1     |"));
		assert.equal(await format(legacy), legacy);
	});

	test("preview shows escaped names as ordinary headings without expanding their content", () =>
	{
		const md = new MarkdownIt();
		preview.markdownItPlugin(md);
		const names = ["РЕФЕРАТ", "Содержание", "Термины и определения", "Перечень сокращений и обозначений", "Список литературы"];
		const source = names.map(name => `# \\${name}\n\nBody`).join("\n\n");
		const html = md.render(source, { currentDocument: { fsPath: "test.g.md" } });
		for (const name of names) assert.ok(html.includes(`<h1>${name}</h1>`));
		assert.doesNotMatch(html, /md2gost_toc|<table>|Отчет #|В настоящем/);
		assert.ok(md.render(String.raw`# \РЕФЕРАТ`, { currentDocument: { fsPath: "test.md" } }).includes(String.raw`<h1>\РЕФЕРАТ</h1>`));
		settings["ui.enhancedPreview"] = false;
		assert.ok(md.render(String.raw`# \РЕФЕРАТ`, { currentDocument: { fsPath: "test.g.md" } }).includes(String.raw`<h1>\РЕФЕРАТ</h1>`));
	});

	test("preview includes an escaped abstract heading as an ordinary contents entry", () =>
	{
		const md = new MarkdownIt();
		preview.markdownItPlugin(md);
		const html = md.render("# СОДЕРЖАНИЕ\n\n" + String.raw`# \РЕФЕРАТ` + "\n\nBody\n\n# Раздел", { currentDocument: { fsPath: "test.g.md" } });
		assert.equal((html.match(/class="md2gost_toc-entry"/g) || []).length, 2);
		assert.ok(html.includes('href="#реферат"'));
		assert.doesNotMatch(html, /Отчет #|\\РЕФЕРАТ/);
	});

	test("previews fixed table widths and mixed image sizes only for md2gost Markdown", async () =>
	{
		const md = new MarkdownIt();
		preview.markdownItPlugin(md);
		const table = "| A {10%} | B | C \\{25%} |\n|---|---|---|\n| 1 | 2 | 3 |";
		const source = [
			table, "", "| A | B |\n|---|---|\n| 1 | 2 |", "", "![](portrait.png){x60%}", "",
			"!!section landscape margin top 40", "", "![](landscape.png){60%x40%}",
		].join("\n");
		const html = md.render(source, { currentDocument: { fsPath: "test.g.md" } });
		assert.equal((html.match(/class="md2gost_fixed_table"/g) || []).length, 1);
		assert.match(html, /<colgroup><col style="width: 10%"><col style="width: 45%"><col style="width: 45%"><\/colgroup>/);
		assert.match(html, /<th>C \{25%\}<\/th>/);
		assert.doesNotMatch(html, /\{10%\}/);
		assert.match(html, /<img src="portrait.png"[^>]+height="540"/);
		assert.match(html, /<img src="landscape.png"[^>]+width="570" height="240"/);
		assert.doesNotMatch(md.render(table, { currentDocument: { fsPath: "test.md" } }), /<colgroup>/);
		const oversized = md.render("| A {150%} | B {50%} |\n|---|---|\n| 1 | 2 |", { currentDocument: { fsPath: "test.g.md" } });
		assert.ok(oversized.includes('<col style="width: 75%"><col style="width: 25%">'));
		assert.match(await format(table), /A \{10%\}.*C \\\{25%\}/);
	});

	test("uses the current orientation for image sizes and leaves unrelated text alone", () =>
	{
		const md = new MarkdownIt();
		preview.markdownItPlugin(md);
		const source = [
			"# !!section landscape", "", "![](portrait.png){x60%}", "!!section landscape",
			"![](wide.png){60%}", "!!section margin left 75", "![](mixed.png){350x60%}",
			"!!section portrait", "![](tall.png){x130%}", "![](pixels.png){100x}",
			"![](other.png){not-a-size}",
		].join("\n");
		const html = md.render(source, { currentDocument: { fsPath: "test.g.md" } });
		assert.match(html, /portrait.png"[^>]+height="540"/);
		assert.match(html, /wide.png"[^>]+width="570"/);
		assert.match(html, /mixed.png"[^>]+width="350" height="360"/);
		assert.match(html, /tall.png"[^>]+height="900"/);
		assert.match(html, /pixels.png"[^>]+width="100"/);
		assert.match(html, /\{not-a-size\}/);
	});

	test("previews heading attributes and keeps them in the Markdown formatter", async () =>
	{
		const md = new MarkdownIt();
		preview.markdownItPlugin(md);
		const source = [
			"# СОДЕРЖАНИЕ", "",
			"# ГЛОССАРИЙ {section, fmt=terms}", "", "Авторское **введение**.", "", "- API: интерфейс", "",
			"# СОКРАЩЕНИЯ {fmt=abbreviations, no_toc}", "", "- БД — база данных.", "",
			String.raw`# \ТЕРМИНЫ И ОПРЕДЕЛЕНИЯ {section, no_toc}`, "", "Обычный текст.",
		].join("\n");
		const env = { currentDocument: { fsPath: "test.g.md" } };
		const html = md.render(source, env);
		assert.match(html, /<h1 class="md2gost_section-heading">ГЛОССАРИЙ<\/h1>/);
		assert.match(html, /<p>Авторское <strong>введение<\/strong>\.<\/p>\s*<table>/);
		assert.match(html, /<td>API<\/td>\s*<td>интерфейс<\/td>/);
		assert.match(html, /<p>БД [–—] база данных<\/p>/);
		assert.equal((html.match(/class="md2gost_toc-entry"/g) || []).length, 1);
		assert.doesNotMatch(html, /fmt=|no_toc|применяются следующие термины/);
		const formatted = await format(source);
		assert.ok(formatted.includes("# ГЛОССАРИЙ {section, fmt=terms}"));
		assert.ok(formatted.includes(String.raw`# \ТЕРМИНЫ И ОПРЕДЕЛЕНИЯ {section, no_toc}`));
	});

	test("previews custom contents, abstracts and sources and formats their bodies", async () =>
	{
		const md = new MarkdownIt();
		preview.markdownItPlugin(md);
		const source = [
			"# Обложка {fmt=titlepage}", "", "# Резюме {fmt=abstract}", "", "ключевые слова.", "",
			"# Разделы {fmt=toc}", "", "# Глава", "", "# Библиография {fmt=sources}", "", "[book] Книга — описание.", "",
			"# Дополнения {fmt=appendices}", "", "## Детали",
		].join("\n");
		const html = md.render(source, { currentDocument: { fsPath: "test.g.md" } });
		assert.match(html, /<h1>Разделы<\/h1>\s*<div class="md2gost_toc">/);
		assert.equal((html.match(/class="md2gost_toc-entry"/g) || []).length, 3);
		assert.match(html, /<h1>Резюме<\/h1>\s*<p>Отчет #/);
		assert.match(html, /<h1>Библиография<\/h1>\s*<ul>\s*<li>/);
		const formatted = await format(source);
		assert.match(formatted, /# Резюме \{fmt=abstract\}\n\nКЛЮЧЕВЫЕ СЛОВА/);
		assert.match(formatted, /# Библиография \{fmt=sources\}\n\n\[book\] Книга — описание\./);
	});

	test("preview supports aliases, hanging TOC titles and custom link styles", () =>
	{
		const md = new MarkdownIt();
		preview.markdownItPlugin(md);
		const env = { currentDocument: { fsPath: "test.g.md" } };
		const html = md.render("!!rule link color 000000\n!!rule link underline off\n\n# Содержание\n\n# 10.12.3 Длинный заголовок\n\n[**ссылка**](https://example.test/foo-bar)\n\n# Список литературы\n\n[book] Источник", env);
		assert.ok(html.includes("md2gost_toc-number"));
		assert.ok(html.includes("md2gost_toc-title"));
		assert.ok(html.includes('style="color: #000000;text-decoration: none;"'));
		assert.ok(html.includes("<strong>ссылка</strong>"));
		assert.ok(html.includes("<li>"));
		assert.equal(html.includes("!!rule"), false);
		const next = md.render("```\n!!rule link color ff0000\n```\n\n[x](https://example.test)", env);
		assert.equal(next.includes("color: #ff0000"), false);
		assert.equal(next.includes("color: #000000"), false);
		const nested = md.render("!!rule link color 000000\n!!rule link underline off\n\n:::note\n[x](https://example.test)\n:::\n\n!!header\n[y](https://example.test)\n!!endheader", env);
		assert.equal((nested.match(/style="color: #000000;text-decoration: none;"/g) || []).length, 2);
	});

	test("retains Admonition link styles when parsing and rendering use separate environments", () =>
	{
		const md = new MarkdownIt();
		preview.markdownItPlugin(md);
		const source = "!!rule link color ff0000\n!!rule link underline off\n!!rule admonition note title [Заголовок](https://example.test)\n\n:::note\n[Текст](https://example.test)\n:::\n\n!!header\n[Колонтитул](https://example.test)\n!!endheader";
		const tokens = md.parse(source, { currentDocument: { fsPath: "test.g.md" } });
		const html = md.renderer.render(tokens, md.options, { currentDocument: { fsPath: "test.g.md" } });
		assert.equal((html.match(/style="color: #ff0000;text-decoration: none;"/g) || []).length, 3);
	});

	test("applies the document link colour inside an Admonition without blank separators", () =>
	{
		const md = new MarkdownIt();
		preview.markdownItPlugin(md);
		const source = "!!rule link color 05ff00\n[ссылки](https://example.com).\n:::note\nОбычное примечание. Внутри работает Markdown: **жирный текст**, *курсив*, `монотекст` и [ссылки](https://example.com).\n:::";
		const env = { currentDocument: { fsPath: "test.g.md" } };
		for (const html of [md.render(source, env), md.renderer.render(md.parse(source, env), md.options, { ...env })])
		{
			assert.ok(html.includes('class="md2gost_admonition_content"'));
			assert.equal((html.match(/style="color: #05ff00;"/g) || []).length, 2);
			assert.ok(html.includes("<strong>жирный текст</strong>"));
			assert.ok(html.includes("<em>курсив</em>"));
			assert.ok(html.includes("<code>монотекст</code>"));
		}
	});
});
