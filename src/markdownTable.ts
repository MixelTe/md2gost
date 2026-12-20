import { repeat } from "./utils";
import { isEscaped, protectCodeSpans } from "./inline";

export interface TableFormatOptions
{
	borderStyle?: "enclosed" | "none" | "preserve";
	compact?: boolean;
	alwaysAddLeftColon?: boolean;
	alignCellContents?: boolean;
}

export interface MarkdownTable
{
	align: ("l" | "c" | "r")[],
	rows: string[][],
	bordered: boolean,
	columnWidths?: (string | number | undefined)[],
}

const columnWidth = /\{([+-]?(?:\d+(?:\.\d+)?|\.\d+))%\}\s*$/;

export function parseTableHeading(text: string): { text: string, width?: string }
{
	const size = columnWidth.exec(text);
	if (!size || isEscaped(text, size.index)) return { text };
	return { text: text.slice(0, size.index).trimEnd(), width: size[1] };
}

export function escapeTableHeading(text: string)
{
	return text.replace(columnWidth, (match, _, index) => isEscaped(text, index) ? match : "\\" + match);
}

export function getColumnWidths(values: MarkdownTable["columnWidths"]): number[] | undefined
{
	if (!values?.some(value => value !== undefined)) return;
	const widths = values.map(value =>
	{
		const width = Number(value);
		return Number.isFinite(width) && width > 0 ? width : 0;
	});
	const sum = widths.reduce((total, width) => total + width, 0);
	const missing = widths.filter(width => !width).length;
	if (missing)
	{
		// With no space left, use the same mean as the editor when inserting a column.
		const fallback = sum < 100 ? (100 - sum) / missing : sum / (widths.length - missing);
		return normalizeColumnWidths(widths.map(width => width || fallback));
	}
	return normalizeColumnWidths(widths);
}

export function normalizeColumnWidths(widths: number[])
{
	const total = widths.reduce((sum, width) => sum + width, 0);
	if (!Number.isFinite(total) || total <= 0) return widths.map(() => 100 / widths.length);
	return widths.map(width => width / total * 100);
}

export function renderColumnGroup(widths: number[])
{
	return "<colgroup>" + widths.map(width => `<col style="width: ${width}%">`).join("") + "</colgroup>";
}

export function parseTable(text: string, readColumnWidths = false)
{
	const table: MarkdownTable = { rows: [], align: [], bordered: false };
	const lines = text.split("\n");
	const trim = (line: string) =>
	{
		line = line.trim();
		if (line.at(0) == "|") line = line.slice(1);
		if (line.at(-1) == "|") line = line.slice(0, -1);
		return line.trim();
	};

	while (lines.length && lines[lines.length - 1].trim() == "")
		lines.pop();

	for (let i = 0; i < lines.length; i++)
	{
		if (i == 1 && lines[i][0] == "|" && lines[i].trim().at(-1) == "|") table.bordered = true;
		const line = trim(lines[i]);
		if (i == 1)
			table.align = line.split("|").map(v => v.trim()).map(v =>
				v.startsWith(":") && v.endsWith(":") ? "c" :
					v.endsWith(":") ? "r" : "l" as const);
		else
			table.rows.push(line.split(/(?<!\\)\|/).map(v => transformCell(v.trim(), v => v
				.replaceAll("<br>", "\n")
				.replaceAll("\\|", "|")
				.replaceAll("&lt;", "<")
				.replaceAll("&gt;", ">"),
			v => v.replaceAll("\\|", "|")),
			));
	}
	const cols = Math.max(...table.rows.map(l => l.length));
	for (const row of table.rows)
		while (row.length < cols) row.push("");
	if (readColumnWidths && table.rows[0])
	{
		const headings = table.rows[0].map(value => parseTableHeading(value));
		if (headings.some(heading => heading.width !== undefined))
		{
			table.rows[0] = headings.map(heading => heading.text);
			table.columnWidths = headings.map(heading => heading.width);
		}
	}

	return table;
}

export function stringifyTable(table: MarkdownTable, options: TableFormatOptions = {})
{
	if (table.rows.length == 0) return "";
	table = { ...table, rows: table.rows.map(row => [...row]), align: [...table.align] };
	const cols = Math.max(...table.rows.map(l => l.length));
	const lens = repeat(cols, 3);
	for (let i = 0; i < table.rows.length; i++)
	{
		const row = table.rows[i];
		for (let j = 0; j < row.length; j++)
		{
			row[j] = transformCell(row[j].trim(), v => v
				.replaceAll("|", "\\|")
				.replaceAll("<", "&lt;")
				.replaceAll(">", "&gt;")
				.replaceAll("\n", "<br>"),
			v =>
			{
				const ticks = /^`+/.exec(v)![0];
				return v.replaceAll("|", "\\|").replaceAll(/\n+/g, s => `${ticks}${repeat(s.length, "<br>").join("")}${ticks}`);
			});
			const width = i == 0 ? table.columnWidths?.[j] : undefined;
			if (width !== undefined)
			{
				const value = typeof width == "number" ? Math.max(0.0001, Number(width.toFixed(4))) : width;
				row[j] += (row[j] ? " " : "") + "{" + value + "%}";
			}
			lens[j] = Math.max(lens[j], row[j].length);
		}
	}

	while (table.align.length < cols) table.align.push("l");
	while (table.align.length > cols) table.align.pop();

	const { borderStyle = "preserve", compact = false, alwaysAddLeftColon = false, alignCellContents = true } = options;
	const userPreferBorder = borderStyle == "enclosed" || borderStyle == "preserve" && table.bordered;

	const border = userPreferBorder || cols == 1 ||
		table.rows.some(row => !row[0]) || !table.rows[0].at(-1);
	const prefix = border ? "| " : "";
	const postfix = border ? " |" : "";
	let res = "";
	for (let i = 0; i < table.rows.length; i++)
	{
		const row = table.rows[i];
		while (row.length < cols) row.push("");
		res += (prefix + row.map((v, i) =>
			alignCell(v, lens[i], table.align[i]),
		).join(" | ") + postfix).trimEnd() + "\n";
		if (i == 0)
			res += prefix.replace(" ", "") + table.align.map((v, i) => ({
				v, sep: (compact ? "---" : repeat(lens[i] + 1 + (i == 0 && !border ? 0 : 1), "-").join("")),
			})).map(({ v, sep }) =>
				v == "c" ? `:${sep.slice(2)}:` : v == "r" ? `${sep.slice(1)}:` : (alwaysAddLeftColon ? `:${sep.slice(1)}` : sep),
			).join("|") + postfix.replace(" ", "") + "\n";
	}
	return res.trimEnd();

	function alignCell(value: string, width: number, align: "l" | "c" | "r")
	{
		if (compact) return value;
		const padding = width - value.length;
		const left = !alignCellContents || align == "l" ? 0 : align == "r" ? padding : Math.floor(padding / 2);
		return " ".repeat(left) + value + " ".repeat(padding - left);
	}
}

function transformCell(text: string, prose: (value: string) => string, code: (value: string) => string): string
{
	const literals: string[] = [];
	text = protectCodeSpans(text, value => `\uE018${literals.push(code(value)) - 1}\uE019`);
	return prose(text).replace(/\uE018(\d+)\uE019/g, (_, index: string) => literals[Number(index)]!);
}
