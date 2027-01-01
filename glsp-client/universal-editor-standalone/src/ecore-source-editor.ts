import { Compartment, EditorState } from '@codemirror/state';
import { isolateHistory, redo, undo } from '@codemirror/commands';
import { xml } from '@codemirror/lang-xml';
import { lintGutter, setDiagnostics } from '@codemirror/lint';
import { basicSetup, EditorView } from 'codemirror';
import { renderEcoreModel } from './ecore-model-view';
import type { EcoreModelElement } from './ecore-model-view';
import { modelAttributeChanges, showEcoreModelProperties } from './ecore-model-properties';
import { getHistoryKey, isTextEditing } from './editor-history-keys';
import '../css/ecore-source-editor.css';

export interface EcoreSourceFile {
    filename: string;
    content: string;
}

interface EcoreSourceError {
    message: string;
    filename?: string;
    line?: number;
    column?: number;
}

export interface EcoreSourceValidation {
    warnings: string[];
    error?: EcoreSourceError;
}

export class EcoreSourceEditor {
    private readonly root = document.createElement('section');
    private readonly fileList = document.createElement('nav');
    private readonly filename = document.createElement('h2');
    private readonly editorHost = document.createElement('div');
    private readonly modelHost = document.createElement('section');
    private readonly viewSwitch = document.createElement('div');
    private readonly modelMenu = document.createElement('div');
    private readonly editModelButton = document.createElement('button');
    private readonly modelViews = new Map<number, { source: string; outline: HTMLElement }>();
    private readonly editor: EditorView;
    private readonly fileStates = new Map<number, EditorState>();
    private readonly editability = new Compartment();
    private readonly status = document.createElement('div');
    private readonly validationSummary = document.createElement('div');
    private readonly validationDetails = document.createElement('ul');
    private readonly applyButton = document.createElement('button');
    private readonly downloadButton = document.createElement('button');
    private files: EcoreSourceFile[] = [];
    private selectedIndex = 0;
    private applying = false;
    private view: 'xml' | 'model' = 'xml';
    private validation?: EcoreSourceValidation;
    private validationTimer?: number;
    private validationRevision = 0;
    private propertiesDialog?: HTMLDialogElement;

