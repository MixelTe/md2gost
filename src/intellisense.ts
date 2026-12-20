import path from "path";
import { CodeLens, CompletionItem, CompletionItemKind, Diagnostic, DiagnosticSeverity, DocumentDropEdit, EventEmitter, Hover, InlayHint, InlayHintKind, InlineCompletionItem, languages, MarkdownString, Range, SnippetString, Uri, window, workspace, type CancellationToken, type CodeLensProvider, type DataTransfer, type DocumentDropEditProvider, type ExtensionContext, type Position, type TextDocument, type TextEditor } from "vscode";
import { DEFAULT_MARGINS, type NbspGroup } from "./doc";
import { isEscaped } from "./inline";
import { AMP_CODES } from "./parser";
import { HEADING_FORMATS, parseHeadingText, type HeadingFormat } from "./sections";
import { choice, isSignedInteger, repeat } from "./utils";

const entityCompletions = {
	...AMP_CODES,
	"&nbsp;": "Неразрывный пробел",
	"&Tab;": "Табуляция",
	"&Star;": "*",
	"&shy;": "Мягкий перенос",
	"&#x200B;": "Удаляется при экспорте",
};
const commonEntityCodes = [
	"&nbsp;", "&laquo;", "&raquo;", "&amp;", "&lt;", "&gt;", "&#124;",
	"&deg;", "&times;", "&plusmn;", "&hellip;", "&shy;", "&#x200B;",
] satisfies (keyof typeof entityCompletions)[];

