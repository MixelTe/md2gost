import fs from "fs/promises";
import path from "path";
import { DEFAULT_MARGINS, Doc, NBSP_GROUPS, defaultNbspGroups, tableRow, type AdmonitionType, type DocHeaderFooter, type DocNode, type ImageSize, type NbspGroups, type NodeListItem, type NodeSectionBreak, type NodeTable, type PageMargins, type Rune, type RunicDoc } from "./doc";
import { findClosingBackticks, isEscaped, protectLinkAddresses } from "./inline";
import { getColumnWidths, parseTableHeading } from "./markdownTable";
import { createBraceScanner, preprocess, type TemplateExecOptions } from "./preprocessor";
import { parseHeadingText } from "./sections";
import { hslToHex, isSignedInteger, toCapitalCase, trimEnd, trimStart, type JSONDict, type JSONValue } from "./utils";

export async function parseMD(file: string, variables?: JSONDict, templateOptions: TemplateExecOptions = {}, checkFilesIsInsidePath: string | false = false, signal?: AbortSignal | null, logwarn: (msg: string) => void = console.warn)
{
	signal?.throwIfAborted();
	const preprocessed = await preprocess(file, variables, checkFilesIsInsidePath, templateOptions, signal, logwarn);
	signal?.throwIfAborted();
	const lines = preprocessed.split("\n");
	const doc = new Doc();
	const warnAt = (line: number, message: string) => logwarn(`Line ${doc.mapSourceLine(line)}: ${message}`);

	(function processLineSkips()
	{
		for (let i = 0; i < lines.length; i++)
		{
			const line = lines[i];
			if (line.at(0) != "\uE100") continue;
			const m = /\uE100(-?\d+)\uE101/.exec(line);
			if (!m)
			{
				lines[i] = line.replaceAll("\uE100", "").replaceAll("\uE101", "");
				continue;
			}
			lines[i] = line.slice(m?.[0].length);
			doc.addLineSkip(i + 1, parseInt(m[1]));
		}
	})();

	try
	{
		doc.title = toCapitalCase(trimEnd(path.parse(file).name, ".g"));
		const stats = await fs.stat(file);
		doc.ctime = stats.birthtime;
	}
	catch { }

	function parseList(text: string, parts: string[], ordered: boolean, level: number = 0)
	{
		const startIndex = isFinite(parseInt(parts[0])) ? parseInt(parts[0]) : 1;
		const mark = ordered ? (parts[1] == "." ? "." : ")") : (parts[1] == "*" ? "*" : "-");
		const node: DocNode = { type: "list", ordered, mark, startIndex, sourceLine: lineI, items: [{ type: "listItem", text, sourceLine: lineI }] };
		const P: Prefix = ordered ? "1)" : "*";
		function skipEmptyLines()
		{
			let emptyFound = false;
			for (let i = lineI; i < lines.length; i++)
			{
				let ln = parseLine(lines[i]!);
				if (ln.prefix == "\t") ln = parseLine(ln.text);

				if (ln.prefix == "" && ln.text == "") { emptyFound = true; continue; }
				if (ln.prefix == "" && !emptyFound) { lineI = i; return false; }
				if (ln.prefix == "*" || ln.prefix == "1)") { lineI = i; return false; }
				return true;
			}
			return true;
		}
		while (lineI < lines.length)
		{
			if (skipEmptyLines()) break;
			let ln = parseLine(lines[lineI]!);
			const last = node.items.at(-1);
			if (ln.level == level)
			{
				if (ln.prefix == "\t") ln = parseLine(ln.text);
				if (ln.prefix == "" && last?.type == "listItem")
					last.text += "\n" + ln.text;
				else if (ln.prefix == P)
					node.items.push({ type: "listItem", text: ln.text, sourceLine: lineI + 1 });
				else break;
			}
			else if (ln.level > level)
			{
				if (ln.level == level + 1) ln = parseLine(ln.text);
				if ((ln.prefix == "" || ln.prefix == "\t") && last?.type == "listItem")
					last.text += "\n" + ln.text;
				else if (ln.prefix == "*" || ln.prefix == "1)")
				{
					lineI++;
					node.items.push(parseList(ln.text, ln.parts, ln.prefix == "1)", level + 1));
					continue;
				}
				else break;
			}
			else break;
			lineI++;
		}
		return node;
	}
	function parseImg(parts: string[]): DocNode
	{
		const text = parts[0]!.replaceAll("\\n", "\n").trim() || undefined;
		const src = trimEnd(trimStart(parts[1]!, "<"), ">");
		return { type: "image", text, src, ...parseImageSize(parts[2] || ""), sourceLine: lineI };
	}
	function parseCode(text: string)
	{
		const header = text.split(" ");
		const title = header.slice(1).join(" ").trim() || undefined;
		const node: DocNode = { type: "code", lang: header[0]!, title, code: "", sourceLine: lineI };
		const code: string[] = [];
		while (lineI < lines.length)
		{
			const ln = lines[lineI++]!;
			if (ln.startsWith("```")) break;
			code.push(ln);
		}
		node.code = code.join("\n");
		return node;
	}
	async function parseExternalDoc(line: string, rawPath: string)
	{
		const sourceLine = lineI;
		const header = `!!(${rawPath})`;
		let nextLineI = lineI;
		let parameters = line.slice(line.indexOf(header) + header.length);
		while (/^(?:\s|<!-- -->)*$/.test(parameters) && nextLineI < lines.length)
			parameters = lines[nextLineI++]!;
		const opening = /^(?:\s|<!-- -->)*{/.exec(parameters);
		if (!opening)
		{
			doc.appendText(line.trim(), sourceLine);
			return;
		}
		parameters = parameters.slice(opening[0].length - 1);
		const findEnd = createBraceScanner();
		const parameterLines: string[] = [];
		let end = findEnd(parameters + "\n");
		while (end < 0 && nextLineI < lines.length)
		{
			parameterLines.push(parameters);
			parameters = lines[nextLineI++]!;
			end = findEnd(parameters + "\n");
		}
		if (end < 0)
		{
			warnAt(sourceLine, "Document insert is not closed");
			doc.appendText(line.trim(), sourceLine);
			return;
		}
		const { default: JSONC } = await import("jsonc-simple-parser");
		parameterLines.push(parameters.slice(0, end + 1));
		const parametersText = parameterLines.join("\n");
		let dict = {};
		try { dict = JSONC.parse(parametersText); }
		catch { warnAt(sourceLine, `Cant parse doc dict: ${parametersText.replaceAll("\n", " ")}`); }
		doc.appendNode({
			type: "externalDoc",
			path: trimEnd(trimStart(rawPath, "<", '"'), ">", '"'),
			dict: stringifyDict(dict),
			sourceLine,
		});
		lineI = nextLineI;
		const tail = parameters.slice(end + 1).trim();
		if (tail) doc.appendText(tail, lineI);
	}
	function parseSection(text: string): DocNode
	{
		const { options, valid } = parseSectionOptions(text);
		if (!valid && /\bmargin\b/i.test(text)) warnAt(lineI, "Invalid section margins");
		return { type: "sectionBreak", ...options, sourceLine: lineI };
	}
	function parseHeaderFooter(kind: "header" | "footer", options: string)
	{
		const value = options.trim().toLowerCase();
		if (value == "none" || (kind == "footer" && value == "auto"))
		{
			setHeaderFooter(kind, { type: value });
			return;
		}
		const align = (value == "" ? "left" : /^align=(left|center|right)$/.exec(value)?.[1]) as "left" | "center" | "right" | undefined;
		if (!align)
		{
			warnAt(lineI, `Wrong ${kind} options: "${options}". Expected align=left, align=center, align=right${kind == "footer" ? ", none, or auto" : ", or none"}.`);
			return;
		}
		const end = `!!end${kind}`;
		const content: string[] = [];
		const initialLineI = lineI;
		let closed = false;
		while (lineI < lines.length)
		{
			const line = lines[lineI++]!;
			if (line.trim().toLowerCase() == end)
			{
				closed = true;
				break;
			}
			if (line.trim() != "<!-- -->") content.push(line);
		}
		if (!closed)
		{
			lineI = initialLineI;
			warnAt(initialLineI, `${kind} block is not closed`);
			return;
		}
		const nodes: DocNode[] = [{ type: "text", text: content.join("\n").trim(), sourceLine: initialLineI + 1 }];
		findTables(nodes, false);
		const supported = nodes.filter((node): node is Extract<DocNode, { type: "text" | "table" }> => node.type == "text" || node.type == "table");
		if (supported.length != 1 || supported[0]?.type == "text" && !supported[0].text)
		{
			warnAt(initialLineI, `${kind} must contain text or one table`);
			return;
		}
		setHeaderFooter(kind, { type: "content", align, nodes: supported });

		function setHeaderFooter(kind: "header" | "footer", value: DocHeaderFooter)
		{
			let section: DocNode | undefined;
			for (let i = doc.nodes.length - 1; i >= 0; i--)
			{
				if (doc.nodes[i]?.type == "sectionBreak")
				{
					section = doc.nodes[i];
					break;
				}
			}
			if (section?.type == "sectionBreak") section[kind] = value;
			else doc[kind] = value;
		}
	}
	function parseAdmonition(parts: string[]): DocNode
	{
		const marker = parts[0]!;
		const type = parts[1]! as AdmonitionType;
		const title = parts[2]!;
		const attributes = parts[3]!;
		const content: string[] = [];
		const close = new RegExp(`^${marker}\\s*$`);
		const initialLineI = lineI;
		let closed = false;
		while (lineI < lines.length)
		{
			const line = lines[lineI++]!;
			if (close.test(line))
			{
				closed = true;
				break;
			}
			if (line.trim() != "<!-- -->") content.push(line);
		}
		if (!closed) warnAt(initialLineI, `Admonition "${type}" is not closed`);
		return { type: "admonition", admonitionType: type, title, text: content.filter(t => !!t.trim()).join("\n").trim(), attributes, sourceLine: initialLineI };
	}
	class RuleError extends Error { };
	function apllyRule(text: string)
	{
		text = text.trim().replaceAll(/\s+/g, " ");
		const textl = text.toLowerCase();
		const rules: Record<string, (v: string) => any> = {
			"highlight code": v => doc.code.highlight = true,  // deprecated
			"rainbow": v => doc.rainbow = true,
			"title": v => doc.title = v,
			"author": v => doc.author = v,
			"etime": v => doc.etime = tryParseInt(v),
			"ctime": v => doc.ctime = tryParseDate(v),
			"mtime": v => doc.mtime = tryParseDate(v),
			"numbering lazy": v => doc.numberingLazy = tryParseBool(v, true),
			"numbering sections": v => doc.numberingSections = tryParseBool(v, true),
			"numbering autoprefix": v => doc.numberingAutoprefix = tryParseBool(v, true),
			"pages offset": v => doc.totalPagesOffset = tryParseSignedInt(v),
			"backtick_mono": v => doc.backtickMono = choices(v, "italic", "off", "on", "outline"),
			"hyphenation": v => doc.hyphenation = true,
			"table title style": v => doc.table.title.style = choices(v, "normal", "bold", "italic"),
			"table title size": v => doc.table.title.size = tryParseInt(v),
			"table title align": v => doc.table.title.align = choices(v, "left", "center", "right"),
			"table spacing before": v => doc.table.spacing.before = tryParseInt(v),
			"table spacing after": v => doc.table.spacing.after = tryParseInt(v),
			"table heading style": v => doc.table.heading.style = choices(v, "normal", "bold", "italic"),
			"table heading align": v => doc.table.heading.align = choices(v, "left", "center", "right", "keep"),
			"table text size": v => doc.table.text.size = tryParseInt(v),
			"table text line_spacing": v => doc.table.text.line_spacing = tryParseFloat(v),
			"code title style": v => doc.code.title.style = choices(v, "normal", "bold", "italic"),
			"code title size": v => doc.code.title.size = tryParseInt(v),
			"code title align": v => doc.code.title.align = choices(v, "left", "center", "right"),
			"code spacing before": v => doc.code.spacing.before = tryParseInt(v),
			"code spacing after": v => doc.code.spacing.after = tryParseInt(v),
			"code highlight": v => doc.code.highlight = tryParseBool(v, true),
			"code text font": v => doc.code.text.font = v,
			"code text size": v => doc.code.text.size = tryParseInt(v),
			"code text line_spacing": v => doc.code.text.line_spacing = tryParseFloat(v),
			"list ordered style": v => doc.list.ordered.style = choices(v, "bracket", "dot", "keep"),
			"list unordered style": v => doc.list.unordered.style = choices(v, "dash", "bullet", "keep"),
			"list autopunctuation": v => doc.list.autopunctuation = tryParseBool(v, true),
			"headings alt_style_1": v =>
			{
				for (let i = 1 as 1 | 2 | 3 | 4 | 5 | 6; i <= 6; i++)
				{
					doc.headings[`h${i}`].indent_full = true;
					doc.headings[`h${i}`].spacing.after = 10;
					doc.headings[`h${i}`].spacing.before = 15;
				}
				doc.headings.h1.size = 18;
				doc.headings.h1.uppercase = true;
				doc.headings.h1.spacing.before = 0;
				doc.headings.h2.size = 16;
			},
			"text size": v => doc.text.size = tryParseInt(v),
			"text font": v => doc.text.font = v,
			"text line_spacing": v => doc.text.line_spacing = tryParseFloat(v),
			"text indent": v => doc.text.indent = tryParseFloat(v),
			"text spacing after": v => doc.text.spacing.after = tryParseInt(v),
			"img text size": v => doc.img.text.size = tryParseInt(v),
			"img spacing before": v => doc.img.spacing.before = tryParseInt(v),
			"img spacing after": v => doc.img.spacing.after = tryParseInt(v),
			"formula font": v => doc.formula.font = v,
			"formula spacing before": v => doc.formula.spacing.before = tryParseInt(v),
			"formula spacing after": v => doc.formula.spacing.after = tryParseInt(v),
			...Object.fromEntries(NBSP_GROUPS.map(group => [`typography nbsp ${group}`, (v: string) => doc.typography.nbsp[group] = tryParseBool(v)])),
			"typography nbsp": v => NBSP_GROUPS.forEach(group => doc.typography.nbsp[group] = tryParseBool(v)),
			"link color": v => doc.link.color = tryParseColor(v),
			"link underline": v => doc.link.underline = tryParseBool(v, true),
		};
		const reRules: { re: RegExp, n: (m: RegExpExecArray) => { rule: string, value: string }, f: (m: RegExpExecArray) => void }[] = [
			{
				re: /^(admonition (all|note|info|tip|warning|danger) (spacing (before|after)|padding|indent|background|color|bar_width|icon size|icon|title_color|title))(.*)/,
				n: m => ({ rule: m[1], value: (m.at(-1) || "").trim() }), f(m)
				{
					const type = m[2] as AdmonitionType | "all";
					const property = m[3];
					const value = (m.at(-1) || "").trim();
					const valueKeepCase = text.slice(m[1]!.length).trim();
					const types: AdmonitionType[] = type == "all" ? ["note", "info", "tip", "warning", "danger"] : [type];
					for (const type of types)
					{
						const style = doc.admonition[type];
						if (property == "spacing before") style.spacing.before = tryParseInt(value);
						else if (property == "spacing after") style.spacing.after = tryParseInt(value);
						else if (property == "indent") style.indent = tryParseFloat(value);
						else if (property == "padding")
						{
							const padding = value.split(" ").map(tryParseInt);
							if (padding.length != 2) throw new RuleError("Two values are required: horizontal vertical");
							style.padding = { top: padding[1]!, right: padding[0]!, bottom: padding[1]!, left: padding[0]! };
						}
						else if (property == "background") style.background = tryParseColor(value);
						else if (property == "color") style.color = tryParseColor(value);
						else if (property == "bar_width") style.bar_width = tryParseFloat(value);
						else if (property == "icon size") style.icon_size = tryParseInt(value);
						else if (property == "icon") { choices(value, "on", "off"); style.icon = value == "on"; }
						else if (property == "title_color") { choices(value, "on", "off"); style.title_color = value == "on"; }
						else if (property == "title") style.title = valueKeepCase;
					}
				},
			},
			{
				re: /^(headings (h[1-6])(\+?) (size|spacing (before|after)|uppercase|indent))(.*)/,
				n: m => ({ rule: m[1], value: (m.at(-1) || "").trim() }), f(m)
				{
					const level = parseInt(m[2][1]);
					const plus = m[3] == "+";
					const property = m[4];
					const value = (m.at(-1) || "").trim();
					for (let i = level as 1 | 2 | 3 | 4 | 5 | 6; i <= (plus ? 6 : level); i++)
					{
						const h = doc.headings[`h${i}`];
						if (property == "size") h.size = tryParseInt(value);
						else if (property == "spacing before") h.spacing.before = tryParseInt(value);
						else if (property == "spacing after") h.spacing.after = tryParseInt(value);
						else if (property == "uppercase") { choices(value, "", "on", "off"); h.uppercase = !value || value == "on"; }
						else if (property == "indent") h.indent_full = choices(value, "first_line", "left") == "left";
					}
				},
			},
		];

		const rulePrefix = Object.keys(rules).find(prefix =>
			textl.startsWith(prefix) && !textl.slice(prefix.length)[0]?.trim(),
		);
		const reRule = rulePrefix ? undefined : reRules.map(({ re, f, n }) => ({ f, n, m: re.exec(textl) })).find(({ m }) => !!m);
		const applyRule = rulePrefix ?
			() => rules[rulePrefix](text.slice(rulePrefix.length).trim()) :
			reRule ? () => reRule.f(reRule.m!) : undefined;
		if (applyRule)
		{
			try { applyRule(); }
			catch (e)
			{
				let rule = rulePrefix;
				let value = rulePrefix && text.slice(rulePrefix.length);
				if (reRule)
				{
					const n = reRule.n(reRule.m!);
					rule = n.rule;
					value = n.value;
				}
				if (e instanceof RuleError) warnAt(lineI, `Rule "${rule}" wrong value: "${value}". ${e.message}`);
				else throw e;
			}
		}
		else
		{
			warnAt(lineI, `Wrong rule: "${text}"`);
		}

		function tryParseInt(v: string)
		{
			const num = parseInt(v);
			if (!isFinite(num)) throw new RuleError("Only integers are allowed");
			return num;
		}
		function tryParseSignedInt(v: string)
		{
			if (!isSignedInteger(v)) throw new RuleError("Only integers are allowed");
			return Number(v);
		}
		function tryParseFloat(v: string)
		{
			const num = parseFloat(v);
			if (!isFinite(num)) throw new RuleError("Only integers and floats are allowed");
			return num;
		}
		function tryParseDate(v: string)
		{
			const date = new Date(v);
			if (!isFinite(date.valueOf())) throw new RuleError("Only ISO 8601 date is allowed");
			return date;
		}
		function tryParseColor(v: string)
		{
			const color = /^#?([\da-f]{6})$/i.exec(v)?.[1];
			if (!color) throw new RuleError("Only #RRGGBB colors are allowed");
			return color.toLowerCase();
		}
		function choices<V extends string>(v: string, ...vars: V[]): V
		{
			if (vars.includes(v as any)) return v as unknown as V;
			throw new RuleError("Allowed: " + vars.join(", "));
		}
		function tryParseBool(v: string, def: boolean | null = null)
		{
			if (def !== null && v == "") return def;
			choices(v, "on", "off");
			return v == "on";
		}
	}
	function skipComment()
	{
		while (lineI - 1 < lines.length && !lines[lineI - 1]!.includes("-->"))
			lineI++;
	}

	let lineI = 0;
	while (lineI < lines.length)
	{
		const line = lines[lineI++]!;
		const { prefix, text, parts } = parseLine(line);
		try
		{
			switch (prefix)
			{
				case "#":
				case "##":
				case "###":
				case "####":
				case "#####":
				case "######":
				{
					const heading = parseHeadingText(text);
					doc.appendTitle(heading.text, prefix.length, lineI, heading.attributes);
					break;
				}
				case "*": doc.appendNode(parseList(text, parts, false)); break;
				case "1)": doc.appendNode(parseList(text, parts, true)); break;
				case "Img": doc.appendNode(parseImg(parts)); break;
				case "Code": doc.appendNode(parseCode(text)); break;
				case "Doc": await parseExternalDoc(line, parts[0]!); break;
				case "Admonition": doc.appendNode(parseAdmonition(parts)); break;
				case "Comment": skipComment(); break;
				case "!!section": doc.appendNode(parseSection(text)); break;
				case "!!header": parseHeaderFooter("header", text); break;
				case "!!footer": parseHeaderFooter("footer", text); break;
				case "!!rule": apllyRule(text); break;
				case "---": doc.appendNode({ type: "pageBreak", sourceLine: lineI }); break;

				case "":
				case "\t":
					const last = doc.nodes.at(-1);
					if (line.trim() != "" && last?.type == "text")
					{
						if (last.text == "") last.sourceLine = lineI;
						else last.text += "\n";
						last.text += line.trim();
					}
					else doc.appendText(line.trim(), lineI);
					break;

				default:
					prefix satisfies never;
					throw new Error("switch default");
			}
		}
		catch (error)
		{
			const message = error instanceof Error ? error.message : String(error);
			throw new Error(`Line ${lineI}: ${message}`, { cause: error });
		}
	}

	doc.nodes.forEach(node =>
	{
		if (node.type == "admonition" && node.title == "\n")
			node.title = doc.admonition[node.admonitionType].title;
	});
	doc.nodes = doc.nodes.filter(n => n.type != "text" || n.text != "");
	findMath(doc.nodes, warnAt); // keep before table recognition so `|` inside LaTex is inert.
	findTables(doc.nodes);

	return doc;
}

type Prefix = "" | "#" | "##" | "###" | "####" | "#####" | "######" | "*" | "1)" | "---" | "\t" | "Img" | "Code" | "Doc" | "Comment" | "Admonition" | "!!section" | "!!header" | "!!footer" | "!!rule";
export function parseLine(line: string): { prefix: Prefix, text: string, level: number, parts: string[] }
{
	let level = 0;
	while (line.startsWith("    ") || line.startsWith("\t"))
	{
		if (line.startsWith("    ")) line = line = line.slice(4);
		else if (line.startsWith("\t")) line = line.slice(1);
		level++;
	}
	const insert = /^!!\(([^{}\r\n]*)\)\s*(?:{|$)/.exec(line.trim());
	if (insert) return { prefix: "Doc", text: line.trim(), level, parts: [insert[1]!] };
	if (level > 0) return { prefix: "\t", text: line.trim(), level, parts: [] };
	if (/^\s*---+\s*$/.test(line)) return { prefix: "---", text: "", level, parts: [] };
	const splited = line.trim().split(/\s/);
	let prefix = splited[0]!.toLowerCase();
	const text = splited.slice(1).join(" ");
	let parts: string[] = [];
	if (prefix.startsWith("!"))
	{
		const m_img = /^!\[(.*)\]\((.*)\)({(.*)})?/.exec(line);
		if (m_img) return {
			prefix: "Img",
			text: line.trim(),
			level,
			parts: [m_img[1]!, m_img[2]!, m_img[4]!],
		};
	}
	if (prefix == "-" || prefix == "*")
	{
		parts = ["", prefix];
		prefix = "*";
	}
	if ((prefix.endsWith(".") || prefix.endsWith(")")) && !isEscaped(prefix, prefix.length - 1))
	{
		const index = parseInt(prefix.slice(0, -1));
		if (isFinite(index))
		{
			parts = [`${index}`, prefix.at(-1) || ")"];
			prefix = "1)";
		}
	}
	if (prefix.startsWith("```")) return { prefix: "Code", text: line.trim().slice(3), level, parts };
	const m_admonition = /^(:{3,})(note|info|tip|warning|danger)(?:\[([^\]]*)\])?(?:\{([^}]*)\})?\s*$/i.exec(line.trim());
	if (m_admonition) return {
		prefix: "Admonition",
		text: "",
		level,
		parts: [m_admonition[1]!, m_admonition[2]!.toLowerCase(), m_admonition[3] ?? "\n", m_admonition[4] || ""],
	};
	if (prefix.startsWith("<!--")) return { prefix: "Comment", text: line.trim().slice("<!--".length).trim(), level, parts };
	if (["#", "##", "###", "####", "#####", "######", "*", "1)", "!!section", "!!header", "!!footer", "!!rule"].includes(prefix))
		return { prefix: prefix as Prefix, text, level: 0, parts };
	return { prefix: "", text: line.trim(), level, parts };
}