    constructor(
        onApply: () => void,
        private readonly onEdit: () => void,
        private readonly onValidate: (files: EcoreSourceFile[]) => Promise<EcoreSourceValidation>
    ) {
        this.root.className = 'ecore-source-editor';
        this.root.setAttribute('aria-label', 'Ecore source editor');
        this.root.hidden = true;
        this.root.innerHTML = '<header class="ecore-source-header"><h1>Ecore Source</h1></header>';

        const header = this.root.querySelector('header')!;
        const viewSwitch = this.viewSwitch;
        viewSwitch.className = 'ecore-view-switch';
        viewSwitch.dataset.view = this.view;
        viewSwitch.setAttribute('role', 'group');
        viewSwitch.setAttribute('aria-label', 'Ecore view');
        viewSwitch.innerHTML = `
            <label><input type="radio" name="ecore-view" value="xml" aria-controls="ecore-xml-view" checked><span>XML</span></label>
            <label><input type="radio" name="ecore-view" value="model" aria-controls="ecore-model-view"><span>Model</span></label>
        `;
        viewSwitch.addEventListener('change', event => {
            if (event.target instanceof HTMLInputElement) {
                this.setView(event.target.value === 'model' ? 'model' : 'xml');
            }
        });
        this.downloadButton.type = 'button';
        this.downloadButton.textContent = 'Download file';
        this.downloadButton.addEventListener('click', () => this.downloadFile());
        this.applyButton.type = 'button';
        this.applyButton.textContent = 'Apply Ecore files';
        this.applyButton.className = 'ecore-source-apply';
        this.applyButton.addEventListener('click', onApply);
        const validateButton = document.createElement('button');
        validateButton.type = 'button';
        validateButton.textContent = 'Validate';
        validateButton.addEventListener('click', () => this.scheduleValidation(0));
        header.append(viewSwitch, this.downloadButton, validateButton, this.applyButton);

        const content = document.createElement('div');
        content.className = 'ecore-source-content';
        const filesPane = document.createElement('div');
        filesPane.className = 'ecore-source-files';
        const filesHeading = document.createElement('h2');
        filesHeading.textContent = 'Files';
        this.fileList.setAttribute('aria-label', 'Ecore files');
        filesPane.append(filesHeading, this.fileList);

        const textPane = document.createElement('div');
        textPane.className = 'ecore-source-text';
        this.filename.id = 'ecore-source-filename';
        this.editorHost.id = 'ecore-xml-view';
        this.editorHost.className = 'ecore-source-code';
        this.editor = new EditorView({ state: this.createEditorState(''), parent: this.editorHost });
        this.modelHost.id = 'ecore-model-view';
        this.modelHost.className = 'ecore-source-model';
        this.modelHost.setAttribute('aria-labelledby', this.filename.id);
        this.modelHost.tabIndex = 0;
        this.modelHost.hidden = true;
        textPane.append(this.filename, this.editorHost, this.modelHost);
        content.append(filesPane, textPane);

        this.status.className = 'ecore-source-status';
        this.status.setAttribute('role', 'status');
        const footer = document.createElement('footer');
        footer.className = 'ecore-source-footer';
        const validationPanel = document.createElement('section');
        validationPanel.className = 'ecore-source-validation';
        validationPanel.setAttribute('aria-label', 'Ecore validation');
        this.validationSummary.setAttribute('role', 'status');
        validationPanel.append(this.validationSummary, this.validationDetails);
        footer.append(validationPanel, this.status);
        this.modelMenu.className = 'ecore-model-context-menu';
        this.modelMenu.setAttribute('popover', 'auto');
        this.editModelButton.type = 'button';
        this.editModelButton.textContent = 'Edit properties';
        this.modelMenu.append(this.editModelButton);
        this.root.append(content, footer, this.modelMenu);
        this.root.addEventListener('keydown', event => {
            event.stopPropagation();
            if (this.applying || isTextEditing(event.target)) return;
            const key = getHistoryKey(event);
            if (!key) return;
            event.preventDefault();
            this.closeModelEditing();
            (key === 'undo' ? undo : redo)(this.editor);
            if (this.view === 'model') this.modelHost.focus({ preventScroll: true });
        });
    }

    attach(): void {
        document.body.append(this.root);
    }

    loadFiles(files: EcoreSourceFile[]): void {
        this.validation = undefined;
        this.files = files.map(file => ({ ...file })).sort((left, right) => left.filename.localeCompare(right.filename));
        this.modelViews.clear();
        this.fileStates.clear();
        this.fileList.replaceChildren();
        this.files.forEach((file, index) => {
            const button = document.createElement('button');
            button.type = 'button';
            button.textContent = file.filename;
            button.title = file.filename;
            button.addEventListener('click', () => this.selectFile(index));
            this.fileList.append(button);
        });
        this.selectFile(0);
        if (!this.root.hidden) this.scheduleValidation();
    }

    getFiles(): EcoreSourceFile[] {
        return this.files.map(file => ({ ...file }));
    }

    setVisible(visible: boolean): void {
        const changed = this.root.hidden === visible;
        this.root.hidden = !visible;
        if (!visible) this.closeModelEditing();
        document.body.classList.toggle('ecore-source-mode', visible);
        if (visible && this.view === 'xml') this.editor.requestMeasure();
        if (changed) {
            if (visible) this.scheduleValidation();
            else this.cancelValidation();
        }
    }

    setApplying(applying: boolean): void {
        this.applying = applying;
        if (applying) this.closeModelEditing();
        this.applyButton.disabled = applying;
        this.editor.dispatch({ effects: this.editability.reconfigure(this.editabilityExtensions()) });
    }

    setStatus(message: string, error = false): void {
        this.status.textContent = message;
        this.status.classList.toggle('ecore-source-error', error);
    }

