import type { OfficeEngineType } from "./office";
import * as vscode from "vscode";
import type MarkdownIt from "markdown-it";
import { render } from "./main";
import { openFile, trimStart } from "./utils";
import fs from "fs";
import path from "path";
import { md_formatter } from "./formatter";
import { addDiagnostic, FileDropProvider, md_completion, md_hover, md_inlineCompletion, md_inlineHints, RenderDiagnosticCollection, TableCodeLensProvider } from "./intellisense";
import { onEditTableCommand } from "./tableEditor";
import { markdownItPlugin } from "./markdownPlugin";
import { registerMarkdownImageReplacePaste } from "./markdownImageReplacePaste";
import { reverseDocx } from "./antirender";
import { registerDocxViewer } from "./docxViewer";

export function activate(context: vscode.ExtensionContext)
{
	const logger = vscode.window.createOutputChannel("md2gost", { log: true });
	const assets = context.asAbsolutePath("assets");
	const renderDiagnostics = new RenderDiagnosticCollection(context);
	showChangelogOnUpdate(context);
	showFormatterSuggest();
	addDiagnostic(context);
	registerDocxViewer(context, logger);

	context.subscriptions.push(
		vscode.commands.registerCommand("md2gost.render_pdf",
			(uri: vscode.Uri) => onRenderCommand(assets, logger, renderDiagnostics, uri, true),
		),
	);
	context.subscriptions.push(
		vscode.commands.registerCommand("md2gost.render_docx",
			(uri: vscode.Uri) => onRenderCommand(assets, logger, renderDiagnostics, uri, false),
		),
	);
	context.subscriptions.push(
		vscode.commands.registerCommand("md2gost.render_docx_fast",
			(uri: vscode.Uri) => onRenderCommand(assets, logger, renderDiagnostics, uri, false, true),
		),
	);
	const _onEditTableCommand = onEditTableCommand(context);
	context.subscriptions.push(vscode.commands.registerCommand("md2gost.reverse_docx", (uri?: vscode.Uri) => onReverseCommand(logger, uri)));
	context.subscriptions.push(vscode.commands.registerCommand("md2gost.edit_table", _onEditTableCommand));

	context.subscriptions.push(
		vscode.commands.registerCommand("md2gost.readme", () =>
		{
			const readmeUri = vscode.Uri.joinPath(context.extensionUri, "README.md");
			vscode.commands.executeCommand("markdown.showPreview", readmeUri);
		}),
	);

	context.subscriptions.push(vscode.languages.registerDocumentFormattingEditProvider("markdown", {
		async provideDocumentFormattingEdits(document: vscode.TextDocument, options: vscode.FormattingOptions, token: vscode.CancellationToken): Promise<vscode.TextEdit[]>
		{
			const fullRange = new vscode.Range(document.positionAt(0), document.positionAt(document.getText().length));
			return await md_formatter(document, fullRange, options, token);
		},
	}));
	context.subscriptions.push(vscode.languages.registerDocumentRangeFormattingEditProvider("markdown", {
		async provideDocumentRangeFormattingEdits(document: vscode.TextDocument, range: vscode.Range, options: vscode.FormattingOptions, token: vscode.CancellationToken): Promise<vscode.TextEdit[]>
		{
			return await md_formatter(document, range, options, token);
		},
	}));

	context.subscriptions.push(vscode.languages.registerCompletionItemProvider(
		{ language: "markdown", pattern: "**/*.g.md" },
		{ provideCompletionItems: md_completion },
		"!", " ", "#", "[", "&",
	));
	context.subscriptions.push(vscode.languages.registerInlineCompletionItemProvider(
		{ language: "markdown" },
		{ provideInlineCompletionItems: md_inlineCompletion },
	));
	context.subscriptions.push(vscode.languages.registerHoverProvider(
		{ language: "markdown", pattern: "**/*.g.md" },
		{ provideHover: md_hover },
	));
	const onDidChangeInlayHints = new vscode.EventEmitter<void>();
	context.subscriptions.push(vscode.languages.registerInlayHintsProvider(
		{ language: "markdown", pattern: "**/*.g.md" },
		{
			provideInlayHints: md_inlineHints,
			onDidChangeInlayHints: onDidChangeInlayHints.event,
		},
	));
	const tableCodeLensProvider = new TableCodeLensProvider();
	context.subscriptions.push(vscode.languages.registerCodeLensProvider(
		{ language: "markdown" },
		tableCodeLensProvider,
	));
	const documentDropEditProvider = new FileDropProvider();
	context.subscriptions.push(vscode.languages.registerDocumentDropEditProvider(
		{ language: "markdown" },
		documentDropEditProvider,
	));
	registerMarkdownImageReplacePaste(context);

	context.subscriptions.push(
		vscode.workspace.onDidChangeConfiguration(async e =>
		{
			if (e.affectsConfiguration("md2gost.ui.inlayHints"))
				onDidChangeInlayHints.fire();
			if (e.affectsConfiguration("md2gost.tables.editor.enabled"))
				tableCodeLensProvider.refresh();
			if (e.affectsConfiguration("md2gost.ui.enhancedHighlighting") || e.affectsConfiguration("md2gost.ui.expressionHighlighting"))
				onEnhancedHighlighting(assets, logger, e);
		}),
	);

	return {
		extendMarkdownIt(md: MarkdownIt)
		{
			return md.use(markdownItPlugin);
		},
	};
}