export function md_completion(document: TextDocument, position: Position): CompletionItem[] | undefined
{
	const line = document.lineAt(position);
	const linePrefix = line.text.slice(0, position.character);
	const entityPrefix = /&[a-zA-Z0-9#]*$/.exec(linePrefix);
	if (entityPrefix && !isEscaped(linePrefix, entityPrefix.index))
	{
		const suffix = /^[a-zA-Z0-9#]*;/.exec(line.text.slice(position.character))?.[0] || "";
		const range = new Range(position.line, entityPrefix.index, position.line, position.character + suffix.length);
		return Object.entries(entityCompletions)
			.filter(([code]) => code.startsWith(entityPrefix[0]))
			.map(([code, description]) =>
			{
				const item = new CompletionItem({ label: code, description }, CompletionItemKind.Constant);
				item.insertText = code;
				item.range = range;
				const priority = commonEntityCodes.findIndex(commonCode => commonCode == code);
				item.sortText = priority >= 0 ? "0_" + String(priority).padStart(2, "0") : "1_" + code.toLowerCase();
				return item;
			});
	}
	const headingAttribute = headingAttributeAt(line.text, position.character);
	if (headingAttribute) return completeHeadingAttribute(headingAttribute, position);
	// if (!linePrefix.startsWith("!")) return;
	const res = [] as CompletionItem[];
	if (linePrefix == "!" || linePrefix == "")
	{
		const item = new CompletionItem({
			label: "Вставить docx",
			description: "!(файл.docx){}",
		}, CompletionItemKind.Snippet);
		const p = linePrefix ? "" : "!";
		item.insertText = new SnippetString(p + '!(${1:путькфайлу}){\n\t"${2:поле}": "${3:значение}",\n}\n!!section from 2');
		item.sortText = "!doc1";
		item.documentation = new MarkdownString("Вставляет блок для вставки docx");
		item.documentation.appendCodeblock('!!(путькфайлу.docx){\n\t"поле": "значение",\n}\n!!section from 2', "markdown");
		res.push(item);
	}
	if (linePrefix == "!" || linePrefix == "")
	{
		const item = new CompletionItem({
			label: "Вставить pdf",
			description: "!(файл.pdf){}",
		}, CompletionItemKind.Snippet);
		const p = linePrefix ? "" : "!";
		item.insertText = new SnippetString(p + "!(${1:путькфайлу}){}\n!!section from 2");
		item.sortText = "!doc2";
		item.documentation = new MarkdownString("Вставляет блок для вставки pdf");
		item.documentation.appendCodeblock("!!(путькфайлу.pdf){}\n!!section from 2", "markdown");
		res.push(item);
	}
	if (linePrefix == "!" || linePrefix == "")
	{
		const item = new CompletionItem({
			label: "Вставить Markdown",
			description: "!(файл.md){}",
		}, CompletionItemKind.Snippet);
		const p = linePrefix ? "" : "!";
		item.insertText = new SnippetString(p + '!(${1:путькфайлу}){\n\t"${2:переменная}": "${3:значение}",\n}\n');
		item.sortText = "!doc3";
		item.documentation = new MarkdownString("Вставляет содержимое Markdown-файла перед рендером");
		item.documentation.appendCodeblock('!!(путькфайлу.md){\n\t"переменная": "значение"\n}', "markdown");
		res.push(item);
	}
	if (linePrefix == "")
	{
		const item = new CompletionItem({
			label: "Вставить таблицу",
			description: "Insert table",
		}, CompletionItemKind.Snippet);
		item.insertText = new SnippetString("${1:h1} | ${2:h2}\n---|---\n${3:v1} | ${4:v2}\n");
		item.sortText = "!table";
		res.push(item);
	}
	const range = new Range(position, line.range.end);
	const admonitionTypes = ["note", "info", "tip", "warning", "danger"] as const;
	for (const type of admonitionTypes)
	{
		const marker = `:::${type}`;
		const rem = { v: "" };
		if (!completeWord(linePrefix, marker, rem)) continue;
		const item = new CompletionItem({
			label: `Блок ${type}`,
			description: "Admonition",
		}, CompletionItemKind.Snippet);
		item.insertText = new SnippetString(`${rem.v}\n\${1:Текст блока}\n:::`);
		item.range = range;
		item.sortText = `admonition_${type}`;
		item.documentation = new MarkdownString(
			`Вставляет блок **${type}** для выделения важной информации.\n\n` +
			`**Синтаксис:**\n\n` +
			"```markdown\n" +
			`${marker}[Заголовок]{атрибуты}\n` +
			`Текст блока\n` +
			`:::\n` +
			"```\n\n" +
			`Заголовок в квадратных скобках и атрибуты в фигурных скобках необязательны.`,
		);
		res.push(item);
	}
	function addHint(text: string, words: string | string[], detail: string, documentation?: string, deft?: string | (() => string), options?: string[], mod?: (item: CompletionItem) => void)
	{
		const rem = { v: "" };
		words = typeof words == "string" ? [words] : words;
		for (const word of words)
		{
			let f = false;
			for (const option of ["", ...(options || [])])
			{
				const w = option ? word + " " + option : word;
				if (!completeWord(text, w, rem) || rem.v == "") continue;
				f = true;

				const i = text.lastIndexOf(" ");
				const label = i > 0 ? w.slice(i + 1) : w;
				const item = new CompletionItem({
					label,
					description: detail,
				}, CompletionItemKind.Constant);
				item.insertText = rem.v;
				if (!option && deft) item.insertText += " " + (typeof deft == "function" ? deft() : deft);
				item.sortText = w;
				item.range = range;
				item.documentation = new MarkdownString(documentation || detail);
				mod?.(item);
				res.push(item);
				if (!option) return;
			}
			if (f) return;
		}
	}

	addHint(linePrefix, "!!section ", "Вставить разрыв секции", "Вставляет разрыв раздела и задаёт параметры форматирования для следующей страницы", undefined, undefined, item =>
		item.command = { command: "editor.action.triggerSuggest", title: "Trigger Suggest" },
	);

	if (linePrefix.startsWith("!!section "))
	{
		const base = linePrefix.slice(0, linePrefix.lastIndexOf(" ") + 1);
		const margin = /\bmargin +((?:(?:top|right|bottom|left) +\d+(?:\.\d+)? +)*)$/.exec(base);
		if (margin)
		{
			const sides = { left: "Левое поле", right: "Правое поле", top: "Верхнее поле", bottom: "Нижнее поле" };
			for (const side of Object.keys(sides) as (keyof typeof sides)[])
				if (!margin[1]!.includes(side))
					addHint(linePrefix, base + side, sides[side] + " в миллиметрах", undefined, String(DEFAULT_MARGINS[side]));
			if (!margin[1])
			{
				addHint(linePrefix, base + "default", "Вернуть стандартные поля");
				return res;
			}
		}
		if (/ (?:from|top|right|bottom|left) +$/.test(base)) return res;

		if (!linePrefix.includes("landscape") && !linePrefix.includes("portrait"))
		{
			addHint(linePrefix, base + "landscape", "Альбомная ориентация", "Устанавливает альбомную ориентацию листа");
			addHint(linePrefix, base + "portrait", "Книжная ориентация", "Устанавливает книжную ориентацию листа");
		}
		if (!linePrefix.includes("from") && !linePrefix.includes("unpaged"))
		{
			addHint(linePrefix, base + "unpaged", "Без нумерации", "Полностью отключает нумерацию на страницах раздела");
			addHint(linePrefix, base + "from", "Начать нумерацию с N", "Сбрасывает счетчик страниц на число N", "2");
		}
		if (!linePrefix.includes("margin"))
			addHint(linePrefix, base + "margin ", "Поля страницы", "Задаёт поля раздела в миллиметрах", undefined, undefined, item =>
				item.command = { command: "editor.action.triggerSuggest", title: "Trigger Suggest" },
			);
	}

	addHint(linePrefix, "!!rule ", "Вставить правило", undefined, undefined, undefined, item =>
		item.command = { command: "editor.action.triggerSuggest", title: "Trigger Suggest" },
	);

	if (linePrefix.startsWith("!!rule "))
	{
		const rule = linePrefix.slice("!!rule ".length);
		Object.values(Rules).forEach(addHintByRule);
		function addHintByRule(r: RuleBlock | Rule)
		{
			if (r.type == "block")
			{
				let added = false;
				addHint(rule, r.keyword, r.short, r.doc, undefined, r.options.map(o => o + " "), it =>
				{
					added = true;
					it.sortText = r.sortText;
					it.command = { command: "editor.action.triggerSuggest", title: "Trigger Suggest" };
				});
				if (added) return;
				const option = r.options.find(o => rule.startsWith(`${r.keyword} ${o} `));
				if (!option) return;
				Object.values(r.rules).forEach(rl => addHintByRule({ ...rl,
					keyword: prefixRuleKeyword(`${r.keyword} ${option}`, rl.keyword),
				}));
				return;
			}
			if (r.deprecated) return;
			addHint(rule, r.keyword, r.short, r.doc, r.default, r.type == "bool" ? ["on", "off"] : r.options, it =>
			{
				it.sortText = r.sortText;
			});
		}
	}
	if (linePrefix == "#" || linePrefix == "")
	{
		Headings.forEach((v, i) =>
		{
			addHint(linePrefix, "# " + v.keyword, v.short, v.doc, undefined, undefined, it =>
			{
				it.sortText = `${i}`;
				if (v.text) it.insertText += v.text;
			});
		});
	}

	addHint(linePrefix, "!!header ", "Верхний колонтитул", undefined, undefined, undefined, item =>
	{
		item.command = { command: "editor.action.triggerSuggest", title: "Trigger Suggest" };
		item.sortText = "!header";
	});
	addHint(linePrefix, "!!footer ", "Нижний колонтитул", undefined, undefined, undefined, item =>
	{
		item.command = { command: "editor.action.triggerSuggest", title: "Trigger Suggest" };
		item.sortText = "!footer";
	});
	if (linePrefix.startsWith("!!header")) addHeaderFooterHint("header");
	if (linePrefix.startsWith("!!footer")) addHeaderFooterHint("footer");
	if (linePrefix.startsWith("!!")) addHint(linePrefix, `!!endheader`, "Конец верхнего колонтитула", undefined, undefined, undefined, it => it.sortText = "!headerend");
	if (linePrefix.startsWith("!!")) addHint(linePrefix, `!!endfooter`, "Конец нижнего колонтитула", undefined, undefined, undefined, it => it.sortText = "!footerend");
	function addHeaderFooterHint(kind: "header" | "footer")
	{
		const label = kind == "header" ? "Верхний колонтитул" : "Нижний колонтитул";
		addHint(linePrefix, `!!${kind} none`, `Отключить ${label.toLowerCase()}`, undefined);
		if (kind == "footer")
			addHint(linePrefix, `!!footer auto`, "Автоматический номер страницы", undefined);
		const rem = { v: "" };
		if (completeWord(linePrefix, `!!${kind} `, rem))
		{
			const item = new CompletionItem({ label, description: `!!${kind}` }, CompletionItemKind.Snippet);
			item.insertText = new SnippetString(`${rem.v}align=\${1|left,center,right|}\n\${2:Текст колонтитула}\n!!end${kind}`);
			item.range = range;
			item.sortText = `!${kind}`;
			item.documentation = new MarkdownString(`Настраивает ${kind == "header" ? "верхний" : "нижний"} колонтитул текущего раздела.`);
			res.push(item);
		}
	}
	const relativeReferences: Record<string, string> = {
		"#": "любой тип",
		"i#": "рисунок",
		"t#": "таблица",
		"c#": "листинг",
		"f#": "формула",
	};
	const referencePrefix = /\[[itcf]?#?$/.exec(linePrefix);
	if (referencePrefix && !isEscaped(linePrefix, referencePrefix.index))
	{
		for (const [tag, name] of Object.entries(relativeReferences))
		{
			const reference = `[${tag}]`;
			if (!reference.startsWith(referencePrefix[0])) continue;
			const item = new CompletionItem({ label: reference, description: `Следующий элемент: ${name}` }, CompletionItemKind.Reference);
			item.insertText = reference;
			const closingLength = /^#?\]/.exec(line.text.slice(position.character))?.[0].length || 0;
			item.range = new Range(position.translate(0, referencePrefix.index - position.character), position.translate(0, closingLength));
			item.documentation = new MarkdownString(
				(tag == "#"
					? "В начале заголовка или в подписи задаёт номер элемента. В тексте ссылается на следующий рисунок, таблицу, листинг или формулу."
					: `Ссылка на следующий элемент типа «${name}», пропуская элементы других типов.`) +
				` Поддерживает смещения: [${tag}+2], [${tag}-1].`,
			);
			res.push(item);
		}
	}
	return res;
}

const headingAttributeHelp = {
	section: "Центрирует заголовок и начинает блок с новой страницы. Счётчики глав и объектов по разделам сохраняются.",
	no_toc: "Исключает заголовок из оглавления.",
	fmt: "Выбирает оформление раздела при произвольном названии заголовка.",
};
const headingFormatHelp: Record<HeadingFormat, string> = {
	titlepage: "Оформляет заголовок как текст титульной страницы и добавляет разрыв после него.",
	abstract: "Добавляет статистику отчёта и оформляет ключевые слова.",
	toc: "Создаёт автоматическое оглавление с новой страницы.",
	terms: "Преобразует список терминов и определений в таблицу.",
	abbreviations: "Преобразует список сокращений в отдельные абзацы.",
	introduction: "Центрирует заголовок и начинает следующий раздел с новой страницы.",
	conclusion: "Центрирует заголовок и начинает заключение с новой страницы.",
	sources: "Оформляет список источников и ссылки на него в тексте.",
	appendices: "Начинает раздел приложений и нумерует следующие заголовки буквами.",
};

function headingAttributeAt(line: string, character: number)
{
	const marker = /^ {0,3}#{1,6}[ \t]+/.exec(line);
	if (!marker) return;
	const suffix = /[ \t]+\{([^{}]*)(\})?[ \t]*$/.exec(line);
	if (!suffix || !line.slice(marker[0].length, suffix.index).trim()) return;
	const listStart = suffix.index + suffix[0].indexOf("{") + 1;
	const listEnd = listStart + suffix[1]!.length;
	if (character < listStart || character > listEnd) return;

	const start = Math.max(listStart, line.lastIndexOf(",", character - 1) + 1);
	const nextComma = line.indexOf(",", character);
	const end = nextComma < 0 ? listEnd : Math.min(listEnd, nextComma);
	const text = line.slice(start, end);
	return {
		title: line.slice(marker[0].length),
		start, end, text,
		used: (line.slice(listStart, start) + line.slice(end, listEnd)).split(",").map(attribute => attribute.split("=")[0]!.trim()),
		closeOnInsert: !suffix[2] && end == listEnd,
	};
}

function completeHeadingAttribute(attribute: NonNullable<ReturnType<typeof headingAttributeAt>>, position: Position)
{
	const prefix = attribute.text.slice(0, position.character - attribute.start).trimStart();
	const end = Math.max(position.character, attribute.start + attribute.text.trimEnd().length);
	const format = /^fmt[ \t]*=[ \t]*([a-z]*)$/.exec(prefix);
	const choices = format
		? HEADING_FORMATS.map(name => [name, headingFormatHelp[name]] as const)
		: Object.entries(headingAttributeHelp);
	const typed = format ? format[1]! : prefix;
	return choices.filter(([name]) =>
		name.startsWith(typed) && !attribute.used.includes(format ? "fmt" : name),
	).map(([name, description]) =>
	{
		const key = name == "fmt" ? "fmt=" : name;
		const item = new CompletionItem(key, CompletionItemKind.Constant);
		item.range = new Range(position.line, position.character - typed.length, position.line, end);
		item.insertText = key + (attribute.closeOnInsert && name != "fmt" ? "}" : "");
		item.documentation = new MarkdownString(description);
		if (name == "fmt") item.command = { command: "editor.action.triggerSuggest", title: "Trigger Suggest" };
		return item;
	});
}

export function md_inlineCompletion(document: TextDocument, position: Position): InlineCompletionItem[] | undefined
{
	// if (!document.fileName.endsWith(".g.md")) return;
	if (position.line == 0) return;
	const line = document.lineAt(position);
	const lineText = line.text.trim();
	// const linePrefix = line.slice(0, position.character);
	if (lineText != "") return;

	const config = workspace.getConfiguration("md2gost");
	const isTableSepEnabled = config.get<boolean>("completion.tableSeparator", true);
	const isListItemEnabled = config.get<boolean>("completion.listItem", true);

	const prevLine = document.lineAt(position.line - 1).text;
	if (isTableSepEnabled && prevLine.includes("|") && (position.line - 2 < 0 || !document.lineAt(position.line - 2).text.trim().includes("|")))
	{
		return [
			new InlineCompletionItem(
				prevLine.replaceAll(/[^|]/g, "-"),
				new Range(position, position),
			),
		];
	}
	if (!isListItemEnabled) return;
	const m_olist = /^(\s*)(\d+)(\.|\))\s/.exec(prevLine);
	if (m_olist)
		return [
			new InlineCompletionItem(
				`${m_olist[1]}${parseInt(m_olist[2]) + 1}${m_olist[3]} `,
				line.range,
			),
		];
	const m_list = /^(\s*)(-|\*)\s/.exec(prevLine);
	if (m_list)
		return [
			new InlineCompletionItem(
				`${m_list[1]}${m_list[2]} `,
				line.range,
			),
		];
}

export function md_hover(document: TextDocument, position: Position): Hover | undefined
{
	// const range = document.getWordRangeAtPosition(position);
	// const word = document.getText(range);
	const line = document.lineAt(position).text;
	const headingAttribute = headingAttributeAt(line, position.character);
	if (headingAttribute && parseHeadingText(headingAttribute.title).suffix)
	{
		const key = headingAttribute.text.trim();
		const value = /^fmt[ \t]*=[ \t]*([a-z]+)$/.exec(key)?.[1];
		const description = value ? headingFormatHelp[value as HeadingFormat] : headingAttributeHelp[key as keyof typeof headingAttributeHelp];
		if (description)
		{
			const content = new MarkdownString("### Атрибут заголовка `" + key + "`\n\n" + description);
			const start = headingAttribute.start + headingAttribute.text.length - headingAttribute.text.trimStart().length;
			return new Hover(content, new Range(position.line, start, position.line, start + key.length));
		}
	}
	if (line.startsWith("!!rule"))
	{
		const lineNorm = line.replaceAll(/\s+/g, " ").trim().toLowerCase();

		for (const { keyword, doc, hint } of RulesFlat)
		{
			const keywords = typeof keyword == "string" ? [keyword] : keyword;
			for (const keyword of keywords)
			{
				if (!lineNorm.startsWith("!!rule " + keyword)) continue;
				const h = hint?.(keyword);
				const content = new MarkdownString();
				content.appendCodeblock("!!rule " + keyword);
				if (h) content.appendMarkdown(`\n\n${h}\n\n`);
				content.appendMarkdown(doc);
				return new Hover(content);
			}
		}
	}
	if (line.startsWith("!!section"))
	{
		const content = new MarkdownString();
		content.appendMarkdown("### Разрыв секции\n");
		content.appendText("Начинает раздел с новой страницы. Параметр margin задаёт поля в миллиметрах, margin default возвращает стандартные поля.");
		content.appendCodeblock(`
!!section unpaged
Секция без нумерации страниц

!!section from 3
Секция с нумерацией страниц начиная с 3

!!section landscape margin left 25 right 15
Альбомный раздел с заданными полями

!!section margin default
Раздел со стандартными полями
`.trim());
		return new Hover(content);
	}
	if (/^!!(header|footer|endheader|endfooter)\b/i.test(line.trim()))
	{
		const content = new MarkdownString();
		content.appendMarkdown("### Колонтитулы\n\n");
		content.appendMarkdown("Настраивают верхний или нижний колонтитул текущего раздела. Новый раздел создаётся только директивой `!!section`.\n\n");
		content.appendCodeblock("!!header align=center\nИнвентарный номер:<br>567.0004653-03 98 01-07\n!!endheader\n\n!!footer\n| № изменения: ____ | Стр. [!page] из [!pages] |\n|:--|--:|\n!!endfooter", "markdown");
		content.appendMarkdown("\n\nДля отключения используйте `!!header none` или `!!footer none`; `!!footer auto` возвращает автоматический номер страницы.");
		return new Hover(content);
	}
	const admonition = /^\s*:::(note|info|tip|warning|danger)(?:\[([^\]]*)\])?(?:\{([^}]*)\})?\s*$/i.exec(line);
	if (admonition)
	{
		const type = admonition[1]!.toLowerCase();
		const content = new MarkdownString();
		content.appendMarkdown(`### Admonition: \`${type}\`\n\n`);
		content.appendMarkdown("Блок не относится к требованиям ГОСТ, но помогает оформить заметку, рекомендацию, предупреждение или важное сообщение.\n\n");
		content.appendCodeblock(`:::${type}[Необязательный заголовок]{атрибуты}\nТекст блока\n:::`, "markdown");
		return new Hover(content);
	}
	if (line.startsWith("#"))
	{
		const lineNorm = line.trim().toUpperCase();
		for (const { keyword, doc } of Headings)
		{
			if (lineNorm != "# " + keyword) continue;
			return new Hover(new MarkdownString(doc));
		}
	}
}