export function parseImageSize(text: string): ImageSize
{
	const match = /^(?:(\d+(?:\.\d+)?)(%)?)?(?:\s*x\s*(?:(\d+(?:\.\d+)?)(%)?)?)?$/i.exec(text.trim());
	const pixelOrPercent = (value: number) => Number.isFinite(value) && value > 0 ? value : null;
	const size: ImageSize = { width: pixelOrPercent(Number(match?.[1])), height: pixelOrPercent(Number(match?.[3])) };
	if (match?.[2]) size.widthPercent = true;
	if (match?.[4]) size.heightPercent = true;
	return size;
}

export function parseSectionOptions(text: string)
{
	const words = text.toLowerCase().match(/\S+/g) || [];
	const options: Pick<NodeSectionBreak, "orientation" | "pageStart" | "margins"> = { orientation: null, pageStart: null };
	let valid = true;
	for (let i = 0; i < words.length;)
	{
		const word = words[i++];
		if (word == "landscape" || word == "portrait") options.orientation = word;
		else if (word == "unpaged") options.pageStart = -1;
		else if (word == "from" && /^\d+$/.test(words[i] || ""))
		{
			const start = Number(words[i++]);
			if (Number.isFinite(start)) options.pageStart ??= start;
			else valid = false;
		}
		else if (word == "margin")
		{
			if (words[i] == "default")
			{
				options.margins = "default";
				i++;
				continue;
			}
			const first = i;
			const sides = options.margins == "default" ? { ...DEFAULT_MARGINS } : { ...options.margins };
			while (Object.hasOwn(DEFAULT_MARGINS, words[i] || ""))
			{
				const side = words[i++] as keyof PageMargins;
				const value = words[i] || "";
				if (!/^\d+(?:\.\d+)?$/.test(value) || !Number.isFinite(Number(value)))
				{
					valid = false;
					break;
				}
				sides[side] = Number(value);
				i++;
			}
			if (i == first) valid = false;
			options.margins = sides;
		}
		else valid = false;
	}
	if (!valid) delete options.margins;
	return { options, valid };
}