export function deactivate() { }

let rendering = false;
function onRenderCommand(assets: string, logger: vscode.LogOutputChannel, renderDiagnostics: RenderDiagnosticCollection, uri: vscode.Uri | undefined, renderPDF: boolean, disableMacros = false)
{
	if (rendering)
	{
		vscode.window.showErrorMessage("Already rendering");
		return;
	}
	const file = uri ? uri.fsPath : vscode.window.activeTextEditor?.document.fileName;
	if (!file)
	{
		vscode.window.showErrorMessage("No file opened");
		return;
	}

	const config = vscode.workspace.getConfiguration("md2gost");
	const removeIntermediateDocx = config.get<boolean>("render.removeIntermediateDocx", false);
	const templateOptions = {
		allowLoops: true,
		allowIncludes: true,
		maxTotalIterations: config.get<number>("render.maxTotalIterations", 2000),
		maxIncludeDepth: config.get<number>("render.maxIncludeDepth", 100),
	};
	const sourceDocument = vscode.workspace.textDocuments.find(document => document.uri.fsPath == file);
	if (sourceDocument) renderDiagnostics.clear(sourceDocument);

	vscode.window.withProgress({
		location: vscode.ProgressLocation.Notification,
		title: "Rendering...",
		cancellable: true,
	}, async (progress, token) =>
	{
		const controller = new AbortController();
		const listener = token.onCancellationRequested(() => controller.abort());
		try
		{
			rendering = true;
			await vscode.window.activeTextEditor?.document.save();
			const { fout: fname, err, errS } = await render({
				progress: (increment, message) => progress.report({ increment, message }),
				assets,
				file,
				renderPDF,
				removeIntermediateDocx,
				disableMacros,
				engine: config.get<OfficeEngineType>("render.engine", "auto"),
				sofficePath: config.get<string>("render.sofficePath", "").trim() || undefined,
				unoPythonPath: config.get<string>("render.unoPythonPath", "").trim() || undefined,
				checkFilesIsInsidePath: false,
				templateOptions,
				loginfo: logger.info,
				logwarn: msg =>
				{
					vscode.window.showWarningMessage(msg);
					if (sourceDocument) renderDiagnostics.addWarning(sourceDocument, msg);
				},
				logPS: msg => logger.info(`Office: ${msg.trimEnd()}`),
				logPSError: msg => logger.error(`Office ERROR: ${msg.trimEnd()}`),
				signal: controller.signal,
			});
			if (errS) logger.error(errS instanceof Error ? errS : String(errS));
			if (err == "inPS") vscode.window.showErrorMessage(`Unknown error! Возможно у вас не установлен Word или установлен неправильно`);
			if (err == "noPS") vscode.window.showErrorMessage(`Cant start PowerShell! Возможно он не прописан у вас в PATH`);
			if (err == "vba") vscode.window.showErrorMessage(`VBA error: ${errS}`);
			if (err == "pdf") vscode.window.showErrorMessage(`PDF render error` + (errS ? `: ${errS}` : ""));
			if (err == "noOffice" || err == "office") vscode.window.showErrorMessage(`${errS}`);
			if (!err) progress.report({ increment: 100, message: "Done!" });
			const message = err ? `DOCX сохранён с ограничениями: ${fname}` : `File rendered to ${fname}`;
			vscode.window.showInformationMessage(message, "Open").then(v =>
			{
				if (v != "Open") return;
				openFile(fname);
			});
		}
		catch (x)
		{
			logger.error(x as any);
			if (token.isCancellationRequested) return;
			const e = trimStart(`${x}`, "Error: ");
			if (sourceDocument) renderDiagnostics.addError(sourceDocument, e);
			vscode.window.showErrorMessage(e);
		}
		finally
		{
			rendering = false;
			listener.dispose();
		}
		// token.onCancellationRequested(() =>
		// {
		// 	logger.info("User cancelled the operation.");
		// });
		// for (let i = 0; i < 10; i++)
		// {
		// 	if (token.isCancellationRequested) { return; }

		// 	progress.report({ increment: 10, message: `Step ${i + 1} of 10...` });

		// 	await new Promise(resolve => setTimeout(resolve, 1000));
		// }
	},
	);
}

