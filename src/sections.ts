export const TOC_HEADINGS = ["ОГЛАВЛЕНИЕ", "СОДЕРЖАНИЕ"] as const;
export const SOURCE_HEADINGS = ["СПИСОК ИСПОЛЬЗОВАННЫХ ИСТОЧНИКОВ", "СПИСОК ЛИТЕРАТУРЫ"] as const;
const FORMAT_HEADINGS = {
	titlepage: ["ТИТУЛЬНИК"],
	abstract: ["РЕФЕРАТ"],
	toc: TOC_HEADINGS,
	terms: ["ТЕРМИНЫ И ОПРЕДЕЛЕНИЯ"],
	abbreviations: ["ПЕРЕЧЕНЬ СОКРАЩЕНИЙ И ОБОЗНАЧЕНИЙ"],
	introduction: ["ВВЕДЕНИЕ"],
	conclusion: ["ЗАКЛЮЧЕНИЕ"],
	sources: SOURCE_HEADINGS,
	appendices: ["ПРИЛОЖЕНИЯ"],
} satisfies Record<string, readonly string[]>;
export const HEADING_FORMATS: readonly HeadingFormat[] = Object.keys(FORMAT_HEADINGS) as HeadingFormat[];
export const SPECIAL_HEADINGS: readonly string[] = HEADING_FORMATS.filter(format => format != "titlepage")
	.flatMap(format => FORMAT_HEADINGS[format]);

export function isSpecialHeading(text: string): boolean
{
	const name = text.trim().replace(/\s/g, " ").toUpperCase();
	return SPECIAL_HEADINGS.includes(name) || name.startsWith("ТИТУЛЬНИК");
}

export type HeadingFormat = keyof typeof FORMAT_HEADINGS;
export type ListHeadingFormat = "terms" | "abbreviations";

export interface HeadingAttributes
{
	section?: true,
	noToc?: true,
	/** False disables format detection by title. */
	format?: HeadingFormat | false,
}

interface ParsedHeading
{
	text: string,
	escaped?: true,
	attributes?: HeadingAttributes,
	suffix?: string,
}

export const FORMAT_INTROS: Record<ListHeadingFormat, string> = {
	terms: "В настоящем отчете применяются следующие термины с соответствующими определениями.",
	abbreviations: "В настоящем отчете применяют следующие сокращения и обозначения.",
};

export function getHeadingFormat(heading: ParsedHeading, level: number): HeadingFormat | undefined
{
	const format = heading.attributes?.format;
	if (format !== undefined) return format || undefined;
	if (level != 1) return undefined;
	const title = heading.text.trim().toUpperCase();
	if (title.startsWith(FORMAT_HEADINGS.titlepage[0]!)) return "titlepage";
	return HEADING_FORMATS.find(format => FORMAT_HEADINGS[format].some(name => name == title));
}

export function parseHeadingText(text: string): ParsedHeading
{
	const match = /[ \t]+\{([^{}]+)\}\s*$/.exec(text);
	const attributes = match && match.index > 0 ? parseAttributes(match[1]!) : undefined;
	const title = attributes && match ? text.slice(0, match.index) : text;
	const escaped = title.startsWith("\\") && isSpecialHeading(title.slice(1));
	return {
		text: escaped ? title.slice(1) : title,
		...(escaped ? { escaped: true } : {}),
		attributes: escaped && !attributes?.format ? { ...attributes, format: false } : attributes,
		...(attributes && match ? { suffix: match[0].trim() } : {}),
	};

	function parseAttributes(values: string): HeadingAttributes | undefined
	{
		const attributes: HeadingAttributes = {};
		for (const value of values.split(",").map(part => part.trim()))
		{
			if (value == "section") attributes.section = true;
			else if (value == "no_toc") attributes.noToc = true;
			else
			{
				const name = /^fmt\s*=\s*([a-z]+)$/.exec(value)?.[1];
				const format = HEADING_FORMATS.find(format => format == name);
				if (!format || attributes.format) return undefined;
				attributes.format = format;
			}
		}
		return attributes;
	}
}