    private selectFile(index: number): void {
        this.closeModelEditing();
        if (this.files[this.selectedIndex] && this.fileStates.has(this.selectedIndex)) {
            this.fileStates.set(this.selectedIndex, this.editor.state);
        }
        const file = this.files[index];
        this.selectedIndex = index;
        this.filename.textContent = file?.filename ?? '';
        this.downloadButton.disabled = !file;
        const state = this.fileStates.get(index) ?? this.createEditorState(file?.content ?? '');
        this.editor.setState(state);
        if (file) this.fileStates.set(index, state);
        this.editor.dispatch({ effects: this.editability.reconfigure(this.editabilityExtensions()) });
        this.showXmlDiagnostic();
        this.editor.scrollDOM.scrollTo(0, 0);
        if (this.view === 'model') {
            this.updateModelView();
            this.modelHost.scrollTop = 0;
        }
        Array.from(this.fileList.children).forEach((button, buttonIndex) => {
            if (index === buttonIndex) {
                button.setAttribute('aria-current', 'true');
            } else {
                button.removeAttribute('aria-current');
            }
        });
    }

    private setView(view: 'xml' | 'model'): void {
        if (view === 'xml') this.closeModelEditing();
        this.view = view;
        this.viewSwitch.dataset.view = view;
        this.viewSwitch.querySelector<HTMLInputElement>(`input[value="${view}"]`)!.checked = true;
        this.editorHost.hidden = view === 'model';
        this.modelHost.hidden = view === 'xml';
        if (view === 'model') {
            this.updateModelView();
            this.modelHost.focus({ preventScroll: true });
        } else {
            this.editor.requestMeasure();
            this.editor.focus();
        }
    }

    private updateModelView(preserveExpansion = false): void {
        const file = this.files[this.selectedIndex];
        if (!file) {
            this.modelHost.replaceChildren();
            return;
        }
        let entry = this.modelViews.get(this.selectedIndex);
        if (!entry || entry.source !== file.content) {
            const outline = renderEcoreModel(file.content, (row, item, x, y) => this.openModelMenu(row, item, x, y));
            if (preserveExpansion && entry) {
                const expansion = new Map(Array.from(entry.outline.querySelectorAll('details')).map(details =>
                    [details.firstElementChild?.getAttribute('data-ecore-element'), details.open]));
                outline.querySelectorAll('details').forEach(details => {
                    const open = expansion.get(details.firstElementChild?.getAttribute('data-ecore-element'));
                    if (open !== undefined) details.open = open;
                });
            }
            entry = { source: file.content, outline };
            this.modelViews.set(this.selectedIndex, entry);
        }
        if (this.modelHost.firstChild !== entry.outline) this.modelHost.replaceChildren(entry.outline);
    }

    private openModelMenu(row: HTMLElement, item: EcoreModelElement, x: number, y: number): void {
        if (this.applying) return;
        const file = this.files[this.selectedIndex];
        const source = file.content;
        this.editModelButton.onclick = () => {
            this.modelMenu.hidePopover();
            if (this.applying || this.files[this.selectedIndex] !== file || file.content !== source) return;
            const rowId = row.dataset.ecoreElement;
            const dialog = showEcoreModelProperties(item, this.root, edits => {
                if (this.applying || this.files[this.selectedIndex] !== file || file.content !== source) return;
                try {
                    const changes = modelAttributeChanges(this.editor.state.doc.toString(), edits);
                    if (!changes.length) return;
                    this.editor.dispatch({ changes, userEvent: 'input', annotations: isolateHistory.of('full') });
                } catch (error) {
                    this.setStatus(error instanceof Error ? error.message : String(error), true);
                }
            });
            this.propertiesDialog = dialog;
            dialog.addEventListener('close', () => {
                if (this.propertiesDialog === dialog) this.propertiesDialog = undefined;
                if (this.files[this.selectedIndex] === file && this.view === 'model' && !this.root.hidden) {
                    this.modelHost.querySelector<HTMLElement>(`[data-ecore-element="${rowId}"]`)?.focus({ preventScroll: true });
                }
            }, { once: true });
        };
        this.modelMenu.showPopover();
        this.modelMenu.style.left = `${Math.max(0, Math.min(x, window.innerWidth - this.modelMenu.offsetWidth))}px`;
        this.modelMenu.style.top = `${Math.max(0, Math.min(y, window.innerHeight - this.modelMenu.offsetHeight))}px`;
        this.editModelButton.focus();
    }

    private closeModelEditing(): void {
        if (this.modelMenu.matches(':popover-open')) this.modelMenu.hidePopover();
        this.propertiesDialog?.close();
    }