async function onReverseCommand(logger: vscode.LogOutputChannel, uri?: vscode.Uri)
{
	const input = uri || (await vscode.window.showOpenDialog({ canSelectMany: false, filters: { DOCX: ["docx"] } }))?.[0];
	if (!input) return;
	const output = await vscode.window.showSaveDialog({
		defaultUri: vscode.Uri.file(input.fsPath.replace(/\.docx$/i, "") + ".g.md"),
		filters: { "md2gost Markdown": ["g.md"] },
	});
	if (!output) return;
	await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: "Reading DOCX...", cancellable: true }, async (_, token) =>
	{
		const controller = new AbortController();
		const listener = token.onCancellationRequested(() => controller.abort());
		try
		{
			if (token.isCancellationRequested) controller.abort();
			const result = await reverseDocx({ input: input.fsPath, output: output.fsPath, overwrite: true, abortSignal: controller.signal });
			result.warnings.forEach(w => logger.warn(`${w.block ? `Block ${w.block}: ` : ""}${w.message}`));
			await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(result.filePath));
			if (result.warnings.length) vscode.window.showWarningMessage(`DOCX converted with ${result.warnings.length} warning(s). See md2gost output.`);
		}
		catch (error)
		{
			if (!controller.signal.aborted) vscode.window.showErrorMessage(`Cannot reverse DOCX: ${error instanceof Error ? error.message : String(error)}`);
		}
		finally { listener.dispose(); }
	});
}