export function md_inlineHints(document: TextDocument, range: Range): InlayHint[] | undefined
{
	const config = workspace.getConfiguration("md2gost");
	const isEnabled = config.get<boolean>("ui.inlayHints", true);
	if (!isEnabled) return;
	const hints: { position: number, label: string, paddingLeft?: boolean, paddingRight?: boolean }[] = [];
	const textFull = document.getText();
	const text = document.getText(range);
	const startOffset = document.offsetAt(range.start);
	const autoprefix = !/^!!rule\s+numbering\s+autoprefix\s+off\s*$/im.test(textFull);
	if (!autoprefix) return;
	const lazy = /^!!rule\s+numbering\s+lazy(|\s+on)\s*$/im.test(textFull);
	const sections = /^!!rule\s+numbering\s+sections(|\s+on)\s*$/im.test(textFull);

	const re_code = /^(```[^\s]+)(.*)$/gm;
	const codeMatches = Array.from(text.matchAll(re_code)).map(m => (
		{ m, index: m.index!, type: "code" as const }
	));

	const re_img = /^!\[(.*)\]\((.*)\)({(.*)})?$/gm;
	const imgMatches = Array.from(text.matchAll(re_img)).map(m => (
		{ m, index: m.index!, type: "img" as const }
	));

	const re_table = /(([^\n]*)([\n\r\s]*)\r?\n)[^\n]*\r?\n\|?(\s*:?-+:?\s*\|)+\s*:?-+:?\s*\|?$/gms;
	const tableMatches = Array.from(text.matchAll(re_table)).map(m => (
		{ m, index: m.index!, type: "table" as const }
	));

	const allMatches = [...codeMatches, ...imgMatches, ...tableMatches].sort((a, b) => a.index - b.index);

	for (const m of allMatches)
	{
		let num = sections ? "#.#" : "#";
		let { shift, text, prefix } =
			m.type == "code" ? { shift: m.m[1].length, text: m.m[2], prefix: "Листинг" }
				: m.type == "img" ? { shift: 2, text: m.m[1], prefix: "Рисунок" }
					: m.type == "table" ? { shift: 0, text: m.m[2], prefix: "Таблица" }
						: (() => { throw new Error("switch default"); })();
		if (m.type == "table" && (
			text.trim() == "" || /^!|^#|^```|^\*\s|^-\s|^\d+(\)|\.)\s|\|/.test(text)
		)) continue;
		let tag = /^(.*?)\[([a-zA-Zа-яА-ЯёЁ_\d]+|#)\]/.exec(text);
		if (!lazy && !tag) continue;
		let position = m.index + shift;
		prefix += " ";
		let paddingLeft = !!tag || m.type == "code";
		if (tag)
		{
			if (tag[1].trim().toLowerCase() == prefix.trim().toLowerCase())
			{
				prefix = "";
				num = "";
				paddingLeft = false;
				position += tag[0].length;
			}
			else if (tag[1].trim()) tag = null;
			else position += tag[0].length;
		}
		const lbl = text.slice(tag ? tag[0].length : 0);
		const ending = lbl.trim()[0] == "-" ? (lbl[0] == " " ? "" : " ") : (lbl[0] == " " ? " -" : " - ");
		const label = prefix + num + ending;
		if (label)
			hints.push({ position, label, paddingLeft: paddingLeft });
	}

	return hints.map(hint =>
	{
		const pos = document.positionAt(startOffset + hint.position);
		const h = new InlayHint(pos, hint.label, InlayHintKind.Type);
		h.paddingLeft = hint.paddingLeft;
		h.paddingRight = hint.paddingRight;
		return h;
	});
}

export class TableCodeLensProvider implements CodeLensProvider
{
	private _onDidChangeCodeLenses = new EventEmitter<void>();
	readonly onDidChangeCodeLenses = this._onDidChangeCodeLenses.event;

	refresh() { this._onDidChangeCodeLenses.fire(); };
	private re_sep = /^\|?(\s*:?-+:?\s*\|)+\s*:?-+:?\s*\|?$/;
	private re_sep_oneCol = /^\|\s*:?-+:?\s*\|$/;
	public provideCodeLenses(document: TextDocument): CodeLens[]
	{
		const config = workspace.getConfiguration("md2gost");
		const isEnabled = config.get<boolean>("tables.editor.enabled", true);
		if (!isEnabled) return [];
		const lenses: CodeLens[] = [];
		const trim = (line: string) =>
		{
			line = line.trim();
			if (line.at(0) == "|") line = line.slice(1);
			if (line.at(-1) == "|") line = line.slice(0, -1);
			return line.trim();
		};

		for (let i = 1; i < document.lineCount; i++)
		{
			const _line = document.lineAt(i).text;
			const line = trim(document.lineAt(i).text);
			if (!this.re_sep.test(line) && !this.re_sep_oneCol.test(_line)) continue;
			const prevLine = document.lineAt(i - 1);
			const cols = line.split("|");
			const header = trim(prevLine.text).split("|").map(v => v.trim());
			if (header.length != cols.length) continue;
			const headerFooterBlock = i > 2 && /^!!(footer|header)/.exec(document.lineAt(i - 2).text);
			const headerFooterBlockEnd = headerFooterBlock && `!!end${headerFooterBlock[1]}`;
			while (i < document.lineCount)
			{
				const line = document.lineAt(i).text;
				if (line.trim() == "" || (headerFooterBlockEnd && line.trim() == headerFooterBlockEnd)) break;
				i++;
			}
			const range = new Range(prevLine.range.start, document.lineAt(i - 1).range.end);
			lenses.push(new CodeLens(range, {
				title: "Edit table",
				tooltip: "Open table editor",
				command: "md2gost.edit_table",
				arguments: [document.uri, range],
			}));
		}
		return lenses;
	}

	public resolveCodeLens(codeLens: CodeLens): CodeLens
	{
		// codeLens.command = {
		// 	title: "Edit table",
		// 	tooltip: "Open table editor",
		// 	command: "md2gost.edit_table",
		// 	arguments: [document.uri, codeLens.range]
		// };
		return codeLens;
	}
}