    private createEditorState(doc: string): EditorState {
        return EditorState.create({
            doc,
            extensions: [
                basicSetup,
                xml(),
                lintGutter(),
                this.editability.of(this.editabilityExtensions()),
                EditorView.contentAttributes.of({ 'aria-labelledby': this.filename.id, spellcheck: 'false' }),
                EditorView.updateListener.of(update => {
                    const file = this.files[this.selectedIndex];
                    if (update.docChanged && file) {
                        file.content = update.state.doc.toString();
                        if (this.view === 'model') this.updateModelView(true);
                        this.onEdit();
                        this.scheduleValidation();
                    }
                })
            ]
        });
    }

    private editabilityExtensions() {
        return [EditorState.readOnly.of(this.applying), EditorView.editable.of(!this.applying)];
    }

    private cancelValidation(): void {
        this.validationRevision++;
        window.clearTimeout(this.validationTimer);
    }

    private scheduleValidation(delay = 450): void {
        this.cancelValidation();
        if (this.root.hidden || !this.files.length) return;
        const revision = this.validationRevision;
        this.validationSummary.textContent = 'Checking Ecore files…';
        this.validationSummary.removeAttribute('data-severity');
        this.validationDetails.replaceChildren();
        this.validationTimer = window.setTimeout(() => { void this.validate(revision); }, delay);
    }

    private async validate(revision: number): Promise<void> {
        let result: EcoreSourceValidation;
        try {
            result = await this.onValidate(this.getFiles());
        } catch (error) {
            if (revision !== this.validationRevision) return;
            this.validation = undefined;
            this.showXmlDiagnostic();
            this.validationSummary.textContent = error instanceof Error ? error.message : String(error);
            return;
        }
        if (revision !== this.validationRevision) return;
        this.validation = result;
        this.showXmlDiagnostic();
        const { error, warnings } = result;
        this.validationSummary.textContent = error ? 'Ecore validation found an error'
            : warnings.length ? 'Ecore validation passed with warnings' : 'Ecore validation passed';
        this.validationSummary.dataset.severity = error ? 'error' : warnings.length ? 'warning' : 'success';
        this.validationDetails.replaceChildren();
        if (error) {
            const item = document.createElement('li');
            if (error.filename) {
                const link = document.createElement('button');
                link.type = 'button';
                link.textContent = error.line ? `${error.filename}:${error.line}:${error.column ?? 1}` : error.filename;
                link.title = 'Open this location in XML';
                link.addEventListener('click', () => this.openDiagnostic(error));
                item.append(link, ' ');
            }
            item.append(error.message);
            this.validationDetails.append(item);
        }
        for (const warning of warnings) {
            const item = document.createElement('li');
            item.textContent = warning;
            this.validationDetails.append(item);
        }
    }

    private openDiagnostic(error: EcoreSourceError): void {
        const index = this.files.findIndex(file => file.filename === error.filename);
        if (index < 0) return;
        if (index !== this.selectedIndex) this.selectFile(index);
        this.setView('xml');
        const { from } = this.diagnosticRange(error);
        this.editor.dispatch({ selection: { anchor: from }, effects: EditorView.scrollIntoView(from, { y: 'center' }) });
        this.editor.focus();
    }

    private diagnosticRange(error: EcoreSourceError): { from: number; to: number } {
        const doc = this.editor.state.doc;
        const line = doc.line(Math.min(error.line ?? 1, doc.lines));
        const from = Math.min(line.from + (error.column ?? 1) - 1, Math.max(line.from, line.to - 1));
        return { from, to: line.to };
    }

    private showXmlDiagnostic(): void {
        const error = this.validation?.error;
        const file = this.files[this.selectedIndex];
        const diagnostics = error && file && error.filename === file.filename
            ? [{ ...this.diagnosticRange(error), severity: 'error' as const, message: error.message }]
            : [];
        this.editor.dispatch(setDiagnostics(this.editor.state, diagnostics));
    }

    private downloadFile(): void {
        const file = this.files[this.selectedIndex];
        if (!file) return;
        const url = URL.createObjectURL(new Blob([file.content], { type: 'application/xml' }));
        const link = document.createElement('a');
        link.href = url;
        link.download = file.filename;
        link.click();
        window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    }
}