export function stringifyDict(dict: Record<string, JSONValue>)
{
	const r = {} as Record<string, string>;
	for (const key in dict)
	{
		let v = dict[key];
		if (typeof v == "string" || typeof v == "boolean" || typeof v == "number")
		{
			r[key] = `${v}`;
			continue;
		}
		if (!v) continue;
		if (v instanceof Array)
		{
			const d = {} as Record<string, JSONValue>;
			v.forEach((v, i) => d[`${i}`] = v);
			v = d;
		}
		const d = stringifyDict(v);
		for (const k in d)
			r[key + "." + k] = d[k];
	}
	return r;
}

function findTables(nodes: DocNode[], hasHeader: boolean = true)
{
	const re_sep = /^(\s*:?-+:?\s*(?<!\\)\|)+\s*:?-+:?\s*$/;
	const re_sep_oneCol = /^\|\s*:?-+:?\s*\|$/;
	const trim = (line: string) =>
	{
		line = line.trim();
		if (line.at(0) == "|") line = line.slice(1);
		if (line.at(-1) == "|") line = line.slice(0, -1);
		return line.trim();
	};

	for (let i = 0; i < nodes.length; i++)
	{
		const node = nodes[i]!;
		if (node.type != "text") continue;
		const lines = node.text.split("\n");
		const offset = lines[0].includes("|") ? 0 : 1;
		if (lines.length < 2 + offset) continue;
		const sep = trim(lines[1 + offset]!);
		if (!re_sep.test(sep) && !re_sep_oneCol.test(lines[1 + offset]!)) continue;
		const cols = sep.split("|");
		const header = trim(lines[offset]!).split(/(?<!\\)\|/).map(v => v.trim());
		if (header.length != cols.length) continue;
		const align = cols.map(v => v.trim()).map(v =>
			v.startsWith(":") && v.endsWith(":") ? "c" :
				v.endsWith(":") ? "r" : "l" as const);
		let sourceLine = node.sourceLine + offset;
		const headings = header.map(parseTableHeading);
		const widths = headings.map(heading => heading.width);
		const rows = [tableRow(sourceLine++, ...headings.map(heading => heading.text))];
		for (const line of lines.slice(2 + offset))
		{
			const row = trim(line).split(/(?<!\\)\|/).map(v => v.trim());
			while (row.length < cols.length) row.push("");
			while (widths.length < row.length) widths.push(undefined);
			rows.push(tableRow(++sourceLine, ...row));
		}
		const table: NodeTable = { type: "table", align, rows, sourceLine: node.sourceLine };
		const columnWidths = getColumnWidths(widths);
		if (columnWidths) table.columnWidths = columnWidths;
		if (!hasHeader) table.header = false;
		nodes.splice(i, 1, table);
		const prev = nodes[i - 1];
		if (offset > 0)
		{
			table.title = lines[0];
		}
		else if (prev?.type == "text")
		{
			nodes.splice(i - 1, 1);
			table.title = prev.text;
			i--;
		}
	}
}