export function addDiagnostic(context: ExtensionContext)
{
	const diagnosticCollection = languages.createDiagnosticCollection("md2gost");
	context.subscriptions.push(diagnosticCollection);

	function generateWarning(document: TextDocument)
	{
		const diagnostics: Diagnostic[] = [];

		for (let i = 0; i < document.lineCount; i++)
		{
			const line = document.lineAt(i);
			if (!line.text.startsWith("!!rule")) continue;

			const text = line.text.replaceAll(/\s+/g, " ").trim().toLowerCase();

			let rule = null as null | Rule;
			let value = "";
			for (const r of RulesFlat)
			{
				const keywords = typeof r.keyword == "string" ? [r.keyword] : r.keyword;
				for (const keyword of keywords)
				{
					if (!text.startsWith("!!rule " + keyword)) continue;
					rule = r;
					value = text.slice(("!!rule " + keyword).length).trim();
					break;
				}
				if (rule) break;
			}
			if (!rule)
			{
				addWarn(`Неизвестное правило: ${text}`);
				continue;
			}
			if (((rule.type == "int" || rule.type == "string") && rule.options) || rule.type == "bool")
			{
				const options = rule.type == "bool" ? ["", "on", "off"] : rule.options!;
				if (options.findIndex(v => String(v) == value) < 0)
					addWarn(`Wrong value: "${value}". Допустимые: ${options.join(", ")}`);
				continue;
			}
			if (rule.checker)
			{
				const err = rule.checker(value);
				if (err)
					addWarn(`Wrong value: "${value}". Требуется: ${err}`);
				continue;
			}
			if (rule.type == "string") continue;
			if (rule.type == "toggle")
			{
				if (value != "")
					addWarn(`Правило не принимает входный значений`);
				continue;
			}
			if (rule.type == "int")
			{
				if (isNaN(parseInt(value)))
					addWarn(`Wrong value: "${value}". Ожидается целое число`);
				continue;
			}
			if (rule.type == "float")
			{
				if (isNaN(parseFloat(value)))
					addWarn(`Wrong value: "${value}". Ожидается целое или дробное число`);
				continue;
			}
			rule.type satisfies never;

			function addWarn(text: string)
			{
				diagnostics.push(new Diagnostic(line.range, text, DiagnosticSeverity.Warning));
			}
		}
		diagnosticCollection.set(document.uri, diagnostics);
	};

	function run(editor: TextEditor | undefined)
	{
		if (editor && editor.document.fileName.endsWith(".g.md"))
		{
			generateWarning(editor.document);
		}
	}

	context.subscriptions.push(
		window.onDidChangeActiveTextEditor(editor => run(editor)),
	);
	run(window.activeTextEditor);
	context.subscriptions.push(
		workspace.onDidChangeTextDocument(event =>
		{
			const editor = window.activeTextEditor;
			if (editor && event.document == editor.document)
				run(editor);
		}),
	);
}

export class RenderDiagnosticCollection
{
	private readonly collection = languages.createDiagnosticCollection("md2gost-render");

	constructor(context: ExtensionContext)
	{
		context.subscriptions.push(this.collection, workspace.onDidChangeTextDocument(event => this.handleDocumentChange(event)));
	}

	public clear(document: TextDocument)
	{
		this.collection.delete(document.uri);
	}

	public addWarning(document: TextDocument, warning: string)
	{
		this.addDiagnostic(document, warning, DiagnosticSeverity.Warning);
	}

	public addError(document: TextDocument, error: string)
	{
		this.addDiagnostic(document, error, DiagnosticSeverity.Error);
	}

	private addDiagnostic(document: TextDocument, text: string, severity: DiagnosticSeverity)
	{
		const match = /^Line (\d+):\s*(.*)$/i.exec(text);
		if (!match) return;
		const line = parseInt(match[1]!) - 1;
		if (line < 0 || line >= document.lineCount) return;
		const diagnostic = new Diagnostic(document.lineAt(line).range, match[2]!, severity);
		diagnostic.source = "md2gost render";
		this.collection.set(document.uri, [...(this.collection.get(document.uri) || []), diagnostic]);
	}

	private handleDocumentChange(event: { document: TextDocument, contentChanges: readonly { range: Range, text: string }[] })
	{
		let diagnostics = this.collection.get(event.document.uri);
		if (!diagnostics?.length) return;

		for (const change of event.contentChanges)
		{
			const startLine = change.range.start.line;
			const endLine = change.range.end.line;
			const lineDelta = change.text.split("\n").length - 1 - (endLine - startLine);
			diagnostics = diagnostics.flatMap(diagnostic =>
			{
				const line = diagnostic.range.start.line;
				const isUnclosedBlock = /(?:Formula|Admonition|header|footer).*not closed/i.test(diagnostic.message);
				if (line >= startLine && line <= endLine || isUnclosedBlock && line <= startLine)
					return [];
				if (line <= endLine || lineDelta == 0) return [diagnostic];
				const range = new Range(line + lineDelta, diagnostic.range.start.character, diagnostic.range.end.line + lineDelta, diagnostic.range.end.character);
				const shifted = new Diagnostic(range, diagnostic.message, diagnostic.severity);
				shifted.source = diagnostic.source;
				return [shifted];
			});
		}
		this.collection.set(event.document.uri, diagnostics);
	}
}

export class FileDropProvider implements DocumentDropEditProvider
{
	async provideDocumentDropEdits(
		document: TextDocument,
		position: Position,
		dataTransfer: DataTransfer,
		token: CancellationToken,
	): Promise<DocumentDropEdit | undefined>
	{
		if (!document.fileName.endsWith(".g.md")) return;

		const dataTransferItem = dataTransfer.get("text/uri-list");
		if (!dataTransferItem) return undefined;

		const urlList = await dataTransferItem.asString();
		const uris = urlList.split(/\r?\n/).filter(Boolean);

		if (uris.length === 0) return undefined;

		const targetUri = Uri.parse(uris[0]);
		const targetPath = targetUri.fsPath;

		const ext = path.extname(targetPath).toLowerCase();
		if (ext !== ".pdf" && ext !== ".docx" && ext !== ".md") return undefined;

		const mdDir = path.dirname(document.uri.fsPath);
		let relativePath = path.relative(mdDir, targetPath);

		relativePath = relativePath.replace(/\\/g, "/");

		const insertText = `\n!!(${relativePath}){}\n`;

		return new DocumentDropEdit(insertText);
	}
}


function completeWord(text: string, word: string, rem: { v: string })
{
	if (text.toLowerCase() != word.slice(0, text.length).toLowerCase()) return false;
	rem.v = word.slice(text.length);
	return true;
}

const headingSelectors = repeat(5, n => `h${n + 1}`).map(v => [v, v + "+"]).flat();
function headingSelectorsHint(ln: string)
{
	const m = /headings h([1-6])(\+?)/.exec(ln);
	if (!m) return "";
	const level = m[1];
	const plus = m[2] == "+";
	return "*Стиль заголовка " + (
		{
			"1": "первого",
			"2": "второго",
			"3": "третьего",
			"4": "четвёртого",
			"5": "пятого",
			"6": "шестого",
		}[level]
	) + (plus ? " и последующих уровней*" : " уровня*");
}

interface Rule {
	keyword: string | string[],
	type: "bool" | "int" | "float" | "string" | "toggle",
	short: string,
	doc: string,
	sortText?: string,
	default?: string | (() => string),
	options?: string[],
	hint?: (line: string) => string,
	checker?: (line: string) => null | string,
	deprecated?: boolean,
}

interface RuleBlock {
	keyword: string,
	type: "block",
	options: string[],
	short: string,
	doc: string,
	sortText?: string,
	rules: Record<string, Rule>,
}

function prefixRuleKeyword(prefix: string, keyword: Rule["keyword"]): Rule["keyword"]
{
	const qualify = (word: string) => [prefix, word].filter(Boolean).join(" ");
	return typeof keyword == "string" ? qualify(keyword) : keyword.map(qualify);
}