function showChangelogOnUpdate(context: vscode.ExtensionContext)
{
	const packageVersion = context.extension.packageJSON.version;
	const pageVersion = "8";
	const lastVersion = context.globalState.get<string>("extension_version");

	if (pageVersion !== lastVersion)
	{
		context.globalState.update("extension_version", pageVersion);
		if (lastVersion)
			vscode.commands.executeCommand("md2gost.whats_new");
	}
	const myProvider = new class
	{
		private _content: string = "";
		set content(value: string) { this._content = value; }
		provideTextDocumentContent() { return this._content; }
	};

	context.subscriptions.push(
		vscode.workspace.registerTextDocumentContentProvider("md2gost-readme", myProvider),
	);

	context.subscriptions.push(
		vscode.commands.registerCommand("md2gost.whats_new", () =>
		{
			const panel = vscode.window.createWebviewPanel(
				"whats_new",
				"md2gost: What's New",
				vscode.ViewColumn.One,
				{
					enableScripts: true,
				},
			);
			panel.iconPath = {
				light: vscode.Uri.file(path.join(context.extensionPath, "imgs", "ghost.svg")),
				dark: vscode.Uri.file(path.join(context.extensionPath, "imgs", "ghost_white.svg")),
			};
			const rootUri = panel.webview.asWebviewUri(context.extensionUri);
			const filePath = context.asAbsolutePath(path.join("assets", "whats_new.html"));
			const html = fs.readFileSync(filePath, "utf8");
			panel.webview.html = html.replaceAll("{{root}}", rootUri.toString()).replaceAll("{{currentVersion}}", packageVersion);

			panel.webview.onDidReceiveMessage(
				async message =>
				{
					switch (message.command)
					{
						case "openReadme":
							const readmePath = vscode.Uri.joinPath(context.extensionUri, "README.md").fsPath;
							const content = fs.readFileSync(readmePath, "utf8");
							const sectionContent = extractSection(content, message.section);
							myProvider.content = sectionContent;
							const uri = vscode.Uri.parse(`md2gost-readme:/${trimStart(message.section, "#").trim()}?${Date.now()}`);
							await vscode.commands.executeCommand("markdown.showPreviewToSide", uri);
							return;
					}
				},
				undefined,
				context.subscriptions,
			);
		}),
	);
	function extractSection(fullText: string, sectionTitle: string): string
	{
		const lines = fullText.split("\n");
		let startLine = -1;
		let endLine = -1;
		const re = /^(#+)\s+(.*)$/;
		const level = re.exec(sectionTitle)?.[1].length ?? 1;
		let codeBlock = "";

		for (let i = 0; i < lines.length; i++)
		{
			const codeBlockM = /^(`+)/.exec(lines[i]);
			if (codeBlockM)
			{
				if (!codeBlock) codeBlock = codeBlockM[1];
				else if (codeBlock == codeBlockM[1]) codeBlock = "";
			}
			if (codeBlock) continue;
			if (lines[i].trimEnd() == sectionTitle)
			{
				startLine = i;
				continue;
			}
			if (startLine < 0) continue;
			const m = re.exec(lines[i].trimEnd());
			if (m && m[1].length <= level)
			{
				endLine = i;
				break;
			}
		}

		const result = lines.slice(startLine, endLine < 0 ? undefined : endLine).join("\n");
		return result || "Раздел не найден";
	}
}

function showFormatterSuggest()
{
	const cfg = vscode.workspace.getConfiguration("md2gost");
	const suppressDefaultPrompt = cfg.get<boolean>("formatter.suppressDefaultPrompt", false);
	if (suppressDefaultPrompt) return;

	const myExtensionId = "MixelTe.md2gost";
	const config = vscode.workspace.getConfiguration("editor", { languageId: "markdown" });
	const defaultFormatter = config.get<string>("defaultFormatter");
	if (defaultFormatter == myExtensionId) return;

	vscode.window.showInformationMessage(
		"Не хотите ли использовать md2gost для форматирования Markdown?",
		"Да",
		"Нет",
		"Конечно",
	).then(selection =>
	{
		if (selection != "Да" && selection != "Конечно") return;
		config.update("defaultFormatter", myExtensionId, vscode.ConfigurationTarget.Global, true);
	});
}

function onEnhancedHighlighting(assets: string, logger: vscode.LogOutputChannel, event: vscode.ConfigurationChangeEvent)
{
	const config = vscode.workspace.getConfiguration("md2gost");
	const grammars = [
		{ setting: "ui.enhancedHighlighting", name: "grammars", scopeName: "md2gost.markdown.injection" },
		{ setting: "ui.expressionHighlighting", name: "grammars-expressions", scopeName: "md2gost.expression.injection" },
	] as const;
	let currentGrammar = "";

	try
	{
		for (const grammar of grammars)
		{
			if (!event.affectsConfiguration(`md2gost.${grammar.setting}`)) continue;
			currentGrammar = grammar.name;
			update(grammar.name, grammar.scopeName, config.get<boolean>(grammar.setting, true));
		}

		const action = "Reload Window";
		vscode.window.showInformationMessage(
			"Для применения настроек подсветки требуется перезагрузка окна.",
			action,
		).then(selectedAction =>
			selectedAction === action && vscode.commands.executeCommand("workbench.action.reloadWindow"),
		);
	}
	catch
	{
		const action = "Copy Path";
		vscode.window.showErrorMessage(
			`md2gost: Permission denied. Please manually edit ${currentGrammar}.json to update highlighting.`,
			action,
		).then(selectedAction =>
		{
			if (selectedAction != action) return;
			vscode.env.clipboard.writeText(assets);
			vscode.window.showInformationMessage("Path copied to clipboard!");
		});
		logger.error(`Manual fix: replace content of ${currentGrammar}.json`);
	}

	function update(name: string, scopeName: string, isEnabled: boolean)
	{
		const grammarPath = path.join(assets, name + ".json");
		const grammarCopyPath = path.join(assets, name + ".copy.json");

		if (!fs.existsSync(grammarPath) || !fs.existsSync(grammarCopyPath))
		{
			vscode.window.showErrorMessage("md2gost: Cant update highlighting");
			return;
		}

		const emptyGrammar = `{"scopeName":"${scopeName}","injectionSelector":"L:text.html.markdown","patterns":[]}`;
		const currentContent = fs.readFileSync(grammarPath, "utf8");
		const targetContent = !isEnabled ? emptyGrammar : fs.readFileSync(grammarCopyPath, "utf8");

		if (currentContent == targetContent) return;

		fs.writeFileSync(grammarPath, targetContent);
	}
}