function findMath(nodes: DocNode[], warnAt: (line: number, message: string) => void)
{
	for (let i = 0; i < nodes.length; i++)
	{
		const node = nodes[i];
		if (node?.type != "text") continue;
		const lines = node.text.split("\n");
		const replacement: DocNode[] = [];
		let text: string[] = [];
		let textStart = 0;
		const flush = () =>
		{
			if (text.length)
				replacement.push({ type: "text", text: text.join("\n"), sourceLine: (node.sourceLine ?? 0) + textStart });
			text = [];
		};

		for (let line = 0; line < lines.length; line++)
		{
			if (lines[line]?.trim() != "$$")
			{
				if (!text.length) textStart = line;
				text.push(lines[line]!);
				continue;
			}

			const start = line;
			let end = line + 1;
			while (end < lines.length && lines[end]?.trim() != "$$") end++;
			if (end >= lines.length)
			{
				warnAt((node.sourceLine ?? 0) + start, "Formula is not closed");
				if (!text.length) textStart = line;
				text.push(lines[line]!);
				continue;
			}
			let id: string | undefined;
			let manualNumber: string | undefined;
			const idMatch = /^\s*(\[[a-zA-Zа-яА-ЯёЁ_\d#]+\])\s*$/.exec(text.at(-1) || "");
			const numberMatch = /^\s*(\(.*\))\s*$/.exec(text.at(-1) || "");
			if (idMatch) { id = `(${idMatch[1]})`; text.pop(); }
			else if (numberMatch) { manualNumber = numberMatch[1]; text.pop(); }
			flush();
			replacement.push({
				type: "math",
				latex: lines.slice(start + 1, end).join("\n").trim(),
				title: id ?? manualNumber,
				sourceLine: (node.sourceLine ?? 0) + start,
			});
			line = end;
			textStart = end + 1;
		}
		flush();
		if (replacement.some(n => n.type == "math"))
		{
			nodes.splice(i, 1, ...replacement);
			i += replacement.length - 1;
		}
	}
}

export function runifyDoc(doc: Doc): RunicDoc
{
	function runifyNode(node: DocNode | NodeListItem)
	{
		if ("text" in node && node.text !== undefined)
			node.text = runifyText(node.text, doc.rainbow, doc.typography?.nbsp) as any;
		if ("title" in node && node.title !== undefined)
			node.title = runifyText(node.title, doc.rainbow, doc.typography?.nbsp) as any;
		if (node.type == "table")
			node.rows.forEach(row => row.forEach(runifyNode));
		if (node.type == "list")
			node.items.forEach(runifyNode);
		if (node.type == "sectionBreak")
		{
			runifyHeaderFooter(node.header);
			runifyHeaderFooter(node.footer);
		}
	}
	doc.nodes.forEach(runifyNode);
	runifyHeaderFooter(doc.header);
	runifyHeaderFooter(doc.footer);
	return doc as RunicDoc;

	function runifyHeaderFooter(value: DocHeaderFooter | undefined)
	{
		if (value?.type != "content") return;
		value.nodes.forEach(runifyNode);
	}
}

let rainbowI = 0;
function runifyText(text: string, rainbow = false, nbsp: NbspGroups = defaultNbspGroups()): Rune[]
{
	const formulas: string[] = [];
	const codeSpans: string[] = [];
	const literals: string[] = [];
	const protect = (value: string) => `\uE004${literals.push(value) - 1}\uE005`;
	const restore = (value: string) => value.replace(/\uE004(\d+)\uE005/g, (_, index: string) => literals[Number(index)]!);
	text = protectLinkAddresses(text, protect).replace(/<(\uE004\d+\uE005)>/g, "$1");

	let preprocessedText = "";

	for (let i = 0; i < text.length;)
	{
		if (text[i] == "\\" && /[!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~]/.test(text[i + 1] || ""))
		{
			preprocessedText += protect(text[i + 1]!);
			i += 2;
			continue;
		}
		if (text[i] == NBSP)
		{
			preprocessedText += protect(NBSP);
			i++;
			continue;
		}
		if (text[i] == "`")
		{
			let delimiterEnd = i + 1;
			while (text[delimiterEnd] == "`") delimiterEnd++;
			const delimiterLength = delimiterEnd - i;
			const end = findClosingBackticks(text, delimiterEnd, delimiterLength);
			if (end >= 0)
			{
				codeSpans.push(text.slice(delimiterEnd, end));
				preprocessedText += `\uE002${codeSpans.length - 1}\uE003`;
				i = end + delimiterLength;
				continue;
			}
			preprocessedText += text.slice(i, delimiterEnd);
			i = delimiterEnd;
			continue;
		}
		if (text[i] == "$" && text[i + 1] != "$")
		{
			let end = i + 1;
			while (end < text.length && text[end] != "\n" && (text[end] != "$" || isEscaped(text, end))) end++;
			if (end < text.length && text[end] == "$")
			{
				formulas.push(text.slice(i + 1, end));
				preprocessedText += `\uE000${formulas.length - 1}\uE001`;
				i = end + 1;
				continue;
			}
		}
		preprocessedText += text[i++];
	}
	text = preprocessedText;
	return replaceAmpCodes(text)
		.replaceAll("\n", "&Tab;\n")
		.replaceAll(/\s*<br>\s*/g, "\n")
		.replaceAll("—", "-")
		.replaceAll(/\[[itcf]#(?:\s*[-+]\s*\d+)?\]| - /g, value => value == " - " ? " \u2013 " : value)
		.replaceAll(/(^|[^\p{L}\d_])"([\p{L}\d_])/gu, "$1«$2")
		.replaceAll(/([\p{L}\d_])"([^\p{L}\d_]|$)/gu, "$1»$2")
		.replaceAll(/(^|\s)(\*+)($|\s)/g, sub => sub.replaceAll("*", "&Star;"))
		.split(/(\[[^\]]*\]\([^)]*\))/g)
		.map(p =>
		{
			const m = /\[([^\]]*)\]\(([^)]*)\)/.exec(p);
			if (!m) return { text: p } as Rune;
			return { text: m[1], link: m[2] } as Rune;
		})
		.map(rune => rune.text.split("\n").map((p, i) => ({
			text: p.replaceAll(/\s+/g, " ").replaceAll("&nbsp;", "\u00A0").replaceAll("&Tab;", "\t"),
			linebreak: i > 0,
			link: rune.link,
		}) as Rune)).flat()
		.map(rune => rune.text.split("***").map((p, i, arr) => ({
			text: p,
			linebreak: i == 0 && rune.linebreak,
			link: rune.link,
			bold: i % 2 == 1 && i != arr.length - 1,
			italic: i % 2 == 1 && i != arr.length - 1,
		}) as Rune)).flat()
		.map(rune => rune.text.split("**").map((p, i, arr) => ({
			text: p,
			linebreak: i == 0 && rune.linebreak,
			link: rune.link,
			bold: (i % 2 == 1 && i != arr.length - 1) || rune.bold,
			italic: rune.italic,
		}) as Rune)).flat()
		.map(rune => rune.text.split("*").map((p, i, arr) => ({
			text: p,
			linebreak: i == 0 && rune.linebreak,
			link: rune.link,
			bold: rune.bold,
			italic: (i % 2 == 1 && i != arr.length - 1) || rune.italic,
		}) as Rune)).flat()
		.map(rune => rune.text.split(/(\uE002\d+\uE003)/).map((p, i) =>
		{
			const m = /^\uE002(\d+)\uE003$/.exec(p);
			return {
				...rune,
				text: m ? codeSpans[parseInt(m[1]!)]! : p,
				mono: m ? true : rune.mono,
				linebreak: i == 0 && rune.linebreak,
			} as Rune;
		})).flat()
		.map(rune => rune.mono ? [rune] : rune.text.split(/(\uE000\d+\uE001)/).map((p, i) =>
		{
			const m = /^\uE000(\d+)\uE001$/.exec(p);
			return {
				...rune,
				text: m ? formulas[parseInt(m[1]!)]! : p,
				type: m ? "math" : rune.type,
				linebreak: i == 0 && rune.linebreak,
			} as Rune;
		})).flat()
		.map(rune =>
		{
			if (rune.link || rune.mono || rune.type == "math") return [rune];
			const runes = rune.text.split(/(\[!?[a-zA-Zа-яА-ЯёЁ_\d#]+ *[+-]? *\d*\])/g).map((p, i): Rune =>
			{
				const m = /\[(!?([itcf]?#|[a-zA-Zа-яА-ЯёЁ_\d]+)( *[-+] *\d+)?)\]/.exec(p);
				const v = m && m[1];
				const isVal = v?.at(0) == "!";
				return {
					...rune,
					text: v ? (isVal ? v.slice(1) : v) : p,
					type: v ? (isVal ? "val" : "ref") : rune.type,
					linebreak: i == 0 && rune.linebreak,
				};
			});
			// find such as "lorem [[src1], [src2], [src3]]."
			for (let i = 1; i + 3 < runes.length; i += 2)
			{
				if (runes[i].type != "ref" || !runes[i - 1].text.endsWith("[")) continue;

				let end = i;
				while (/^[ \t]*,[ \t]*$/.test(runes[end + 1].text) && runes[end + 2]?.type == "ref")
					end += 2;

				if (end == i || !runes[end + 1].text.startsWith("]")) continue;

				const sourceGroup = Symbol();
				for (let j = i; j <= end; j += 2) runes[j].sourceGroup = sourceGroup;
				i = end;
			}
			return runes;
		}).flat()
		.map((rune, i, arr) => ({
			...rune,
			...(!rune.mono && (!rune.type || rune.type == "text") ? {
				text: formatTypography(
					nbsp.references && (arr[i + 1]?.type == "ref" || arr[i + 1]?.type == "val") ? rune.text.replace(/[ \t]+$/, NBSP) : rune.text,
					nbsp,
				)
					.replaceAll("&Star;", "*")
					.replaceAll("&#x200B;", ""),
			} : {}),
		}) as Rune)
		.map(rune => ({ ...rune, text: restore(rune.text), ...(rune.link ? { link: restore(rune.link).replace(/^<(.*)>$/, "$1") } : {}) }))
		.map(rune => !rainbow || rune.mono || (rune.type && rune.type != "text") ? [rune] : rune.text.split("").map((p, i) => ({
			...rune,
			text: p,
			linebreak: i == 0 && rune.linebreak,
			color: hslToHex(rainbowI++ % 360, 100, 50),
		}) as Rune)).flat()
	;
}

export const AMP_CODES = {
	"&#124;": "|",
	"&amp;": "&",
	"&shy;": "\u00AD",
	"&laquo;": "«",
	"&raquo;": "»",
	"&lsaquo;": "‹",
	"&rsaquo;": "›",
	"&alpha;": "α",
	"&beta;": "β",
	"&gamma;": "γ",
	"&delta;": "δ",
	"&epsilon;": "ε",
	"&zeta;": "ζ",
	"&eta;": "η",
	"&theta;": "θ",
	"&iota;": "ι",
	"&kappa;": "κ",
	"&lambda;": "λ",
	"&mu;": "μ",
	"&nu;": "ν",
	"&xi;": "ξ",
	"&omicron;": "ο",
	"&pi;": "π",
	"&rho;": "ρ",
	"&sigma;": "σ",
	"&tau;": "τ",
	"&upsilon;": "υ",
	"&phi;": "φ",
	"&chi;": "χ",
	"&psi;": "ψ",
	"&omega;": "ω",
	"&Delta;": "Δ",
	"&Sigma;": "Σ",
	"&Omega;": "Ω",
	"&infin;": "∞",
	"&sum;": "∑",
	"&prod;": "∏",
	"&radic;": "√",
	"&int;": "∫",
	"&part;": "∂",
	"&asymp;": "≈",
	"&ne;": "≠",
	"&lt;": "<",
	"&gt;": ">",
	"&le;": "≤",
	"&ge;": "≥",
	"&plusmn;": "±",
	"&times;": "×",
	"&divide;": "÷",
	"&copy;": "©",
	"&reg;": "®",
	"&trade;": "™",
	"&sect;": "§",
	"&para;": "¶",
	"&hellip;": "…",
	"&bull;": "•",
	"&middot;": "·",
	"&deg;": "°",
	"&euro;": "€",
	"&pound;": "£",
	"&yen;": "¥",
	"&cent;": "¢",
	"&curren;": "¤",
	"&fnof;": "ƒ",
	"&permil;": "‰",
};
const ampCodeEntries = Object.entries(AMP_CODES);

function replaceAmpCodes(text: string)
{
	for (const [code, char] of ampCodeEntries)
		text = text.replaceAll(code, char);
	return text;
}

const NBSP = "\u00A0";
const NON_BREAKING_HYPHEN = "\u2011";

const shortWords = ["а", "в", "во", "и", "к", "ко", "о", "об", "от", "с", "со", "у", "без", "до", "за", "из", "на", "не", "по", "под", "при", "про", "для"] as const;
const referenceTerms = [
	"рисунок", "рисунка", "рисунке", "рисунку", "рисунком", "рисунки", "рисунков", "рисунках",
	"таблица", "таблицы", "таблице", "таблицу", "таблицей", "таблиц", "таблицах",
	"листинг", "листинга", "листинге", "листингу", "листингом", "листинги", "листингов", "листингах",
	"формула", "формулы", "формуле", "формулу", "формулой", "формул", "формулах",
	"уравнение", "уравнения", "уравнении", "уравнению", "уравнением", "уравнений", "уравнениях",
	"раздел", "раздела", "разделе", "разделу", "разделом", "разделы", "разделов", "разделах",
	"глава", "главы", "главе", "главу", "главой", "глав", "главах",
	"приложение", "приложения", "приложении", "приложению", "приложением", "приложений", "приложениях",
	"пример", "примера", "примере", "примеру", "примером", "примеры", "примеров", "примерах",
	"алгоритм", "алгоритма", "алгоритме", "алгоритму", "алгоритмом", "алгоритмы", "алгоритмов", "алгоритмах",
	"схема", "схемы", "схеме", "схему", "схемой", "схем", "схемах",
] as const;
const referenceAbbreviations = ["рис", "табл", "лист", "форм", "ур", "разд", "гл", "прил"] as const;
const units = ["%", "°C", "°F", "мм", "см", "дм", "км", "мкм", "нм", "м", "мг", "кг", "г", "мл", "л", "мс", "мкс", "нс", "с", "мин", "ч", "Гц", "кГц", "МГц", "ГГц", "Вт", "кВт", "МВт", "В", "кВ", "А", "мА", "Ом", "кОм", "МОм", "Б", "КБ", "МБ", "ГБ", "ТБ", "бит", "Кбит", "Мбит", "Гбит", "бит/с", "Кбит/с", "Мбит/с", "Гбит/с"] as const;

function escapeRegExp(value: string): string
{
	return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function createAlternation(values: readonly string[]): string
{
	return [...values]
		.sort((a, b) => b.length - a.length)
		.map(escapeRegExp)
		.join("|");
}

const shortWordsPattern = createAlternation(shortWords);
const referenceTermsPattern = createAlternation(referenceTerms);
const referenceAbbreviationsPattern = createAlternation(referenceAbbreviations);
const unitsPattern = createAlternation(units);

/**
 * 1
 * 2.1
 * 3.2.4
 * (1)
 * (2.3)
 * А
 * A
 */
const referenceIdentifierPattern = String.raw`(?:\(\s*\d+(?:\.\d+)*\s*\)|\d+(?:\.\d+)*|[А-ЯЁA-Z](?:[^\p{L}]|$))`;

export function formatTypography(text: string, groups: NbspGroups = defaultNbspGroups()): string
{
	if (groups.short_words)
		text = text.replace(new RegExp(`(^|[^\\p{L}\\p{N}_])(${shortWordsPattern})[ \\t]+(?=\\S)`, "giu"), `$1$2${NBSP}`);
	if (groups.references)
	{
		text = text
			.replace(new RegExp(`(^|[^\\p{L}\\p{N}_])(${referenceTermsPattern})[ \\t]+(?=${referenceIdentifierPattern})`, "giu"), `$1$2${NBSP}`)
			.replace(new RegExp(`(^|[^\\p{L}\\p{N}_])(${referenceAbbreviationsPattern})\\.[ \\t]+(?=${referenceIdentifierPattern})`, "giu"), `$1$2.${NBSP}`);
	}
	if (groups.abbreviations)
	{
		text = text
			.replace(/(^|[^\p{L}\p{N}_])(п|пп|ч|ст|с|стр|абз)\.[ \t]+(?=\d)/giu, `$1$2.${NBSP}`)
			.replace(/№[ \t]+(?=\d)/gu, `№${NBSP}`)
			.replace(/(§§?)[ \t]+(?=\d)/gu, `$1${NBSP}`);
	}
	if (groups.standards)
	{
		text = text
			.replace(/(^|[^\p{L}\p{N}_])(ГОСТ)[ \t]+(?=Р(?:[ \t]+\d)|\d)/giu, `$1$2${NBSP}`)
			.replace(/(^|[^\p{L}\p{N}_])(ГОСТ[ \u00A0]Р)[ \t]+(?=\d)/giu,
				(_, prefix: string, standard: string) => `${prefix}${standard.replace(" ", NBSP)}${NBSP}`)
			.replace(/\b(ISO|IEC|IEEE|RFC|DIN|EN)[ \t]+(?=\d)/g, `$1${NBSP}`);
	}
	if (groups.addresses)
		text = text.replace(/(^|[^\p{L}\p{N}_])(г|ул|пр|просп|пер|бул|наб|пл|д|корп|стр|кв)\.[ \t]+(?=\S)/giu, `$1$2.${NBSP}`);
	if (groups.years)
		text = text.replace(/(\d{4})[ \t]+(?=гг?\.)/gu, `$1${NBSP}`);
	if (groups.initials)
	{
		text = text
			.replace(/([А-ЯЁA-Z])\.[ \t]+([А-ЯЁA-Z])\.[ \t]+(?=[А-ЯЁA-Z][\p{L}-]+)/gu, `$1.${NBSP}$2.${NBSP}`)
			.replace(/([А-ЯЁA-Z])\.[ \t]+(?=[А-ЯЁA-Z][\p{L}-]+)/gu, `$1.${NBSP}`);
	}
	if (groups.units)
		text = text.replace(new RegExp(`(\\d)[ \\t]+(?=(?:${unitsPattern})(?=$|[^\\p{L}]))`, "giu"), `$1${NBSP}`);
	if (groups.dashes)
		text = text.replaceAll(/[ \t]+(?=[–—])/g, NBSP);
	if (groups.hyphens)
		text = text.replaceAll(/(?<=[\p{L}\p{N}])-(?=[\p{L}\p{N}])/gu, NON_BREAKING_HYPHEN);
	return text;
}