const Rules: Record<string, RuleBlock | Rule> = {
	numbering_lazy: {
		keyword: "numbering lazy",
		type: "bool",
		short: "Ленивая автонумерация",
		doc: "Включить ленивую нумерацию\n\nКогда включено, более не нужно писать `[#]` в названиях картинок, таблиц и т.д. - добавляется автоматически",
		sortText: "1",
	},
	title: {
		keyword: "title",
		type: "string",
		short: "Заголовок документа",
		doc: "Указать заголовок документа\n\n- Синтаксис: `!!rule title <text>`\n- Пример: `!!rule title Мой Отчет` \n- По умолчанию: `Document`",
		default: "Document",
		sortText: "2",
	},
	author: {
		keyword: "author",
		type: "string",
		short: "Автор документа",
		default: "Student",
		doc: "Указать автора документа\n\n- Синтаксис: `!!rule author <name>`\n- Пример: `!!rule author Иван Иванов` \n- По умолчанию: `Student`",
	},
	backtick_mono_off: {
		keyword: "backtick_mono off",
		type: "toggle",
		short: "Не рендерить моношрифт",
		doc: "Рендерить ``` `монотекст` ``` как обычный текст\n\nПо умолчанию рендерится как курсив",
	},
	backtick_mono_on: {
		keyword: "backtick_mono on",
		type: "toggle",
		short: "Рендерить моношрифт",
		doc: "Рендерить ``` `монотекст` ``` как моношрифт\n\nПо умолчанию рендерится как курсив",
	},
	backtick_mono_outline: {
		keyword: "backtick_mono outline",
		type: "toggle",
		short: "Моношрифт в рамке",
		doc: "Рендерить ``` `монотекст` ``` как моношрифт в рамке\n\nПо умолчанию рендерится как курсив",
	},
	ctime: {
		keyword: "ctime",
		type: "string",
		short: "Указать время создания",
		doc: "Установить время создания\n- Синтаксис: `!!rule ctime <ISO 8601>`\n- Пример: `!!rule ctime 2026-02-18`\n- По умолчанию время создания `.g.md` файла.",
		sortText: "timeC",
		default: () =>
		{
			const date = new Date();
			const year = date.getFullYear();
			const month = String(date.getMonth() + 1).padStart(2, "0");
			const day = String(date.getDate()).padStart(2, "0");
			return `${year}-${month}-${day}`;
		},
		checker: v => isNaN(Date.parse(v)) ? "значение в формате ISO 8601" : null,
	},
	etime: {
		keyword: "etime",
		type: "int",
		short: "Указать время редактирования в минутах",
		doc: "Установить время редактирования\n- Синтаксис: `!!rule etime <int>`\n- Пример: `!!rule etime 123`\n- По умолчанию случайное число от 30 до 120.",
		sortText: "timeE",
		default: "210",
	},
	highlight_code: {
		keyword: "highlight code",
		short: "Подсветка синтаксиса",
		doc: "Включить подсветку синтаксиса в блоках кода.",
		type: "bool",
		deprecated: true,
	},
	mtime: {
		keyword: "mtime",
		type: "string",
		short: "Указать время изменения",
		doc: "Установить время изменения\n- Синтаксис: `!!rule mtime <ISO 8601>`\n- Пример: `!!rule mtime 2026-02-18T12:30:00`\n- По умолчанию время рендера.",
		sortText: "timeM",
		default: () =>
		{
			const date = new Date();
			const year = date.getFullYear();
			const month = String(date.getMonth() + 1).padStart(2, "0");
			const day = String(date.getDate()).padStart(2, "0");
			const hour = String(date.getHours()).padStart(2, "0");
			const minutes = String(date.getMinutes()).padStart(2, "0");
			const seconds = String(date.getSeconds()).padStart(2, "0");
			return `${year}-${month}-${day}T${hour}:${minutes}:${seconds}`;
		},
		checker: v => isNaN(Date.parse(v)) ? "значение в формате ISO 8601" : null,
	},
	numbering_autoprefix: {
		keyword: "numbering autoprefix",
		type: "bool",
		short: "Авто-добавление префикса",
		doc: "Авто-добавление префикса в подписях автонумерации\n\n- Синтаксис: `!!rule numbering autoprefix <on|off>`\n- Пример: `!!rule numbering autoprefix off`\n- По умолчанию: on",
		default: "off",
	},
	numbering_sections: {
		keyword: "numbering sections",
		type: "bool",
		short: "Нумерация объектов по разделам",
		doc: "Нумерация объектов в формате 1.1. Номер раздела берётся из начала заголовка любого уровня: `# 1 …`, `## 1. …`. Подразделы `1.1` и `1.1.` не сбрасывают счётчики. Без явных номеров разделов учитываются заголовки первого уровня.",
	},
	pages_offset: {
		keyword: "pages offset",
		type: "int",
		short: "Поправка счётчика страниц",
		doc: "Прибавить целое число к значению `[!pages]`. Можно указать отрицательную поправку.\n\n- Синтаксис: `!!rule pages offset <int>`\n- Пример: `!!rule pages offset +2`\n- По умолчанию: `0`",
		default: "0",
		checker: v => isSignedInteger(v) ? null : "целое число",
	},
	admonition: {
		keyword: "admonition",
		type: "block",
		options: ["all", "note", "info", "tip", "warning", "danger"],
		sortText: "xAdmonition",
		short: "Оформление блоков Admonition",
		doc: "Настроить оформление информационных блоков Admonition: отступы, фон, акцентный цвет, иконку и заголовок.\n\n- Синтаксис: `!!rule admonition <all|note|info|tip|warning|danger> <параметр> <значение>`\n- Пример: `!!rule admonition warning background #FFF3E0`\n- `all` — применить правило ко всем типам блоков.\n- `note`, `info`, `tip`, `warning`, `danger` — применить правило к указанному типу блока.",
		rules: {
			admonition_spacing_before: {
				keyword: "spacing before",
				type: "int",
				short: "Отступ перед Admonition",
				doc: "Установить интервал перед блоком Admonition.\n\n- Синтаксис: `!!rule admonition <all|note|info|tip|warning|danger> spacing before <int>`\n- Пример: `!!rule admonition warning spacing before 12`\n- Значение задаётся в пунктах.",
				default: "8",
			},
			admonition_spacing_after: {
				keyword: "spacing after",
				type: "int",
				short: "Отступ после Admonition",
				doc: "Установить интервал после блока Admonition.\n\n- Синтаксис: `!!rule admonition <all|note|info|tip|warning|danger> spacing after <int>`\n- Пример: `!!rule admonition all spacing after 12`\n- Значение задаётся в пунктах.",
				default: "8",
			},
			admonition_indent: {
				keyword: "indent",
				type: "float",
				short: "Левый отступ Admonition",
				doc: "Установить левый отступ блока Admonition.\n\n- Синтаксис: `!!rule admonition <all|note|info|tip|warning|danger> indent <float>`\n- Пример: `!!rule admonition note indent 1.25`\n- Значение задаётся в сантиметрах.",
				default: "1.25",
			},
			admonition_padding: {
				keyword: "padding",
				type: "string",
				short: "Внутренние отступы Admonition",
				doc: "Установить внутренние отступы блока.\n\n- Синтаксис: `!!rule admonition <all|note|info|tip|warning|danger> padding <horizontal> <vertical>`\n- Пример: `!!rule admonition info padding 10 6`\n- Значения задаются в пунктах.",
				default: "10 6",
				checker: value => /^\d+\s+\d+$/.test(value) ? null : "два целых числа: горизонтальный и вертикальный отступ",
			},
			admonition_background: {
				keyword: "background",
				type: "string",
				short: "Фон Admonition",
				doc: "Установить цвет фона блока.\n\n- Синтаксис: `!!rule admonition <all|note|info|tip|warning|danger> background #RRGGBB`\n- Пример: `!!rule admonition tip background #F2F8F2`",
				default: "#ffffff",
				checker: value => /^#[\da-f]{6}$/i.test(value) ? null : "цвет в формате #RRGGBB",
			},
			admonition_color: {
				keyword: "color",
				type: "string",
				short: "Акцентный цвет Admonition",
				doc: "Установить цвет полосы, иконки и, при включённом `title_color`, заголовка.\n\n- Синтаксис: `!!rule admonition <all|note|info|tip|warning|danger> color #RRGGBB`\n- Пример: `!!rule admonition danger color #C62828`",
				default: "#000000",
				checker: value => /^#[\da-f]{6}$/i.test(value) ? null : "цвет в формате #RRGGBB",
			},
			admonition_bar_width: {
				keyword: "bar_width",
				type: "float",
				short: "Толщина полосы Admonition",
				doc: "Установить толщину цветной полосы слева.\n\n- Синтаксис: `!!rule admonition <all|note|info|tip|warning|danger> bar_width <float>`\n- Пример: `!!rule admonition warning bar_width 3`\n- Значение задаётся в пунктах.",
				default: "2.25",
			},
			admonition_icon_size: {
				keyword: "icon size",
				type: "int",
				short: "Размер иконки Admonition",
				doc: "Установить размер иконки в заголовке блока.\n\n- Синтаксис: `!!rule admonition <all|note|info|tip|warning|danger> icon size <int>`\n- Пример: `!!rule admonition info icon size 14`\n- Значение задаётся в пикселях.",
				default: "16",
			},
			admonition_icon: {
				keyword: "icon",
				type: "bool",
				short: "Иконка Admonition",
				doc: "Включить или выключить иконку в заголовке блока.\n\n- Синтаксис: `!!rule admonition <all|note|info|tip|warning|danger> icon <on|off>`\n- Пример: `!!rule admonition note icon off`",
				default: "off",
			},
			admonition_title_color: {
				keyword: "title_color",
				type: "bool",
				short: "Окрашивание заголовка Admonition",
				doc: "Включить или выключить окрашивание заголовка акцентным цветом.\n\n- Синтаксис: `!!rule admonition <all|note|info|tip|warning|danger> title_color <on|off>`\n- Пример: `!!rule admonition info title_color off`",
				default: "off",
			},
			admonition_title: {
				keyword: "title",
				type: "string",
				short: "Заголовок Admonition по умолчанию",
				doc: "Изменить заголовок по умолчанию для блоков указанного типа. Явный заголовок в квадратных скобках имеет приоритет. Поддерживается синтаксис Markdown.\n\nПустой заголовок скрывает заголовок вместе с иконкой. Чтобы скрыть текст заголовка, но сохранить иконку, укажите невидимый символ `&nbsp;`.\n\n- Синтаксис: `!!rule admonition <all|note|info|tip|warning|danger> title <text>`\n- Пример: `!!rule admonition note title Важно`\n- Пример с Markdown: `!!rule admonition note title **Важно**`\n- Только иконка: `!!rule admonition note title &nbsp;`",
				default: "Заголовок *курсивом*",
			},
		},
	},
	rainbow: {
		keyword: "rainbow",
		type: "toggle",
		short: choice("Радужный текст", "Градиентная радуга", "Радуга-дуга", "Шейдерная дискотека", "Заклятие Разноцветия"),
		doc: choice(
			"### 🌈 Режим «Прощай, диплом!»\n\nТекст окрашивается в цвета, которых не должно существовать в стенах технического вуза.\n\n**Зачем это нужно:**\nЕсли вы внезапно осознали, что *Times New Roman* и отступы по 1.25 см — это оковы системы, и решили превратить свой диплом в афишу рейв-вечеринки.\n\n> ⚠️ **Внимание:** После активации защита диплома автоматически превращается в стендап.\n\n* **Эффект:** Радуга, боль, слёзы проверяющего\n* **ГОСТ:** Ушёл в монастырь.\n* **Рекомендация:** Включать только после фразы «да и пофиг уже»",
			"### 🌈 Убийца ГОСТа v1.0\n\nМощная функция в этом расширении, которая активно борется с его предназначением. Пока другие фичи расставляют ссылки и ровняют таблицы, эта – просто устраивает карнавал.\n\n**Технические характеристики:**\n* **Читаемость:** Отрицательная.\n* **Соответствие стандартам:** 0%.\n* **Уровень иронии:** Запредельный.\n\n**Инструкция:** Использовать в паре с `!!rule ctime`, чтобы внуки могли точно знать дату и время, когда вы решили перестать быть инженером.",
			"### 🌈 Спецэффект «Вырвиглаз»\n\nВаш первый шейдер, написанный в три часа ночи по туториалу индуса с YouTube. Код состоит из костылей, магии и отчаяния, но зато ОНО ПЕРЕЛИВАЕТСЯ.\n\n**Почему это в серьезном софте:**\nЭто ваша личная «пасхалка». Если заказчик требует «сделать красиво» и добавить «сочности» в отчет по бурению скважин — просто жмите сюда.\n\n* **FPS комиссии:** Падает до 1 кадра в секунду.\n* **Bake Lighting:** Не поможет, тут всё горит само.\n* **Коллизии:** Текст проходит сквозь границы адекватности.\n\n**Важно:** Если ваш диплом не хоррор — он им станет.",
			"### 🌈 Ошибка Трансмутации\n\nВы пытались создать идеальный отчет, но что-то пошло не так, и из котла вылезло ЭТО. Вместо свинцовой серьезности вы получили радужную ртуть.\n\n**Алхимические свойства:**\nЭта функция полностью следует закону эквивалентного обмена. Вы получаете «красоту», но теряете возможность защититься. Текст становится настолько ярким, что сквозь него видно, как плачет ваш научный руководитель.\n\n- **Стабильность:** Критически низкая.\n- **Класс заклинания:** Школа Иллюзий (уровень: Безнадёга).\n* **Урон по рассудку:** +100.\n\n**Предупреждение:** Не смешивать с `!!rule highlight code`, иначе возможен разрыв в пространстве-времени.",
		) + "\n\n### **🧙‍♂️ Резонанс с Демиургом**\nЧувствуете, что инструменту не хватает важной детали? Если у вас есть идея полезной функции, которая упростит жизнь или просто добавит немного магии — пишите в [приемную верховного алхимика](https://github.com/MixelTe/md2gost/issues).\n\n*Примечание: Рациональные предложения сразу попадают в свиток планов, а для реализации безумных идей автору требуется приступ внезапного вдохновения.*",
	},

	text_size: {
		keyword: "text size",
		type: "int",
		short: "Размер обычного текста",
		doc: "Установить размер шрифта для основного текста\n\n- Синтаксис: `!!rule text size <int>`\n- Пример: `!!rule text size 12`\n- По умолчанию: `14` пт",
		default: "14",
	},
	text_font: {
		keyword: "text font",
		type: "string",
		short: "Шрифт основного текста",
		doc: "Семейство шрифта для текста, заголовков, подписей, таблиц и колонтитулов. Например: `!!rule text font Liberation Serif`. По умолчанию: Times New Roman.",
		default: "Times New Roman",
	},
	text_line_spacing: {
		keyword: "text line_spacing",
		type: "float",
		short: "Межстрочный интервал текста",
		doc: "Установить межстрочный интервал для основного текста\n\n- Синтаксис: `!!rule text line_spacing <float>`\n- Пример: `!!rule text line_spacing 1`\n- По умолчанию: `1.5`",
		default: "1.25",
	},
	text_indent: {
		keyword: "text indent",
		type: "float",
		short: "Абзацный отступ текста",
		doc: "Установить величину отступа первой строки (красная строка)\n\n- Синтаксис: `!!rule text indent <float>`\n- Пример: `!!rule text indent 0.75`\n- По умолчанию: `1.25` см",
		default: "1.25",
	},
	text_spacing_after: {
		keyword: "text spacing after",
		type: "int",
		short: "Интервал после абзаца",
		doc: "Установить отступ после обычных абзацев\n\n- Синтаксис: `!!rule text spacing after <int>`\n- Пример: `!!rule text spacing after 8`\n- По умолчанию: `0` пт",
		default: "8",
	},
	headings_size: {
		keyword: headingSelectors.map(h => `headings ${h} size`),
		type: "int",
		short: "Размер заголовков",
		doc: "Установить размер заголовков\n\n- Синтаксис: `!!rule headings h<1-6>[+] size <int>`\n- Примеры:\n  - `!!rule headings h1 size 18` – установить размер 18 пт для заголовков первого уровня\n  - `!!rule headings h2+ size 14` – установить размер 14 пт для заголовков второго и последующих уровней\n- По умолчанию: `14` пт для всех заголовков",
		default: "14",
		hint: headingSelectorsHint,
	},
	headings_spacing_before: {
		keyword: headingSelectors.map(h => `headings ${h} spacing before`),
		type: "int",
		short: "Интервалы до заголовков",
		doc: "Установить интервал до заголовков\n\n- Синтаксис: `!!rule headings h<1-6>[+] spacing <before|after> <int>`\n- Пример: `!!rule headings h1 spacing before 10`\n- По умолчанию:\n  - h1 – before: `18` пт; after: `4` пт\n  - остальные – before: `8` пт; after: `4` пт",
		default: "4",
		hint: headingSelectorsHint,
	},
	headings_spacing_after: {
		keyword: headingSelectors.map(h => `headings ${h} spacing after`),
		type: "int",
		short: "Интервалы после заголовков",
		doc: "Установить интервал после заголовков\n\n- Синтаксис: `!!rule headings h<1-6>[+] spacing <before|after> <int>`\n- Пример: `!!rule headings h1 spacing after 10`\n- По умолчанию:\n  - h1 – before: `18` пт; after: `4` пт\n  - остальные – before: `8` пт; after: `4` пт",
		default: "4",
		hint: headingSelectorsHint,
	},
	headings_uppercase: {
		keyword: headingSelectors.map(h => `headings ${h} uppercase`),
		type: "bool",
		short: "Верхний регистр заголовков",
		doc: "Приводить заголовки к верхнему регистру\n\n- Синтаксис: `!!rule headings h<1-6>[+] uppercase`\n- Пример: `!!rule headings h1 uppercase`\n- По умолчанию: выключено для всех",
		hint: headingSelectorsHint,
	},
	headings_indent: {
		keyword: headingSelectors.map(h => `headings ${h} indent`),
		type: "string",
		short: "Отступ заголовков",
		doc: "Установить тип отступа заголовков\n\n- Синтаксис: `!!rule headings h<1-6>[+] indent <first_line|left>`\n- Пример: `!!rule headings h1 indent left`\n- По умолчанию: `first_line` для всех",
		default: "left",
		options: ["first_line", "left"],
		hint: headingSelectorsHint,
	},
	headings_alt_style_1: {
		keyword: "headings alt_style_1",
		type: "toggle",
		short: "Альтернативный стиль заголовков",
		doc: "Использовать готовый набор стилей заголовков\n\n- Синтаксис: `!!rule headings alt_style_1`\n- Может быть переопределён правилами ниже по документу\n- Эквивалентен набору стандартных `!!rule` для размеров, интервалов и выравнивания заголовков\n\n```\n!!rule headings h1+ indent left\n!!rule headings h1+ spacing after 10\n!!rule headings h1 size 18\n!!rule headings h1 uppercase\n!!rule headings h1 spacing before 0\n!!rule headings h2 size 16\n!!rule headings h2+ spacing before 15\n```",
	},
	hyphenation: {
		keyword: "hyphenation",
		type: "toggle",
		short: "Автоматические переносы",
		doc: "Включить автоматическую расстановку переносов\n\n- Синтаксис: `!!rule hyphenation`\n- По умолчанию: выключено",
	},
	table_title_style: {
		keyword: "table title style",
		type: "string",
		short: "Стиль названия таблицы",
		doc: "Установить начертание названия таблицы\n\n- Синтаксис: `!!rule table title style <normal|bold|italic>`\n- По умолчанию: `normal`",
		default: "italic",
		options: ["normal", "bold", "italic"],
	},
	table_title_size: {
		keyword: "table title size",
		type: "int",
		short: "Размер шрифта названия таблицы",
		doc: "Установить размер шрифта для названий таблиц\n\n- Синтаксис: `!!rule table title size <int>`\n- Пример: `!!rule table title size 12`\n- По умолчанию: наследуется от текста",
		default: "12",
	},
	table_title_align: {
		keyword: "table title align",
		type: "string",
		short: "Выравнивание названия таблицы",
		doc: "Установить выравнивание названий таблиц\n\n- Синтаксис: `!!rule table title align <left|center|right>`\n- Пример: `!!rule table title align right`\n- По умолчанию: влево",
		default: "right",
		options: ["left", "center", "right"],
	},
	table_spacing_before: {
		keyword: "table spacing before",
		type: "int",
		short: "Интервал перед названием таблицы",
		doc: "Установить отступ перед названием таблицы\n\n- Синтаксис: `!!rule table spacing before <int>`\n- Пример: `!!rule table spacing before 6`\n- По умолчанию: `0` пт",
		default: "6",
	},
	table_spacing_after: {
		keyword: "table spacing after",
		type: "int",
		short: "Интервал после таблицы",
		doc: "Установить отступ после таблицы\n\n- Синтаксис: `!!rule table spacing after <int>`\n- Пример: `!!rule table spacing after 6`\n- По умолчанию: `8` пт",
		default: "6",
	},
	table_heading_style: {
		keyword: "table heading style",
		type: "string",
		short: "Стиль заголовка таблицы",
		doc: "Установить начертание заголовков таблицы\n\n- Синтаксис: `!!rule table heading style <normal|bold|italic>`\n- Пример: `!!rule table heading style bold`\n- По умолчанию: `normal`",
		default: "bold",
		options: ["normal", "bold", "italic"],
	},
	table_heading_align: {
		keyword: "table heading align",
		type: "string",
		short: "Выравнивание заголовка таблицы",
		doc: "Установить выравнивание заголовков таблицы\n\n- Синтаксис: `!!rule table heading align <left|center|right|keep>`\n- Пример: `!!rule table heading align keep`\n- По умолчанию: `center`\n- `keep`: брать выравнивание столбцов из Markdown",
		default: "left",
		options: ["left", "center", "right", "keep"],
	},
	table_text_size: {
		keyword: "table text size",
		type: "int",
		short: "Размер текста таблицы",
		doc: "Установить размер шрифта текста таблицы\n\n- Синтаксис: `!!rule table text size <int>`\n- Пример: `!!rule table text size 10`\n- По умолчанию: `12` пт",
		default: "12",
	},
	table_text_line_spacing: {
		keyword: "table text line_spacing",
		type: "float",
		short: "Межстрочный интервал текста таблицы",
		doc: "Установить межстрочный интервал для текста внутри таблиц\n\n- Синтаксис: `!!rule table text line_spacing <float>`\n- Пример: `!!rule table text line_spacing 1`\n- По умолчанию: `1.25`",
		default: "1",
	},
	code_title_style: {
		keyword: "code title style",
		type: "string",
		short: "Стиль названия листинга",
		doc: "Установить начертание названия листинга\n\n- Синтаксис: `!!rule code title style <normal|bold|italic>`\n- По умолчанию: `normal`",
		default: "italic",
		options: ["normal", "bold", "italic"],
	},
	code_title_size: {
		keyword: "code title size",
		type: "int",
		short: "Размер шрифта названия листинга",
		doc: "Установить размер шрифта для названия листингов (кода)\n\n- Синтаксис: `!!rule code title size <int>`\n- Пример: `!!rule code title size 12`\n- По умолчанию: наследуется от текста",
		default: "12",
	},
	code_title_align: {
		keyword: "code title align",
		type: "string",
		short: "Выравнивание названия листинга",
		doc: "Установить выравнивание названий листингов\n\n- Синтаксис: `!!rule code title align <left|center|right>`\n- Пример: `!!rule code title align right`\n- По умолчанию: по ширине",
		default: "right",
		options: ["left", "center", "right"],
	},
	code_spacing_before: {
		keyword: "code spacing before",
		type: "int",
		short: "Интервал перед названием листинга",
		doc: "Установить отступ перед названием листинга\n\n- Синтаксис: `!!rule code spacing before <int>`\n- Пример: `!!rule code spacing before 8`\n- По умолчанию: `0` пт",
		default: "8",
	},
	code_spacing_after: {
		keyword: "code spacing after",
		type: "int",
		short: "Интервал после листинга",
		doc: "Установить отступ после блока листинга\n\n- Синтаксис: `!!rule code spacing after <int>`\n- Пример: `!!rule code spacing after 6`\n- По умолчанию: `8` пт",
		default: "6",
	},
	code_highlight: {
		keyword: "code highlight",
		type: "bool",
		short: "Подсветка кода",
		doc: "Включить подсветку синтаксиса кода\n\n- Синтаксис: `!!rule code highlight`\n- По умолчанию: выключено",
	},
	code_font: {
		keyword: "code text font",
		type: "string",
		short: "Шрифт листингов и моноширинных вставок",
		doc: "Семейство шрифта для листингов и вставок при `backtick_mono on` или `outline`. Например: `!!rule code text font Liberation Mono`. По умолчанию: Courier New.",
		default: "Courier New",
	},
	code_text_size: {
		keyword: "code text size",
		type: "int",
		short: "Размер текста листинга",
		doc: "Установить размер шрифта текста листинга\n\n- Синтаксис: `!!rule code text size <int>`\n- Пример: `!!rule code text size 10`\n- По умолчанию: `12` пт",
		default: "12",
	},
	code_text_line_spacing: {
		keyword: "code text line_spacing",
		type: "float",
		short: "Межстрочный интервал листинга",
		doc: "Установить межстрочный интервал текста листинга\n\n- Синтаксис: `!!rule code text line_spacing <float>`\n- Пример: `!!rule code text line_spacing 1.25`\n- По умолчанию: `1`",
		default: "1",
	},
	img_text_size: {
		keyword: "img text size",
		type: "int",
		short: "Размер шрифта подписи картинки",
		doc: "Установить размер шрифта для подписей к рисункам\n\n- Синтаксис: `!!rule img text size <int>`\n- Пример: `!!rule img text size 12`\n- По умолчанию: наследуется от текста",
		default: "12",
	},
	img_spacing_before: {
		keyword: "img spacing before",
		type: "int",
		short: "Интервал перед картинкой",
		doc: "Установить отступ перед изображением\n\n- Синтаксис: `!!rule img spacing before <int>`\n- Пример: `!!rule img spacing before 8`\n- По умолчанию: `0` пт",
		default: "8",
	},
	img_spacing_after: {
		keyword: "img spacing after",
		type: "int",
		short: "Интервал после подписи картинки",
		doc: "Установить отступ после абзаца подписи к рисунку или после изображения без подписи\n\n- Синтаксис: `!!rule img spacing after <int>`\n- Пример: `!!rule img spacing after 6`\n- По умолчанию: `8` пт",
		default: "6",
	},
	formula_font: {
		keyword: "formula font",
		type: "string",
		short: "Шрифт формул",
		doc: "Математический шрифт для строчных и блочных формул. Например: `!!rule formula font STIX Two Math`. По умолчанию: Cambria Math.",
		default: "Cambria Math",
	},
	formula_spacing_before: {
		keyword: "formula spacing before",
		type: "int",
		short: "Интервал перед формулой",
		doc: "Установить отступ перед блочной формулой\n\n- Синтаксис: `!!rule formula spacing before <int>`\n- Пример: `!!rule formula spacing before 6`\n- По умолчанию: `8` пт",
		default: "8",
	},
	formula_spacing_after: {
		keyword: "formula spacing after",
		type: "int",
		short: "Интервал после формулы",
		doc: "Установить отступ после блочной формулы\n\n- Синтаксис: `!!rule formula spacing after <int>`\n- Пример: `!!rule formula spacing after 6`\n- По умолчанию: `8` пт",
		default: "8",
	},
	list_unordered_style: {
		keyword: "list unordered style",
		type: "string",
		short: "Стиль ненумерованного списка",
		doc: "Установить стиль маркеров списка\n\n- Синтаксис: `!!rule list unordered style <dash|bullet|keep>`\n- `keep` – сохранять символ, использованный в исходном файле\n- Пример: `!!rule list unordered style keep`\n- По умолчанию: `dash`",
		default: "keep",
		options: ["dash", "bullet", "keep"],
	},
	list_ordered_style: {
		keyword: "list ordered style",
		type: "string",
		short: "Стиль нумерованного списка",
		doc: "Установить стиль нумерации списка\n\n- Синтаксис: `!!rule list ordered style <bracket|dot|keep>`\n- `keep` – сохранять символ, использованный в исходном файле\n- Пример: `!!rule list ordered style keep`\n- По умолчанию: `bracket`",
		default: "keep",
		options: ["bracket", "dot", "keep"],
	},
	list_autopunctuation: {
		keyword: "list autopunctuation",
		type: "bool",
		short: "Автопунктуация списков",
		doc: "Автоматически расставлять знаки препинания в элементах списка\n\n- Синтаксис: `!!rule list autopunctuation <on|off>`\n- Пример: `!!rule list autopunctuation off`\n- По умолчанию: `on`",
		default: "off",
	},
	typography: (() =>
	{
		function nbspRule(keyword: NbspGroup | "", short: string, description: string): Rule
		{
			const fullKeyword = prefixRuleKeyword("typography nbsp", keyword);
			return {
				keyword,
				type: "bool",
				default: "on",
				short,
				doc: `${description}\n\n- Синтаксис: \`!!rule ${fullKeyword} <on|off>\`\n- По умолчанию: \`on\``,
			};
		}
		return {
			keyword: "typography",
			type: "block",
			options: ["nbsp"],
			short: "Автоматическая типографика",
			doc: "Управление автоматическими неразрывными пробелами и дефисами. Явные `&nbsp;` и `‑` сохраняются.",
			rules: {
				nbsp_short_words: nbspRule("short_words", "Короткие служебные слова", "Связывает короткие служебные слова со следующим словом: для работы, в таблице."),
				nbsp_references: nbspRule("references", "Ссылки на элементы", "Связывает названия и номера элементов: рисунок 1, рис. 2; управляет пробелами перед [ref] и [!value]."),
				nbsp_abbreviations: nbspRule("abbreviations", "Структурные сокращения", "Связывает структурные сокращения и обозначения с номером: п. 1, № 5, § 2."),
				nbsp_standards: nbspRule("standards", "Стандарты", "Связывает обозначения стандартов: ГОСТ Р 123, ISO 9001."),
				nbsp_addresses: nbspRule("addresses", "Адреса", "Связывает адресные сокращения со следующим словом или числом: ул. Ленина, д. 10."),
				nbsp_years: nbspRule("years", "Годы", "Связывает год с сокращением: 2026 г., 2020–2026 гг."),
				nbsp_initials: nbspRule("initials", "Инициалы", "Связывает инициалы и фамилию: А. С. Пушкин."),
				nbsp_units: nbspRule("units", "Числа и единицы", "Связывает числа с единицами измерения: 10 кг, 25 %."),
				nbsp_dashes: nbspRule("dashes", "Пробел перед тире", "Ставит неразрывный пробел перед тире – или —, чтобы оно осталось на одной строке с предшествующим текстом."),
				nbsp_hyphens: nbspRule("hyphens", "Дефисы внутри слов", "Заменяет дефисы между буквами или цифрами на неразрывные, например в «веб-сервис» и UTF-8."),
				nbsp: nbspRule("", "Все автоматические неразрывные пробелы и дефисы", "Включает или отключает все группы автоматических неразрывных пробелов и дефисов."),
			},
		};
	})(),
	link_color: {
		keyword: "link color",
		type: "string",
		short: "Цвет гиперссылок",
		doc: "Цвет гиперссылок. \n\n- Синтаксис: `!!rule link color <RRGGBB>`. \n- По умолчанию `#0563c1`.",
		default: "#000000",
		checker: value => /^#[\da-f]{6}$/i.test(value) ? null : "цвет в формате #RRGGBB",
	},
	link_underline: {
		keyword: "link underline",
		type: "bool",
		short: "Подчёркивание гиперссылок",
		default: "off",
		doc: "Подчёркивание гиперссылок. \n\n- Синтаксис: `!!rule link underline <on|off>`. \n- По умолчанию `on`.",
	},
};
const RulesFlat = Object.values(Rules).map(rule => rule.type != "block" ? rule : rule.options.map(o =>
	Object.values(rule.rules).map(r => ({
		...r,
		keyword: prefixRuleKeyword(`${rule.keyword} ${o}`, r.keyword),
	}) as Rule),
)).flat(2);
const Headings: {
	keyword: string,
	text?: string,
	short: string,
	doc: string,
}[] = [{
	keyword: "РЕФЕРАТ",
	text: "\nКлючевые, слова, 5-15 ШТУК\n\nТекст реферата на одной странице.",
	short: "",
	doc: `### Раздел документа: Реферат
Ключевое слово для вставки реферата в документ.\n
При рендере добавляет строку с кол-вом страниц, картинок и т.д. Ключевые слова автоматически приводятся к верхнему регистру. Добавляется перенос страницы.\n
#### Требуемый формат раздела:
\`\`\`md
# РЕФЕРАТ
Ключевые, слова, 5-15 ШТУК

Текст реферата.
\`\`\`
#### Результат рендера:
\`\`\`md
# РЕФЕРАТ
Отчет x с., x рис., x табл., x лист., x источн.
КЛЮЧЕВЫЕ, СЛОВА, 5-15 ШТУК
Текст реферата на одной странице.
<разрыв страницы>
\`\`\``,
},
{
	keyword: "ОГЛАВЛЕНИЕ",
	short: "",
	doc: `### Раздел документа: Оглавление
Ключевое слово для вставки автогенерируемого оглавления с новой страницы.\n
#### Требуемый формат раздела:
\`\`\`md
# ОГЛАВЛЕНИЕ
\`\`\`
#### Результат рендера:
\`\`\`md
# ОГЛАВЛЕНИЕ
  ТЕРМИНЫ И ОПРЕДЕЛЕНИЯ................  5
  ПЕРЕЧЕНЬ СОКРАЩЕНИЙ И ОБОЗНАЧЕНИЙ....  6
  ВВЕДЕНИЕ.............................  7
  1 ОБЩИЕ СВЕДЕНИЯ.....................  8
	  1.1 Lorem ipsum dolor sit .......  8
	  1.2 Architect solute ex optic....  8
  ЗАКЛЮЧЕНИЕ .......................... 10
  СПИСОК ИСПОЛЬЗОВАННЫХ ИСТОЧНИКОВ .... 11
<разрыв страницы>
\`\`\``,
},
{
	keyword: "ТЕРМИНЫ И ОПРЕДЕЛЕНИЯ",
	text: "\n* Термин: Определение после двоеточия\n* Термин: Определение после двоеточия",
	short: "",
	doc: `### Раздел документа: Термины и определения
Ключевое слово для вставки терминов и определений в документ.\n
Термин отделяется двоеточием. При рендере список преобразуется в таблицу. Добавляется перенос страницы.\n
#### Требуемый формат раздела:
\`\`\`md
# ТЕРМИНЫ И ОПРЕДЕЛЕНИЯ
* Термин: Определение после двоеточия
* DOM: Объектная модель документа, обеспечивающая программный доступ к структуре HTML-страницы.
* Git: Система контроля версий, позволяющая отслеживать изменения в проекте и управлять разработкой.
\`\`\`
#### Результат рендера:
\`\`\`
# ПЕРЕЧЕНЬ СОКРАЩЕНИЙ И ОБОЗНАЧЕНИЙ
В настоящем отчете применяются следующие термины с соответствующими определениями.
Термин | Определение
-------|-------------
Термин | Определение после двоеточия
DOM    | Объектная модель документа, обеспечивающая программный доступ к структуре HTML-страницы.
Git    | Система контроля версий, позволяющая отслеживать изменения в проекте и управлять разработкой.
<разрыв страницы>
\`\`\``,
},
{
	keyword: "ПЕРЕЧЕНЬ СОКРАЩЕНИЙ И ОБОЗНАЧЕНИЙ",
	text: "\n* Обозначение - описание\n* Обозначение - описание",
	short: "",
	doc: `### Раздел документа: Перечень сокращений и обозначений
Ключевое слово для вставки перечня сокращений и обозначений в документ.\n
#### Требуемый формат раздела:
\`\`\`md
# ПЕРЕЧЕНЬ СОКРАЩЕНИЙ И ОБОЗНАЧЕНИЙ
* Обозначение - описание
* HTML - HyperText Markup Language
* JS - JavaScript
\`\`\`
#### Результат рендера:
\`\`\`
# ПЕРЕЧЕНЬ СОКРАЩЕНИЙ И ОБОЗНАЧЕНИЙ
В настоящем отчете применяют следующие сокращения и обозначения.
* Обозначение – описание
* HTML – HyperText Markup Language
* JS – JavaScript
<разрыв страницы>
\`\`\``,
},
{
	keyword: "ВВЕДЕНИЕ",
	short: "",
	doc: `### Раздел документа: Введение
Ключевое слово для вставки введения в документ.\n
#### Требуемый формат раздела:
\`\`\`md
# ВВЕДЕНИЕ
\`\`\`
#### Результат рендера:
\`\`\`
# ВВЕДЕНИЕ
Текст
<разрыв страницы>
\`\`\``,
},
{
	keyword: "ЗАКЛЮЧЕНИЕ",
	short: "",
	doc: `### Раздел документа: Заключение
Ключевое слово для вставки заключения в документ.\n
#### Требуемый формат раздела:
\`\`\`md
# ЗАКЛЮЧЕНИЕ
\`\`\`
#### Результат рендера:
\`\`\`
# ЗАКЛЮЧЕНИЕ
Текст
<разрыв страницы>
\`\`\``,
},
{
	keyword: "СПИСОК ИСПОЛЬЗОВАННЫХ ИСТОЧНИКОВ",
	text: "\n[id_источника] Источник\n[id_источника] Источник",
	short: "",
	doc: `### Раздел документа: Список использованных источников
Ключевое слово для вставки списка источников в документ.\n
Вместо номера источника указывается его id по которому далее можно ссылаться (см. автонимерация). При рендере источники сортируются в порядке первого упоминания в тексте документа.\n
Номера в группе ссылок \`[[id1], [id2]]\` выводятся по возрастанию.\n
#### Требуемый формат раздела:
\`\`\`md
# СПИСОК ИСПОЛЬЗОВАННЫХ ИСТОЧНИКОВ
[id_источника] Источник
[пособие] Куликов, А. А. Разработка интернет ресурсов : учебное пособие / А. А. Куликов, А. А. Русляков. — Москва : РТУ МИРЭА, 2023. — 306 с. — ISBN 978-5-7339-2047-4. — Текст : электронный // Лань : электронно-библиотечная система. — URL: https://e.lanbook.com/book/398264 (дата обращения: 18.11.2025). — Режим доступа: для авториз. пользователей.
[mdn] Документация MDN Web Docs [Электронный ресурс].: URL: https://developer.mozilla.org/, режим доступа: свободный (дата обращения: 18.11.2025).
\`\`\`
#### Результат рендера:
\`\`\`
# СПИСОК ИСПОЛЬЗОВАННЫХ ИСТОЧНИКОВ
1. Источник
2. Куликов, А. А. Разработка интернет ресурсов : учебное пособие / А. А. Куликов, А. А. Русляков. — Москва : РТУ МИРЭА, 2023. — 306 с. — ISBN 978-5-7339-2047-4. — Текст : электронный // Лань : электронно-библиотечная система. — URL: https://e.lanbook.com/book/398264 (дата обращения: 18.11.2025). — Режим доступа: для авториз. пользователей.
3. Документация MDN Web Docs [Электронный ресурс].: URL: https://developer.mozilla.org/, режим доступа: свободный (дата обращения: 18.11.2025).
\`\`\``,
},
{
	keyword: "ПРИЛОЖЕНИЯ",
	text: "\n## [id_приложения] Название приложения\n",
	short: "",
	doc: `### Раздел документа: Приложения
Ключевое слово для вставки приложений в документ.\n
При рендере подразделы преобразуются в Приложение А, Приложение Б и т.д. Внутренние элементы (листинги, изображения) нумеруются в соответствии с буквой приложения. Добавляется перенос страницы.\n
#### Требуемый формат раздела:
\`\`\`
# ПРИЛОЖЕНИЯ
## [id_приложения] Название приложения
Содержимое: картинки, таблицы, листинги
## [imgs] Графический материал
![[imgs_cat] Кот обыкновенный] (cat1.png)
\`\`\`
#### Результат рендера:
\`\`\`
# ПРИЛОЖЕНИЯ
Приложение А – Название приложения
Приложение Б – Графический материал
<разрыв страницы>

## Приложение А
	Название приложения
Содержимое: картинки, таблицы, листинги
<разрыв страницы>

## Приложение Б
	Графический материал
Рисунок Б.1 – Кот обыкновенный
<разрыв страницы>
\`\`\``,
},
];
for (const [alias, canonical] of [["СОДЕРЖАНИЕ", "ОГЛАВЛЕНИЕ"], ["СПИСОК ЛИТЕРАТУРЫ", "СПИСОК ИСПОЛЬЗОВАННЫХ ИСТОЧНИКОВ"]])
{
	const heading = Headings.find(value => value.keyword == canonical)!;
	Headings.push({ ...heading, keyword: alias, doc: heading.doc.replaceAll(canonical, alias) });
}
